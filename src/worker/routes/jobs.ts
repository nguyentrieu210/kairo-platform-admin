import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody, parseQuery } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso } from "../lib/time";
import { writeAudit } from "../lib/audit";
import { adminAuth, requireRole, requireReason, provisionerAuth } from "../middleware/auth";

/**
 * /api/admin/jobs — hàng đợi provisioning (deploy_jobs, TECHNICAL_DESIGN §B3).
 * 2 nhóm auth TÁCH BIỆT:
 *  - Executor (scripts/provision.mjs chạy ngoài Worker, RULE I): /executor/* — provisionerAuth
 *    (PROVISIONER_TOKEN, so constant-time), KHÔNG dùng session admin.
 *  - Admin: các route còn lại — adminAuth + requireRole('operator') cho mutation.
 * Retry = tạo JOB MỚI copy tham số (job cũ giữ nguyên vết steps_json để đối chiếu rollback).
 */
const jobs = new Hono<AppEnv>();

const JOB_KINDS = ["provision", "deploy", "rollback", "terminate_cleanup"] as const;
const JOB_STATUSES = ["pending", "running", "succeeded", "failed", "rolled_back"] as const;

type JobRow = {
  id: string;
  tenant_id: string;
  app_key: string;
  kind: (typeof JOB_KINDS)[number];
  target_version: string | null;
  status: (typeof JOB_STATUSES)[number];
  current_step: string | null;
  steps_json: string | null;
};

/** 1 dòng tiến độ trong steps_json — ghi append, KHÔNG bao giờ chứa secret. */
type StepEntry = { step: string; status: "running" | "succeeded" | "failed"; at: string; error?: string };

async function getJob(db: D1Database, id: string): Promise<JobRow> {
  const job = await one<JobRow>(
    db,
    "SELECT id, tenant_id, app_key, kind, target_version, status, current_step, steps_json FROM deploy_jobs WHERE id = ?",
    id,
  );
  if (!job) throw new ApiError("JOB_NOT_FOUND", 404);
  return job;
}

/** Ghi sổ tài nguyên tenant_resources (idempotent — retry executor không tạo dòng trùng). */
async function addResource(
  db: D1Database,
  tenantId: string,
  kind: "d1" | "r2" | "kv" | "secret" | "domain" | "worker",
  identifier: string,
  meta?: unknown,
): Promise<void> {
  const exists = await one(
    db,
    "SELECT id FROM tenant_resources WHERE tenant_id = ? AND kind = ? AND identifier = ?",
    tenantId, kind, identifier,
  );
  if (exists) return;
  await run(
    db,
    "INSERT INTO tenant_resources (id, tenant_id, kind, identifier, meta_json, created_at) VALUES (?,?,?,?,?,?)",
    genId("res"), tenantId, kind, identifier, meta === undefined ? null : JSON.stringify(meta), nowIso(),
  );
}

// ---------------------------------------------------------------------------
// NHÓM EXECUTOR — provisionerAuth (KHÔNG session admin)
// ---------------------------------------------------------------------------
const executor = new Hono<AppEnv>();
executor.use("*", provisionerAuth);

/**
 * GET /executor/next — lấy job pending CŨ NHẤT và claim atomic:
 * UPDATE ... WHERE id=? AND status='pending' + guard rowcount — 2 executor gọi cùng lúc
 * chỉ 1 bên đổi được dòng (CAS), bên thua thử ứng viên kế tiếp.
 */
executor.get("/next", async (c) => {
  const db = c.env.CONTROL_DB;
  for (let attempt = 0; attempt < 5; attempt++) {
    const cand = await one<{ id: string }>(
      db, "SELECT id FROM deploy_jobs WHERE status = 'pending' ORDER BY created_at LIMIT 1",
    );
    if (!cand) return ok(c as never, { job: null });
    const now = nowIso();
    const r = await run(
      db,
      "UPDATE deploy_jobs SET status = 'running', started_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
      now, now, cand.id,
    );
    if ((r.meta?.changes ?? 0) !== 1) continue; // thua race với executor khác — thử lại
    // SELECT lại job đã claim, kèm tenant code + template_ref của app (executor cần để deploy).
    const job = await one(
      db,
      `SELECT dj.*, t.code AS tenant_code, t.status AS tenant_status,
              ac.template_ref, ac.current_version AS catalog_version
         FROM deploy_jobs dj
         JOIN tenants t ON t.id = dj.tenant_id
         LEFT JOIN app_catalog ac ON ac.key = dj.app_key
        WHERE dj.id = ?`,
      cand.id,
    );
    return ok(c as never, { job });
  }
  return ok(c as never, { job: null });
});

const reportSchema = z.object({
  step: z.string().min(1),
  status: z.enum(["running", "succeeded", "failed"]),
  error: z.string().optional(),
  /** Ở step 'register': định danh hạ tầng vừa tạo — ghi vào app_instances/hmac/resources/KV. */
  data: z
    .object({
      customer_db_id: z.string().optional(),
      app_platform_db_id: z.string().optional(),
      dispatch_script_name: z.string().optional(),
      base_url: z.string().optional(),
      hmac_key_id: z.string().optional(),
      hmac_secret: z.string().optional(),
      domain: z.string().optional(),
    })
    .optional(),
});

/** Ghi kết quả step 'register' vào sổ sách control plane (app_instances + hmac + resources + KV). */
async function registerInstanceData(
  env: Env,
  job: JobRow,
  d: NonNullable<z.infer<typeof reportSchema>["data"]>,
): Promise<string> {
  const db = env.CONTROL_DB;
  const now = nowIso();
  const tenant = await one<{ id: string; code: string; status: string }>(
    db, "SELECT id, code, status FROM tenants WHERE id = ?", job.tenant_id,
  );
  if (!tenant) throw new ApiError("TENANT_NOT_FOUND", 404);

  // app_instances: UNIQUE(tenant_id, app_key) — tạo mới nếu chưa có, có rồi thì cập nhật cột được gửi.
  let inst = await one<{ id: string; dispatch_script_name: string | null }>(
    db, "SELECT id, dispatch_script_name FROM app_instances WHERE tenant_id = ? AND app_key = ?",
    job.tenant_id, job.app_key,
  );
  if (!inst) {
    const newId = genId("ins");
    await run(
      db,
      `INSERT INTO app_instances (id, tenant_id, app_key, runtime_kind, dispatch_namespace, deploy_status, created_at, updated_at)
       VALUES (?,?,?,'wfp','appweb-tenants','provisioning',?,?)`,
      newId, job.tenant_id, job.app_key, now, now,
    );
    inst = { id: newId, dispatch_script_name: null };
  }
  const sets: string[] = [];
  const vals: unknown[] = [];
  const cols: [string, string | undefined][] = [
    ["customer_db_id", d.customer_db_id],
    ["app_platform_db_id", d.app_platform_db_id],
    ["dispatch_script_name", d.dispatch_script_name],
    ["worker_name", d.dispatch_script_name],
    ["base_url", d.base_url],
  ];
  for (const [col, val] of cols) {
    if (val) { sets.push(`${col} = ?`); vals.push(val); }
  }
  if (job.target_version) { sets.push("version = ?"); vals.push(job.target_version); }
  if (sets.length) {
    await run(db, `UPDATE app_instances SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...vals, now, inst.id);
  }

  // Khóa HMAC transport per-tenant (status='current'). Secret CHỈ nằm trong bảng này —
  // KHÔNG vào steps_json/audit/log (bất biến #5). Idempotent theo UNIQUE(app_instance_id, key_id).
  if (d.hmac_key_id && d.hmac_secret) {
    const existing = await one(
      db, "SELECT id FROM tenant_hmac_keys WHERE app_instance_id = ? AND key_id = ?", inst.id, d.hmac_key_id,
    );
    if (!existing) {
      await run(db, "UPDATE tenant_hmac_keys SET status = 'previous', rotated_at = ? WHERE app_instance_id = ? AND status = 'current'", now, inst.id);
      await run(
        db,
        "INSERT INTO tenant_hmac_keys (id, tenant_id, app_instance_id, key_id, secret, status, created_at) VALUES (?,?,?,?,?,'current',?)",
        genId("hmk"), job.tenant_id, inst.id, d.hmac_key_id, d.hmac_secret, now,
      );
    }
  }

  // Sổ tài nguyên — terminate/rollback dọn đúng theo đây (§A2 tenant_resources).
  if (d.customer_db_id) await addResource(db, job.tenant_id, "d1", d.customer_db_id, { role: "customer", app_key: job.app_key });
  if (d.app_platform_db_id) await addResource(db, job.tenant_id, "d1", d.app_platform_db_id, { role: "platform", app_key: job.app_key });
  if (d.dispatch_script_name) await addResource(db, job.tenant_id, "worker", d.dispatch_script_name, { app_key: job.app_key });

  // Domain + KV DISPATCH_MAP: dispatch Worker route theo host, status để chặn tại cửa (RULE H).
  if (d.domain) {
    await run(
      db,
      "INSERT OR IGNORE INTO tenant_domains (id, tenant_id, app_instance_id, domain, is_primary, created_at) VALUES (?,?,?,?,1,?)",
      genId("dom"), job.tenant_id, inst.id, d.domain, now,
    );
    const script = d.dispatch_script_name ?? inst.dispatch_script_name;
    if (script) {
      await env.DISPATCH_MAP.put(
        `host:${d.domain}`,
        JSON.stringify({ script, tenantId: job.tenant_id, appKey: job.app_key, status: tenant.status }),
      );
      await addResource(db, job.tenant_id, "kv", `host:${d.domain}`, { app_key: job.app_key });
    }
    await addResource(db, job.tenant_id, "domain", d.domain, { app_key: job.app_key });
  }
  return inst.id;
}

/** POST /executor/:id/report — executor báo tiến độ từng bước (append steps_json). */
executor.post("/:id/report", async (c) => {
  const body = await parseBody(c, reportSchema);
  const db = c.env.CONTROL_DB;
  const job = await getJob(db, c.req.param("id"));
  if (job.status !== "running") throw new ApiError("JOB_NOT_RUNNING", 409);

  const now = nowIso();
  let steps: StepEntry[] = [];
  try {
    steps = JSON.parse(job.steps_json ?? "[]") as StepEntry[];
  } catch {
    steps = [];
  }
  const entry: StepEntry = { step: body.step, status: body.status, at: now };
  if (body.error) entry.error = body.error;
  steps.push(entry); // KHÔNG ghi body.data vào steps_json — có thể chứa hmac_secret
  await run(
    db,
    "UPDATE deploy_jobs SET current_step = ?, steps_json = ?, updated_at = ? WHERE id = ?",
    body.step, JSON.stringify(steps), now, job.id,
  );

  // Step 'register' (hoặc bất kỳ step nào gửi kèm data hạ tầng) → ghi sổ sách control plane.
  let instanceId: string | null = null;
  if (body.data && Object.keys(body.data).length > 0) {
    instanceId = await registerInstanceData(c.env, job, body.data);
    await writeAudit(db, {
      actor: "provisioner",
      action: "job.register_instance",
      tenant_id: job.tenant_id,
      target: job.id,
      // CHỈ metadata — tuyệt đối không secret (bất biến #5).
      meta: {
        app_instance_id: instanceId,
        step: body.step,
        key_id: body.data.hmac_key_id ?? null,
        domain: body.data.domain ?? null,
      },
    });
  }
  return ok(c as never, { job_id: job.id, current_step: body.step, steps: steps.length, app_instance_id: instanceId });
});

const finishSchema = z.object({
  status: z.enum(["succeeded", "failed", "rolled_back"]),
  error: z.string().optional(),
});

/** POST /executor/:id/finish — chốt kết quả job; provision thành công → instance healthy. */
executor.post("/:id/finish", async (c) => {
  const body = await parseBody(c, finishSchema);
  const db = c.env.CONTROL_DB;
  const job = await getJob(db, c.req.param("id"));
  if (job.status !== "running") throw new ApiError("JOB_NOT_RUNNING", 409);

  const now = nowIso();
  await run(
    db,
    "UPDATE deploy_jobs SET status = ?, finished_at = ?, error_msg = ?, updated_at = ? WHERE id = ?",
    body.status, now, body.error ?? null, now, job.id,
  );

  // Đồng bộ deploy_status của instance theo kết quả (provision/deploy).
  if (job.kind === "provision" || job.kind === "deploy") {
    if (body.status === "succeeded") {
      await run(
        db,
        "UPDATE app_instances SET deploy_status = 'healthy', health_status = 'ok', healthy_at = ?, updated_at = ? WHERE tenant_id = ? AND app_key = ?",
        now, now, job.tenant_id, job.app_key,
      );
    } else {
      await run(
        db,
        "UPDATE app_instances SET deploy_status = ?, updated_at = ? WHERE tenant_id = ? AND app_key = ? AND deploy_status != 'healthy'",
        body.status === "failed" ? "failed" : "rolled_back", now, job.tenant_id, job.app_key,
      );
    }
  }
  await writeAudit(db, {
    actor: "provisioner",
    action: "job.finish",
    tenant_id: job.tenant_id,
    target: job.id,
    meta: { kind: job.kind, status: body.status, app_key: job.app_key },
  });
  return ok(c as never, { job_id: job.id, status: body.status });
});

jobs.route("/executor", executor);

// ---------------------------------------------------------------------------
// NHÓM ADMIN — adminAuth; đọc: mọi role, mutation: operator (super_admin luôn qua)
// ---------------------------------------------------------------------------
jobs.use("*", adminAuth);

const listSchema = z.object({
  status: z.enum(JOB_STATUSES).optional(),
  kind: z.enum(JOB_KINDS).optional(),
  tenant_id: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

jobs.get("/", async (c) => {
  const q = parseQuery(c, listSchema);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.status) { where.push("dj.status = ?"); params.push(q.status); }
  if (q.kind) { where.push("dj.kind = ?"); params.push(q.kind); }
  if (q.tenant_id) { where.push("dj.tenant_id = ?"); params.push(q.tenant_id); }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT dj.*, t.code AS tenant_code, t.name AS tenant_name
       FROM deploy_jobs dj JOIN tenants t ON t.id = dj.tenant_id
       ${whereSql} ORDER BY dj.created_at DESC LIMIT ? OFFSET ?`,
    ...params, q.limit, q.offset,
  );
  const total = await one<{ n: number }>(
    c.env.CONTROL_DB,
    `SELECT COUNT(*) AS n FROM deploy_jobs dj ${whereSql}`,
    ...params,
  );
  return ok(c as never, { items, total: total?.n ?? 0, limit: q.limit, offset: q.offset });
});

jobs.get("/:id", async (c) => {
  const job = await one(
    c.env.CONTROL_DB,
    `SELECT dj.*, t.code AS tenant_code, t.name AS tenant_name
       FROM deploy_jobs dj JOIN tenants t ON t.id = dj.tenant_id WHERE dj.id = ?`,
    c.req.param("id"),
  );
  if (!job) throw new ApiError("JOB_NOT_FOUND", 404);
  return ok(c as never, { job });
});

const createSchema = z.object({
  tenant_id: z.string().min(1),
  app_key: z.string().min(1),
  kind: z.enum(JOB_KINDS),
  target_version: z.string().optional(),
});

jobs.post("/", requireRole("operator"), async (c) => {
  const body = await parseBody(c, createSchema);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const tenant = await one<{ id: string }>(db, "SELECT id FROM tenants WHERE id = ?", body.tenant_id);
  if (!tenant) throw new ApiError("TENANT_NOT_FOUND", 404);
  const app = await one<{ key: string }>(db, "SELECT key FROM app_catalog WHERE key = ? AND is_active = 1", body.app_key);
  if (!app) throw new ApiError("APP_NOT_FOUND", 404);

  const now = nowIso();
  const id = genId("job");
  await run(
    db,
    `INSERT INTO deploy_jobs (id, tenant_id, app_key, kind, target_version, status, steps_json, created_at, updated_at)
     VALUES (?,?,?,?,?,'pending','[]',?,?)`,
    id, body.tenant_id, body.app_key, body.kind, body.target_version ?? null, now, now,
  );
  await writeAudit(db, {
    actor: me.id, actor_role: me.role, action: "job.create", tenant_id: body.tenant_id, target: id,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { app_key: body.app_key, kind: body.kind, target_version: body.target_version ?? null },
  });
  return ok(c as never, { id, status: "pending" }, 201);
});

/** Retry = tạo JOB MỚI copy tham số (chỉ từ failed/rolled_back) — job cũ giữ nguyên vết. */
jobs.post("/:id/retry", requireRole("operator"), async (c) => {
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const job = await getJob(db, c.req.param("id"));
  if (job.status !== "failed" && job.status !== "rolled_back") {
    throw new ApiError("JOB_NOT_RETRYABLE", 409);
  }
  const now = nowIso();
  const newId = genId("job");
  await run(
    db,
    `INSERT INTO deploy_jobs (id, tenant_id, app_key, kind, target_version, status, steps_json, created_at, updated_at)
     VALUES (?,?,?,?,?,'pending','[]',?,?)`,
    newId, job.tenant_id, job.app_key, job.kind, job.target_version, now, now,
  );
  await writeAudit(db, {
    actor: me.id, actor_role: me.role, action: "job.retry", tenant_id: job.tenant_id, target: newId,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { from_job: job.id, app_key: job.app_key, kind: job.kind },
  });
  return ok(c as never, { id: newId, from_job: job.id, status: "pending" }, 201);
});

const rollbackSchema = z.object({ reason: z.string().optional() });

/**
 * Rollback = tạo job MỚI kind='rollback' cho cùng tenant/app (executor đọc steps_json của job
 * gốc qua meta from_job để dọn ngược thứ tự — §B3). Action nguy hiểm → reason bắt buộc + audit.
 */
jobs.post("/:id/rollback", requireRole("operator"), async (c) => {
  const body = await parseBody(c, rollbackSchema);
  const reason = requireReason(body);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const job = await getJob(db, c.req.param("id"));
  // pending chưa chạy gì để rollback; rolled_back đã rollback rồi.
  if (job.status === "pending" || job.status === "rolled_back") {
    throw new ApiError("JOB_NOT_ROLLBACKABLE", 409);
  }
  const now = nowIso();
  const newId = genId("job");
  await run(
    db,
    `INSERT INTO deploy_jobs (id, tenant_id, app_key, kind, target_version, status, steps_json, created_at, updated_at)
     VALUES (?,?,?,'rollback',?,'pending','[]',?,?)`,
    newId, job.tenant_id, job.app_key, job.target_version, now, now,
  );
  await writeAudit(db, {
    actor: me.id, actor_role: me.role, action: "job.rollback", tenant_id: job.tenant_id, target: newId,
    reason, ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { from_job: job.id, app_key: job.app_key, original_kind: job.kind },
  });
  return ok(c as never, { id: newId, from_job: job.id, status: "pending" }, 201);
});

export default jobs;
