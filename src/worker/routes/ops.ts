import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody, parseQuery } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso } from "../lib/time";
import { writeAudit } from "../lib/audit";
import { callTenant } from "../lib/hmac";
import { issueLicense } from "../lib/billing";
import { adminAuth, requireRole, requireReason } from "../middleware/auth";

/**
 * Ops — mount gốc /api/admin: /dashboard, /usage, /instances/:id/*, /backups,
 * /licenses/:subscriptionId/resign, /tenants/:id/reset-owner-password.
 * RBAC theo ma trận §8: đọc = mọi role; hành động vận hành = operator;
 * hmac-rotate = super_admin; reset password tenant = support/super_admin (reason bắt buộc).
 */
const ops = new Hono<AppEnv>();
ops.use("*", adminAuth);

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
}

// ---------------------------------------------------------------------------
// GET /dashboard — số liệu tổng quan (mọi role đọc được — BRD §7 màn 1)
// ---------------------------------------------------------------------------
ops.get("/dashboard", async (c) => {
  const db = c.env.CONTROL_DB;
  const now = nowIso();
  const plus30 = new Date(Date.now() + 30 * 86400000).toISOString().replace(/\.\d{3}Z$/, "Z");

  // Tenant theo trạng thái.
  const tenantsByStatus: Record<string, number> = {};
  for (const r of await all<{ status: string; n: number }>(
    db, "SELECT status, COUNT(*) AS n FROM tenants GROUP BY status",
  )) tenantsByStatus[r.status] = r.n;

  // MRR: gói tháng = price_month; gói năm trả 12 tháng dùng 14 (annual_bonus)
  // → doanh thu/tháng hiệu dụng = price_month × 12/14. Tính bằng JS, INTEGER VND.
  const activeSubs = await all<{ price_month: number; billing_period: string }>(
    db,
    "SELECT p.price_month, s.billing_period FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.status = 'active'",
  );
  let mrr = 0;
  for (const s of activeSubs) {
    mrr += s.billing_period === "year" ? Math.round((s.price_month * 12) / 14) : s.price_month;
  }

  // Hóa đơn quá hạn (kể cả issued đã quá due_at nhưng cron chưa kịp đánh overdue).
  const overdue = await one<{ n: number; total: number | null }>(
    db,
    `SELECT COUNT(*) AS n, SUM(amount) AS total FROM invoices
      WHERE status = 'overdue' OR (status = 'issued' AND due_at IS NOT NULL AND due_at < ?)`,
    now,
  );

  // Thuê bao active sắp hết hạn trong 30 ngày.
  const expiring = await one<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM subscriptions WHERE status = 'active' AND current_period_end IS NOT NULL AND current_period_end <= ?",
    plus30,
  );

  // Provisioning jobs đang chờ/chạy.
  const jobCounts: Record<string, number> = { pending: 0, running: 0 };
  for (const r of await all<{ status: string; n: number }>(
    db, "SELECT status, COUNT(*) AS n FROM deploy_jobs WHERE status IN ('pending','running') GROUP BY status",
  )) jobCounts[r.status] = r.n;

  // Instance health đỏ (health lỗi hoặc deploy failed/rolled_back).
  const unhealthy = await one<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM app_instances
      WHERE (health_status IS NOT NULL AND health_status != 'ok') OR deploy_status IN ('failed','rolled_back')`,
  );

  // Payments chờ đối soát tay.
  const needsReview = await one<{ n: number }>(
    db, "SELECT COUNT(*) AS n FROM payments WHERE needs_review = 1",
  );

  return ok(c as never, {
    tenants_by_status: tenantsByStatus,
    mrr,
    arr: mrr * 12,
    active_subscriptions: activeSubs.length,
    overdue_invoices: { count: overdue?.n ?? 0, amount: overdue?.total ?? 0 },
    expiring_30d: expiring?.n ?? 0,
    jobs: { pending: jobCounts.pending, running: jobCounts.running },
    unhealthy_instances: unhealthy?.n ?? 0,
    payments_needs_review: needsReview?.n ?? 0,
  });
});

// ---------------------------------------------------------------------------
// GET /usage — snapshot usage MỚI NHẤT per instance, join tenant/app
// ---------------------------------------------------------------------------
ops.get("/usage", async (c) => {
  const q = parseQuery(c, z.object({ tenant_id: z.string().optional() }));
  const params: unknown[] = [];
  let filter = "";
  if (q.tenant_id) { filter = "AND us.tenant_id = ?"; params.push(q.tenant_id); }
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT us.id, us.tenant_id, us.app_instance_id, us.captured_at,
            us.users_count, us.storage_mb, us.records_count, us.extra_json,
            t.code AS tenant_code, t.name AS tenant_name, ai.app_key, ac.name AS app_name
       FROM tenant_usage_snapshots us
       JOIN app_instances ai ON ai.id = us.app_instance_id
       JOIN tenants t ON t.id = us.tenant_id
       LEFT JOIN app_catalog ac ON ac.key = ai.app_key
      WHERE us.captured_at = (
              SELECT MAX(u2.captured_at) FROM tenant_usage_snapshots u2
               WHERE u2.app_instance_id = us.app_instance_id
            ) ${filter}
      ORDER BY t.name, ai.app_key`,
    ...params,
  );
  return ok(c as never, { items });
});

// ---------------------------------------------------------------------------
// Health check instance
// ---------------------------------------------------------------------------
type InstanceRow = { id: string; tenant_id: string; app_key: string; base_url: string | null; tenant_code: string };

async function getInstance(db: D1Database, id: string): Promise<InstanceRow> {
  const inst = await one<InstanceRow>(
    db,
    `SELECT ai.id, ai.tenant_id, ai.app_key, ai.base_url, t.code AS tenant_code
       FROM app_instances ai JOIN tenants t ON t.id = ai.tenant_id WHERE ai.id = ?`,
    id,
  );
  if (!inst) throw new ApiError("INSTANCE_NOT_FOUND", 404);
  return inst;
}

/** POST /instances/:id/check-health — gọi GET /api/platform/health (HMAC), ghi health_checks. */
ops.post("/instances/:id/check-health", requireRole("operator"), async (c) => {
  const db = c.env.CONTROL_DB;
  const inst = await getInstance(db, c.req.param("id"));

  const started = Date.now();
  let okFlag = 0;
  let httpStatus: number | null = null;
  let version: string | null = null;
  let errMsg: string | null = null;
  try {
    const res = await callTenant(db, { id: inst.id, base_url: inst.base_url }, inst.tenant_code, "GET", "/api/platform/health");
    httpStatus = res.status;
    okFlag = res.status >= 200 && res.status < 300 ? 1 : 0;
    const j = res.json as { version?: string; data?: { version?: string } } | null;
    version = j?.data?.version ?? j?.version ?? null;
    if (!okFlag) errMsg = `HTTP ${res.status}`;
  } catch (e) {
    okFlag = 0;
    errMsg = e instanceof ApiError ? e.message : "Không gọi được instance.";
  }
  const latency = Date.now() - started;
  const now = nowIso();
  await run(
    db,
    "INSERT INTO health_checks (id, app_instance_id, checked_at, ok, http_status, latency_ms, version, error) VALUES (?,?,?,?,?,?,?,?)",
    genId("hck"), inst.id, now, okFlag, httpStatus, latency, version, errMsg,
  );
  await run(
    db,
    "UPDATE app_instances SET health_status = ?, updated_at = ? WHERE id = ?",
    okFlag ? "ok" : "error", now, inst.id,
  );
  return ok(c as never, { ok: okFlag === 1, http_status: httpStatus, latency_ms: latency, version, error: errMsg });
});

/** GET /instances/:id/health-history — 50 lần check gần nhất. */
ops.get("/instances/:id/health-history", async (c) => {
  const db = c.env.CONTROL_DB;
  const inst = await getInstance(db, c.req.param("id"));
  const items = await all(
    db,
    "SELECT id, checked_at, ok, http_status, latency_ms, version, error FROM health_checks WHERE app_instance_id = ? ORDER BY checked_at DESC LIMIT 50",
    inst.id,
  );
  return ok(c as never, { items });
});

// ---------------------------------------------------------------------------
// POST /instances/:id/hmac-rotate — super_admin + reason (RULE SẮT C, rotate 2-khóa)
// ---------------------------------------------------------------------------
const rotateSchema = z.object({ reason: z.string().optional() });

ops.post("/instances/:id/hmac-rotate", requireRole("super_admin"), async (c) => {
  const body = await parseBody(c, rotateSchema);
  const reason = requireReason(body);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const inst = await getInstance(db, c.req.param("id"));

  // Secret mới 32 byte hex (64 ký tự). Xoay 2-khóa: current→previous, previous→retired.
  const newSecret = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const keyId = `k${Date.now()}`;
  const now = nowIso();
  await run(db, "UPDATE tenant_hmac_keys SET status = 'retired', rotated_at = ? WHERE app_instance_id = ? AND status = 'previous'", now, inst.id);
  await run(db, "UPDATE tenant_hmac_keys SET status = 'previous', rotated_at = ? WHERE app_instance_id = ? AND status = 'current'", now, inst.id);
  await run(
    db,
    "INSERT INTO tenant_hmac_keys (id, tenant_id, app_instance_id, key_id, secret, status, created_at) VALUES (?,?,?,?,?,'current',?)",
    genId("hmk"), inst.tenant_id, inst.id, keyId, newSecret, now,
  );
  // Audit CHỈ key_id — TUYỆT ĐỐI không ghi secret (bất biến #5).
  await writeAudit(db, {
    actor: me.id, actor_role: me.role, action: "hmac.rotate",
    tenant_id: inst.tenant_id, target: inst.id, reason,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { key_id: keyId, app_key: inst.app_key },
  });
  // Secret trả về 1 LẦN DUY NHẤT — vận hành đặt vào tenant Worker (PLATFORM_HMAC_SECRET_CURRENT)
  // rồi hết cửa sổ rotate xóa PREVIOUS. Không xem lại được qua API nào khác.
  return ok(c as never, {
    key_id: keyId,
    secret: newSecret,
    note: "Secret chỉ hiển thị 1 lần duy nhất — đặt ngay vào tenant Worker (PLATFORM_HMAC_SECRET_CURRENT/_PREVIOUS).",
  });
});

// ---------------------------------------------------------------------------
// Backups — đặt lệnh (executor chạy export thật), xem danh sách
// ---------------------------------------------------------------------------
const backupCreateSchema = z.object({
  tenant_id: z.string().min(1),
  app_instance_id: z.string().optional(),
  kind: z.enum(["manual", "scheduled", "pre_migration", "pre_terminate"]),
});

ops.post("/backups", requireRole("operator"), async (c) => {
  const body = await parseBody(c, backupCreateSchema);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const tenant = await one<{ id: string }>(db, "SELECT id FROM tenants WHERE id = ?", body.tenant_id);
  if (!tenant) throw new ApiError("TENANT_NOT_FOUND", 404);
  if (body.app_instance_id) {
    const inst = await one<{ id: string }>(
      db, "SELECT id FROM app_instances WHERE id = ? AND tenant_id = ?", body.app_instance_id, body.tenant_id,
    );
    if (!inst) throw new ApiError("INSTANCE_NOT_FOUND", 404);
  }
  const now = nowIso();
  const id = genId("bkp");
  await run(
    db,
    "INSERT INTO backup_jobs (id, tenant_id, app_instance_id, kind, status, created_at) VALUES (?,?,?,?,'pending',?)",
    id, body.tenant_id, body.app_instance_id ?? null, body.kind, now,
  );
  await writeAudit(db, {
    actor: me.id, actor_role: me.role, action: "backup.request", tenant_id: body.tenant_id, target: id,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { kind: body.kind, app_instance_id: body.app_instance_id ?? null },
  });
  return ok(c as never, { id, status: "pending" }, 201);
});

const backupListSchema = z.object({
  tenant_id: z.string().optional(),
  kind: z.enum(["manual", "scheduled", "pre_migration", "pre_terminate"]).optional(),
  status: z.enum(["pending", "running", "succeeded", "failed"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

ops.get("/backups", async (c) => {
  const q = parseQuery(c, backupListSchema);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.tenant_id) { where.push("b.tenant_id = ?"); params.push(q.tenant_id); }
  if (q.kind) { where.push("b.kind = ?"); params.push(q.kind); }
  if (q.status) { where.push("b.status = ?"); params.push(q.status); }
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT b.*, t.code AS tenant_code, t.name AS tenant_name
       FROM backup_jobs b JOIN tenants t ON t.id = b.tenant_id
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY b.created_at DESC LIMIT ? OFFSET ?`,
    ...params, q.limit, q.offset,
  );
  return ok(c as never, { items, limit: q.limit, offset: q.offset });
});

// ---------------------------------------------------------------------------
// POST /licenses/:subscriptionId/resign — ký + áp lại license (operator)
// ---------------------------------------------------------------------------
ops.post("/licenses/:subscriptionId/resign", requireRole("operator"), async (c) => {
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const sub = await one<{ id: string; tenant_id: string }>(
    db, "SELECT id, tenant_id FROM subscriptions WHERE id = ?", c.req.param("subscriptionId"),
  );
  if (!sub) throw new ApiError("SUBSCRIPTION_NOT_FOUND", 404);
  // issueLicense tự audit 'license.issue' + retry apply 3 lần (lib/billing.ts).
  const result = await issueLicense(c.env, { tenantId: sub.tenant_id, subscriptionId: sub.id, actor: me.id });
  return ok(c as never, result);
});

// ---------------------------------------------------------------------------
// POST /tenants/:id/reset-owner-password — super_admin | support + reason (RULE L / §7)
// ---------------------------------------------------------------------------
const resetPwSchema = z.object({
  email: z.string().email(),
  reason: z.string().optional(),
});

ops.post("/tenants/:id/reset-owner-password", requireRole("support"), async (c) => {
  const body = await parseBody(c, resetPwSchema);
  const reason = requireReason(body);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const tenant = await one<{ id: string; code: string }>(
    db, "SELECT id, code FROM tenants WHERE id = ?", c.req.param("id"),
  );
  if (!tenant) throw new ApiError("TENANT_NOT_FOUND", 404);
  const inst = await one<{ id: string; base_url: string | null }>(
    db, "SELECT id, base_url FROM app_instances WHERE tenant_id = ? ORDER BY created_at LIMIT 1", tenant.id,
  );
  if (!inst) throw new ApiError("INSTANCE_NOT_FOUND", 404);

  // RULE SẮT: tenant tự sinh reset-link 1 lần và gửi THẲNG email owner — giá trị mật khẩu tạm/
  // reset-link KHÔNG BAO GIỜ quay về control plane; response chỉ có cờ "đã gửi".
  let sent = false;
  try {
    const res = await callTenant(db, inst, tenant.code, "POST", "/api/platform/reset-password", { email: body.email });
    sent = res.status >= 200 && res.status < 300;
  } catch {
    sent = false;
  }
  // Audit CHỈ email đích + reason — không chứa bất kỳ giá trị token/mật khẩu nào (bất biến #5).
  await writeAudit(db, {
    actor: me.id, actor_role: me.role, action: "tenant.reset_owner_password",
    tenant_id: tenant.id, target: inst.id, reason,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { email: body.email, sent },
  });
  return ok(c as never, { sent });
});

export default ops;
