import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, TenantStatus } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody, parseQuery } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso, expiryIso } from "../lib/time";
import { writeAudit } from "../lib/audit";
import { adminAuth, requireRole, requireReason } from "../middleware/auth";
import { transitionTenant, getTenant } from "../lib/lifecycle";

/**
 * /api/admin/tenants — sổ khách hàng + máy trạng thái lifecycle (RULE H).
 * - GET: mọi role (viewer/support đọc metadata). Sửa/action: theo ma trận §8.
 * - MỌI chuyển trạng thái đi qua transitionTenant() (lifecycle event + audit + KV dispatch).
 * - Action nguy hiểm: reason bắt buộc + audit kèm ip/user_agent.
 */
const tenants = new Hono<AppEnv>();

tenants.use("*", adminAuth);

const DAY_MS = 86400000;

function actorMeta(c: { req: { header: (k: string) => string | undefined } }) {
  return { ip: c.req.header("cf-connecting-ip") ?? null, user_agent: c.req.header("user-agent") ?? null };
}

// ---------------------------------------------------------------------------
// GET / — danh sách: filter status + search (code/tên/email) + phân trang.
// ---------------------------------------------------------------------------
const listQuerySchema = z.object({
  status: z.enum(["trial", "active", "past_due", "grace", "limited", "suspended", "cancelled", "terminated", "manual_hold"]).optional(),
  q: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

tenants.get("/", async (c) => {
  const db = c.env.CONTROL_DB;
  const query = parseQuery(c, listQuerySchema);

  const where: string[] = ["1=1"];
  const params: unknown[] = [];
  if (query.status) {
    where.push("t.status = ?");
    params.push(query.status);
  }
  if (query.q) {
    where.push("(t.code LIKE ? OR t.name LIKE ? OR t.contact_email LIKE ?)");
    const like = `%${query.q}%`;
    params.push(like, like, like);
  }
  const whereSql = where.join(" AND ");

  const total = (await one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM tenants t WHERE ${whereSql}`, ...params))?.n ?? 0;
  const items = await all(
    db,
    `SELECT t.id, t.code, t.name, t.contact_email, t.contact_phone, t.tax_code, t.status,
            t.suspend_reason, t.terminated_scheduled_at, t.data_permanent, t.created_at, t.updated_at,
            (SELECT COUNT(*) FROM app_instances ai WHERE ai.tenant_id = t.id) AS instance_count,
            (SELECT COUNT(*) FROM subscriptions s WHERE s.tenant_id = t.id AND s.status IN ('active','past_due','trialing')) AS active_subscriptions,
            (SELECT MIN(s.current_period_end) FROM subscriptions s WHERE s.tenant_id = t.id AND s.status IN ('active','past_due')) AS nearest_period_end
       FROM tenants t
      WHERE ${whereSql}
      ORDER BY t.created_at DESC
      LIMIT ? OFFSET ?`,
    ...params, query.limit, (query.page - 1) * query.limit,
  );
  return ok(c as never, { items, total, page: query.page, limit: query.limit });
});

// ---------------------------------------------------------------------------
// GET /:id — chi tiết: instances + domains + subscriptions + invoices gần nhất
// + lifecycle timeline (đủ dữ liệu cho màn detail BRD §7.2).
// ---------------------------------------------------------------------------
tenants.get("/:id", async (c) => {
  const db = c.env.CONTROL_DB;
  const id = c.req.param("id");
  const tenant = await one(db, "SELECT * FROM tenants WHERE id = ?", id);
  if (!tenant) throw new ApiError("TENANT_NOT_FOUND", 404);

  const [instances, domains, subscriptions, invoices, lifecycle] = await Promise.all([
    all(
      db,
      `SELECT ai.id, ai.app_key, ac.name AS app_name, ai.runtime_kind, ai.worker_name, ai.dispatch_script_name,
              ai.version, ai.deploy_status, ai.health_status, ai.healthy_at, ai.base_url, ai.created_at
         FROM app_instances ai LEFT JOIN app_catalog ac ON ac.key = ai.app_key
        WHERE ai.tenant_id = ? ORDER BY ai.created_at ASC`,
      id,
    ),
    all(db, "SELECT id, app_instance_id, domain, is_primary, verified_at FROM tenant_domains WHERE tenant_id = ? ORDER BY is_primary DESC", id),
    all(
      db,
      `SELECT s.id, s.app_instance_id, s.plan_id, s.pending_plan_id, s.status, s.billing_period,
              s.current_period_start, s.current_period_end, s.cancel_at_period_end, s.trial_end,
              p.name AS plan_name, p.key AS plan_key, p.app_key, p.price_month
         FROM subscriptions s JOIN plans p ON p.id = s.plan_id
        WHERE s.tenant_id = ? ORDER BY s.created_at DESC`,
      id,
    ),
    all(
      db,
      `SELECT id, number, status, amount, payment_ref_code, subscription_id, period_start, period_end, issued_at, due_at, paid_at
         FROM invoices WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 10`,
      id,
    ),
    all(
      db,
      "SELECT id, from_status, to_status, reason, actor, created_at FROM tenant_lifecycle_events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 20",
      id,
    ),
  ]);

  return ok(c as never, { item: tenant, instances, domains, subscriptions, invoices, lifecycle });
});

// ---------------------------------------------------------------------------
// POST / — tạo tenant (bán hàng có trợ giúp, KHÔNG self-signup). code = slug UNIQUE.
// ---------------------------------------------------------------------------
const createSchema = z.object({
  code: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9-]{1,30}$/, "Slug: chữ thường/số/gạch ngang, bắt đầu bằng chữ, 2-31 ký tự."),
  name: z.string().trim().min(1).max(255),
  contact_email: z.string().trim().email().optional(),
  contact_phone: z.string().trim().max(32).optional(),
  tax_code: z.string().trim().max(32).optional(),
  data_permanent: z.union([z.literal(0), z.literal(1)]).optional(),
  notes: z.string().max(2000).optional(),
});

tenants.post("/", requireRole("operator", "billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const body = await parseBody(c, createSchema);

  // Cờ data_permanent khóa terminate tự động — chỉ super_admin được đặt.
  if (body.data_permanent === 1 && user.role !== "super_admin") throw new ApiError("FORBIDDEN", 403);

  const dup = await one<{ id: string }>(db, "SELECT id FROM tenants WHERE code = ?", body.code);
  if (dup) throw new ApiError("TENANT_CODE_TAKEN", 409);

  const id = genId("tnt");
  const now = nowIso();
  try {
    await run(
      db,
      `INSERT INTO tenants (id, code, name, contact_email, contact_phone, tax_code, status, data_permanent, notes, created_at, updated_at)
       VALUES (?,?,?,?,?,?,'trial',?,?,?,?)`,
      id, body.code, body.name, body.contact_email ?? null, body.contact_phone ?? null,
      body.tax_code ?? null, body.data_permanent ?? 0, body.notes ?? null, now, now,
    );
  } catch (e) {
    // Hàng rào UNIQUE chống race 2 request cùng slug.
    if (String(e).includes("UNIQUE")) throw new ApiError("TENANT_CODE_TAKEN", 409);
    throw e;
  }
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "tenant.create", tenant_id: id, target: id,
    ...actorMeta(c), meta: { code: body.code, name: body.name },
  });
  const created = await one(db, "SELECT * FROM tenants WHERE id = ?", id);
  return ok(c as never, { item: created }, 201);
});

// ---------------------------------------------------------------------------
// PATCH /:id — sửa thông tin liên hệ/ghi chú. KHÔNG đổi code (slug = định danh hạ tầng),
// KHÔNG đổi status (phải đi qua action lifecycle bên dưới).
// ---------------------------------------------------------------------------
const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(255).optional(),
    contact_email: z.string().trim().email().nullable().optional(),
    contact_phone: z.string().trim().max(32).nullable().optional(),
    tax_code: z.string().trim().max(32).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    data_permanent: z.union([z.literal(0), z.literal(1)]).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Không có trường nào để cập nhật." });

tenants.patch("/:id", requireRole("operator", "billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const before = await one<Record<string, unknown>>(db, "SELECT * FROM tenants WHERE id = ?", id);
  if (!before) throw new ApiError("TENANT_NOT_FOUND", 404);

  const body = await parseBody(c, patchSchema);
  if (body.data_permanent !== undefined && user.role !== "super_admin") throw new ApiError("FORBIDDEN", 403);

  const sets: string[] = [];
  const params: unknown[] = [];
  for (const key of ["name", "contact_email", "contact_phone", "tax_code", "notes", "data_permanent"] as const) {
    if (body[key] !== undefined) {
      sets.push(`${key} = ?`);
      params.push(body[key]);
    }
  }
  sets.push("updated_at = ?");
  params.push(nowIso(), id);
  await run(db, `UPDATE tenants SET ${sets.join(", ")} WHERE id = ?`, ...params);

  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "tenant.update", tenant_id: id, target: id,
    ...actorMeta(c), meta: { fields: Object.keys(body) },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM tenants WHERE id = ?", id) });
});

// ---------------------------------------------------------------------------
// Action lifecycle — role theo ma trận: suspend/unsuspend/hold: operator (+super_admin);
// unhold/schedule-terminate/terminate: super_admin ONLY. Reason bắt buộc.
// ---------------------------------------------------------------------------
const reasonSchema = z.object({ reason: z.string().optional() });

const suspendSchema = reasonSchema.extend({
  suspend_reason: z.enum(["overdue", "operational"]).default("operational"),
});

tenants.post("/:id/suspend", requireRole("operator"), async (c) => {
  const user = c.get("user");
  const body = await parseBody(c, suspendSchema);
  const reason = requireReason(body);
  const t = await transitionTenant(c.env, c.req.param("id"), "suspended", {
    actor: user.id, actor_role: user.role, reason, suspend_reason: body.suspend_reason, ...actorMeta(c),
  });
  return ok(c as never, { item: t });
});

tenants.post("/:id/unsuspend", requireRole("operator"), async (c) => {
  const user = c.get("user");
  const body = await parseBody(c, reasonSchema);
  const reason = requireReason(body);
  // Khóa vận hành (suspend_reason='operational') cũng gỡ được ở đây — nhưng phải là NGƯỜI
  // chủ động gỡ kèm lý do (webhook/cron không bao giờ tự gỡ khóa vận hành — RULE F).
  const t = await transitionTenant(c.env, c.req.param("id"), "active", {
    actor: user.id, actor_role: user.role, reason, ...actorMeta(c),
  });
  return ok(c as never, { item: t });
});

tenants.post("/:id/hold", requireRole("operator"), async (c) => {
  const user = c.get("user");
  const body = await parseBody(c, reasonSchema);
  const reason = requireReason(body);
  // manual_hold: đóng băng để review (nghi gian lận/tranh chấp) — transitionTenant tự lưu
  // pre_hold_status; tiền về trong lúc hold → needs_review, KHÔNG tự mở (RULE F.7).
  const t = await transitionTenant(c.env, c.req.param("id"), "manual_hold", {
    actor: user.id, actor_role: user.role, reason, ...actorMeta(c),
  });
  return ok(c as never, { item: t });
});

const unholdSchema = reasonSchema.extend({
  // 'active' = mở hẳn; 'pre_hold' = trả về đúng trạng thái trước khi hold (pre_hold_status).
  to_status: z.enum(["active", "pre_hold"]).default("pre_hold"),
});

tenants.post("/:id/unhold", requireRole(), async (c) => {
  // requireRole() không tham số = CHỈ super_admin qua — ra khỏi hold phải do super admin review.
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const body = await parseBody(c, unholdSchema);
  const reason = requireReason(body);
  const t = await getTenant(db, c.req.param("id"));
  if (t.status !== "manual_hold") throw new ApiError("INVALID_TRANSITION", 409, "Khách hàng không ở trạng thái manual_hold.");
  const target = body.to_status === "active" ? "active" : ((t.pre_hold_status as TenantStatus | null) ?? "active");
  const after = await transitionTenant(c.env, t.id, target, {
    actor: user.id, actor_role: user.role, reason, ...actorMeta(c),
  });
  return ok(c as never, { item: after });
});

const scheduleTerminateSchema = reasonSchema.extend({
  /** ISO UTC; mặc định D+30 (BRD §9.5 — sớm nhất D+30 sau cancel, khách còn cửa reactivate). */
  scheduled_at: z.string().datetime({ offset: true }).optional(),
});

tenants.post("/:id/schedule-terminate", requireRole(), async (c) => {
  // super_admin only — thuộc họ terminate (đặt lịch ngừng hẳn dịch vụ).
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await parseBody(c, scheduleTerminateSchema);
  const reason = requireReason(body);

  // Đưa về cancelled trước (nếu chưa) — countdown terminate chỉ chạy trên tenant đã hủy.
  const t = await getTenant(db, id);
  if (t.status !== "cancelled") {
    await transitionTenant(c.env, id, "cancelled", { actor: user.id, actor_role: user.role, reason, ...actorMeta(c) });
  }
  const scheduledAt = body.scheduled_at ?? expiryIso(30 * DAY_MS);
  await run(db, "UPDATE tenants SET terminated_scheduled_at = ?, updated_at = ? WHERE id = ?", scheduledAt, nowIso(), id);
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "tenant.schedule_terminate", tenant_id: id, target: id,
    reason, ...actorMeta(c), meta: { scheduled_at: scheduledAt },
  });
  return ok(c as never, { item: await one(db, "SELECT * FROM tenants WHERE id = ?", id) });
});

tenants.post("/:id/terminate", requireRole(), async (c) => {
  // BẤT BIẾN #7: terminate CHỈ super_admin + backup verified + (data_permanent → 2 người/24h).
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await parseBody(c, reasonSchema);
  const reason = requireReason(body);

  const t = await getTenant(db, id);
  const now = nowIso();

  // Còn trong countdown reactivate → chưa được ngừng (BRD §5.7).
  if (t.terminated_scheduled_at && now < t.terminated_scheduled_at) {
    throw new ApiError("TERMINATE_TOO_EARLY", 409);
  }

  // Gate backup: PHẢI có backup pre_terminate succeeded với size > 0 (verify export thật).
  const backup = await one<{ id: string; file_key: string | null }>(
    db,
    `SELECT id, file_key FROM backup_jobs
      WHERE tenant_id = ? AND kind = 'pre_terminate' AND status = 'succeeded' AND size_bytes > 0
      ORDER BY created_at DESC LIMIT 1`,
    id,
  );
  if (!backup) throw new ApiError("TERMINATE_NEEDS_BACKUP", 409);

  // App dữ liệu vĩnh viễn (cư dân/công an): cần 2 super_admin xác nhận trong 24h.
  if (t.data_permanent === 1) {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const confirm = await one<{ id: string }>(
      db,
      `SELECT id FROM platform_audit_logs
        WHERE action = 'tenant.terminate_confirm' AND tenant_id = ? AND actor != ?
          AND actor_role = 'super_admin' AND created_at >= ?
        ORDER BY created_at DESC LIMIT 1`,
      id, user.id, since,
    );
    if (!confirm) {
      // Ghi nhận lượt gọi này là xác nhận thứ nhất — super_admin KHÁC gọi lại trong 24h sẽ đi tiếp.
      await writeAudit(db, {
        actor: user.id, actor_role: user.role, action: "tenant.terminate_confirm",
        tenant_id: id, target: id, reason, ...actorMeta(c),
      });
      throw new ApiError("TERMINATE_DATA_PERMANENT", 409);
    }
  }

  // Chuyển trạng thái (chỉ hợp lệ từ suspended/cancelled — transitionTenant enforce cạnh).
  const after = await transitionTenant(c.env, id, "terminated", {
    actor: user.id, actor_role: user.role, reason, ...actorMeta(c),
  });

  // Backup giữ ≥90 ngày sau terminate (retained_until) rồi cron mới purge (BRD §9.5).
  const retainedUntil = expiryIso(90 * DAY_MS);
  await run(db, "UPDATE tenants SET retained_until = ?, updated_at = ? WHERE id = ?", retainedUntil, nowIso(), id);
  await run(db, "UPDATE backup_jobs SET retained_until = ? WHERE id = ?", retainedUntil, backup.id);

  // Đặt job dọn hạ tầng (executor xóa user Worker + KV mapping — B4); mỗi app 1 job.
  const instances = await all<{ app_key: string }>(db, "SELECT app_key FROM app_instances WHERE tenant_id = ?", id);
  for (const ins of instances) {
    await run(
      db,
      `INSERT INTO deploy_jobs (id, tenant_id, app_key, kind, status, created_at, updated_at)
       VALUES (?,?,?,'terminate_cleanup','pending',?,?)`,
      genId("job"), id, ins.app_key, nowIso(), nowIso(),
    );
  }
  return ok(c as never, { item: after, retained_until: retainedUntil, cleanup_jobs: instances.length });
});

// ---------------------------------------------------------------------------
// GET /:id/hub-users — tab "Người dùng hub" (READ-ONLY mọi role — BRD_HUB_SSO §6:
// platform chỉ QUAN SÁT, owner tự quản; không có API platform cấp/thu grant thay khách).
// ---------------------------------------------------------------------------
tenants.get("/:id/hub-users", async (c) => {
  const db = c.env.CONTROL_DB;
  const id = c.req.param("id");
  const tenant = await one<{ id: string }>(db, "SELECT id FROM tenants WHERE id = ?", id);
  if (!tenant) throw new ApiError("TENANT_NOT_FOUND", 404);
  const users = await all(
    db,
    `SELECT u.id, u.email, u.name, u.is_owner, u.is_active, u.must_change_password, u.last_login_at, u.created_at
       FROM portal_users u WHERE u.tenant_id = ? ORDER BY u.is_owner DESC, u.created_at`,
    id,
  );
  const grants = await all(
    db,
    `SELECT g.id, g.portal_user_id, g.app_instance_id, g.access_level, g.created_at, g.revoked_at,
            ai.app_key, ac.name AS app_name
       FROM hub_app_grants g
       JOIN app_instances ai ON ai.id = g.app_instance_id
       LEFT JOIN app_catalog ac ON ac.key = ai.app_key
      WHERE g.tenant_id = ? ORDER BY g.created_at DESC`,
    id,
  );
  return ok(c as never, { users, grants });
});

export default tenants;
