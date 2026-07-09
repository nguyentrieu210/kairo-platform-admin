import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody, parseQuery } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso, expiryIso } from "../lib/time";
import { writeAudit } from "../lib/audit";
import { adminAuth, requireRole, requireReason } from "../middleware/auth";
import { createRenewalInvoice, nextInvoiceNumber, issueLicense } from "../lib/billing";

/**
 * /api/admin/subscriptions — bán mới / đổi gói / hủy (BRD §5.1, §5.6; B4).
 * Sửa: billing_admin. Đọc: mọi role.
 */
const subs = new Hono<AppEnv>();

subs.use("*", adminAuth);

const DAY_MS = 86400000;

/** Trạng thái thuê bao còn "sống" — chặn bán trùng app cho cùng tenant. */
const LIVE_STATUSES = ["trialing", "pending_payment", "active", "past_due"] as const;

// ---------------------------------------------------------------------------
// GET / — danh sách (filter tenant/status/app + phân trang).
// ---------------------------------------------------------------------------
const listQuerySchema = z.object({
  tenant_id: z.string().trim().optional(),
  status: z.enum(["trialing", "pending_payment", "active", "past_due", "cancelled", "expired"]).optional(),
  app_key: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

subs.get("/", async (c) => {
  const db = c.env.CONTROL_DB;
  const query = parseQuery(c, listQuerySchema);

  const where: string[] = ["1=1"];
  const params: unknown[] = [];
  if (query.tenant_id) {
    where.push("s.tenant_id = ?");
    params.push(query.tenant_id);
  }
  if (query.status) {
    where.push("s.status = ?");
    params.push(query.status);
  }
  if (query.app_key) {
    where.push("p.app_key = ?");
    params.push(query.app_key);
  }
  const whereSql = where.join(" AND ");
  const total = (await one<{ n: number }>(
    db, `SELECT COUNT(*) AS n FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE ${whereSql}`, ...params,
  ))?.n ?? 0;
  const items = await all(
    db,
    `SELECT s.id, s.tenant_id, s.app_instance_id, s.plan_id, s.pending_plan_id, s.status, s.billing_period,
            s.current_period_start, s.current_period_end, s.cancel_at_period_end, s.trial_end, s.created_at,
            t.code AS tenant_code, t.name AS tenant_name,
            p.app_key, p.key AS plan_key, p.name AS plan_name, p.price_month
       FROM subscriptions s
       JOIN tenants t ON t.id = s.tenant_id
       JOIN plans p ON p.id = s.plan_id
      WHERE ${whereSql}
      ORDER BY s.created_at DESC
      LIMIT ? OFFSET ?`,
    ...params, query.limit, (query.page - 1) * query.limit,
  );
  return ok(c as never, { items, total, page: query.page, limit: query.limit });
});

// ---------------------------------------------------------------------------
// GET /:id — chi tiết + invoice của thuê bao.
// ---------------------------------------------------------------------------
subs.get("/:id", async (c) => {
  const db = c.env.CONTROL_DB;
  const id = c.req.param("id");
  const item = await one(
    db,
    `SELECT s.*, t.code AS tenant_code, t.name AS tenant_name, t.status AS tenant_status,
            p.app_key, p.key AS plan_key, p.name AS plan_name, p.price_month,
            pp.name AS pending_plan_name,
            ai.deploy_status, ai.base_url
       FROM subscriptions s
       JOIN tenants t ON t.id = s.tenant_id
       JOIN plans p ON p.id = s.plan_id
       LEFT JOIN plans pp ON pp.id = s.pending_plan_id
       LEFT JOIN app_instances ai ON ai.id = s.app_instance_id
      WHERE s.id = ?`,
    id,
  );
  if (!item) throw new ApiError("SUBSCRIPTION_NOT_FOUND", 404);
  const invoices = await all(
    db,
    `SELECT id, number, status, amount, payment_ref_code, period_start, period_end, issued_at, due_at, paid_at
       FROM invoices WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 10`,
    id,
  );
  return ok(c as never, { item, invoices });
});

// ---------------------------------------------------------------------------
// POST / — bán mới (BRD §5.1): tạo app_instance (nếu chưa có) + subscription
// pending_payment + invoice đầu tiên (due +7 ngày, kèm payment_ref_code cho VietQR).
// ---------------------------------------------------------------------------
const createSchema = z.object({
  tenant_id: z.string().trim().min(1),
  app_key: z.string().trim().min(1),
  plan_id: z.string().trim().min(1),
  billing_period: z.enum(["month", "year"]).default("year"),
});

subs.post("/", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const body = await parseBody(c, createSchema);

  const tenant = await one<{ id: string; status: string }>(db, "SELECT id, status FROM tenants WHERE id = ?", body.tenant_id);
  if (!tenant) throw new ApiError("TENANT_NOT_FOUND", 404);
  if (["terminated", "cancelled"].includes(tenant.status)) {
    throw new ApiError("CONFLICT", 409, "Khách hàng đã hủy/ngừng dịch vụ — reactivate trước khi bán.");
  }
  const app = await one<{ key: string }>(db, "SELECT key FROM app_catalog WHERE key = ? AND is_active = 1", body.app_key);
  if (!app) throw new ApiError("APP_NOT_FOUND", 404);
  const plan = await one<{ id: string; app_key: string; name: string }>(
    db, "SELECT id, app_key, name FROM plans WHERE id = ? AND is_active = 1", body.plan_id,
  );
  if (!plan) throw new ApiError("PLAN_NOT_FOUND", 404);
  if (plan.app_key !== body.app_key) throw new ApiError("PLAN_APP_MISMATCH", 400);

  const now = nowIso();

  // Instance: 1 tenant × 1 app = 1 instance (UNIQUE) — chưa có thì tạo pending chờ provisioning.
  let instance = await one<{ id: string }>(
    db, "SELECT id FROM app_instances WHERE tenant_id = ? AND app_key = ?", body.tenant_id, body.app_key,
  );
  if (!instance) {
    const instanceId = genId("ins");
    await run(
      db,
      `INSERT INTO app_instances (id, tenant_id, app_key, runtime_kind, deploy_status, created_at, updated_at)
       VALUES (?,?,?,'wfp','pending',?,?)`,
      instanceId, body.tenant_id, body.app_key, now, now,
    );
    instance = { id: instanceId };
  }

  // Chặn bán trùng: instance này đã có thuê bao còn sống → không tạo thêm.
  const existing = await one<{ id: string }>(
    db,
    `SELECT id FROM subscriptions WHERE app_instance_id = ? AND status IN (${LIVE_STATUSES.map(() => "?").join(",")})`,
    instance.id, ...LIVE_STATUSES,
  );
  if (existing) throw new ApiError("SUBSCRIPTION_EXISTS", 409);

  const subId = genId("sub");
  await run(
    db,
    `INSERT INTO subscriptions (id, tenant_id, app_instance_id, plan_id, status, billing_period, created_at, updated_at)
     VALUES (?,?,?,?,'pending_payment',?,?,?)`,
    subId, body.tenant_id, instance.id, body.plan_id, body.billing_period, now, now,
  );

  // Invoice đầu: kỳ tính từ NOW, hạn thanh toán +7 ngày (giá + bundle discount do lib/billing lo).
  const invoice = await createRenewalInvoice(db, {
    tenantId: body.tenant_id,
    subscriptionId: subId,
    planId: body.plan_id,
    period: body.billing_period,
    periodStart: now,
    dueAt: expiryIso(7 * DAY_MS),
    actor: user.id,
  });

  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "subscription.create",
    tenant_id: body.tenant_id, target: subId,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { app_key: body.app_key, plan: plan.name, billing_period: body.billing_period, invoice: invoice.number },
  });
  return ok(c as never, {
    item: await one(db, "SELECT * FROM subscriptions WHERE id = ?", subId),
    instance_id: instance.id,
    invoice,
  }, 201);
});

// ---------------------------------------------------------------------------
// PATCH /:id — đổi gói giữa kỳ (B4):
// - Upgrade: invoice chênh lệch = (giá mới − cũ) × ngày còn lại / ngày kỳ, làm tròn NGHÌN đồng.
// - Downgrade: ghi pending_plan_id — cron áp ở đầu kỳ sau (không hoàn tiền).
// ---------------------------------------------------------------------------
const changePlanSchema = z.object({
  plan_id: z.string().trim().min(1),
  reason: z.string().optional(),
});

subs.patch("/:id", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await parseBody(c, changePlanSchema);

  const sub = await one<{
    id: string; tenant_id: string; app_instance_id: string; plan_id: string; status: string;
    billing_period: "month" | "year"; current_period_start: string | null; current_period_end: string | null;
  }>(db, "SELECT * FROM subscriptions WHERE id = ?", id);
  if (!sub) throw new ApiError("SUBSCRIPTION_NOT_FOUND", 404);
  // Đổi gói giữa kỳ chỉ với thuê bao đang chạy có kỳ hạn — chưa kích hoạt thì hủy bán lại.
  if (sub.status !== "active" || !sub.current_period_start || !sub.current_period_end) {
    throw new ApiError("SUBSCRIPTION_NOT_ACTIVE", 409);
  }

  const oldPlan = await one<{ id: string; name: string; price_month: number; app_key: string }>(
    db, "SELECT id, name, price_month, app_key FROM plans WHERE id = ?", sub.plan_id,
  );
  const newPlan = await one<{ id: string; name: string; price_month: number; app_key: string }>(
    db, "SELECT id, name, price_month, app_key FROM plans WHERE id = ? AND is_active = 1", body.plan_id,
  );
  if (!oldPlan || !newPlan) throw new ApiError("PLAN_NOT_FOUND", 404);
  if (newPlan.app_key !== oldPlan.app_key) throw new ApiError("PLAN_APP_MISMATCH", 400);
  if (newPlan.id === oldPlan.id) throw new ApiError("CONFLICT", 409, "Thuê bao đang ở đúng gói này.");

  const now = nowIso();
  const meta = {
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
  };

  // DOWNGRADE (giá mới < giá cũ): hiệu lực đầu kỳ sau — chỉ ghi pending_plan_id.
  if (newPlan.price_month < oldPlan.price_month) {
    await run(db, "UPDATE subscriptions SET pending_plan_id = ?, updated_at = ? WHERE id = ?", newPlan.id, now, id);
    await writeAudit(db, {
      actor: user.id, actor_role: user.role, action: "subscription.downgrade_scheduled",
      tenant_id: sub.tenant_id, target: id, reason: body.reason ?? null, ...meta,
      meta: { from_plan: oldPlan.name, to_plan: newPlan.name, effective: "next_period" },
    });
    return ok(c as never, {
      item: await one(db, "SELECT * FROM subscriptions WHERE id = ?", id),
      change: "downgrade_scheduled",
    });
  }

  // UPGRADE: chênh lệch theo ngày còn lại của kỳ hiện tại (B4), làm tròn nghìn đồng.
  const months = sub.billing_period === "year" ? 12 : 1;
  const periodDays = Math.max(1, Math.round((Date.parse(sub.current_period_end) - Date.parse(sub.current_period_start)) / DAY_MS));
  const daysRemaining = Math.min(periodDays, Math.max(0, Math.ceil((Date.parse(sub.current_period_end) - Date.now()) / DAY_MS)));
  const rawDiff = ((newPlan.price_month - oldPlan.price_month) * months * daysRemaining) / periodDays;
  const diffAmount = Math.round(rawDiff / 1000) * 1000;

  // Áp gói NGAY (bán hàng có trợ giúp — billing_admin thao tác có chủ đích) + ký license mới.
  await run(db, "UPDATE subscriptions SET plan_id = ?, pending_plan_id = NULL, updated_at = ? WHERE id = ?", newPlan.id, now, id);
  let licenseApplied = false;
  try {
    licenseApplied = (await issueLicense(c.env, { tenantId: sub.tenant_id, subscriptionId: id, actor: user.id })).applied;
  } catch {
    // Chưa cấu hình khóa license / tenant chưa reachable — không chặn nghiệp vụ đổi gói.
  }

  // Invoice chênh lệch: subscription_id = NULL CÓ CHỦ ĐÍCH — applyPaymentSuccess không được
  // cộng thêm 1 kỳ khi khách trả hóa đơn chênh lệch (kỳ hạn giữ nguyên). Link qua meta_json.
  let invoiceOut: { id: string; number: string; amount: number } | null = null;
  if (diffAmount > 0) {
    const { number, refCode } = await nextInvoiceNumber(db);
    const invId = genId("inv");
    await run(
      db,
      `INSERT INTO invoices (id, tenant_id, subscription_id, number, status, amount, payment_ref_code,
         period_start, period_end, issued_at, due_at, created_at, updated_at)
       VALUES (?,?,NULL,?,'issued',?,?,?,?,?,?,?,?)`,
      invId, sub.tenant_id, number, diffAmount, refCode,
      now, sub.current_period_end, now, expiryIso(7 * DAY_MS), now, now,
    );
    await run(
      db,
      "INSERT INTO invoice_items (id, invoice_id, description, qty, unit_amount, amount, meta_json, created_at) VALUES (?,?,?,1,?,?,?,?)",
      genId("ivi"), invId,
      `Nâng cấp gói ${oldPlan.name} → ${newPlan.name} (${daysRemaining}/${periodDays} ngày còn lại của kỳ)`,
      diffAmount, diffAmount,
      JSON.stringify({ kind: "plan_upgrade", subscription_id: id, from_plan_id: oldPlan.id, to_plan_id: newPlan.id }),
      now,
    );
    invoiceOut = { id: invId, number, amount: diffAmount };
  }

  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "subscription.upgrade",
    tenant_id: sub.tenant_id, target: id, reason: body.reason ?? null, ...meta,
    meta: {
      from_plan: oldPlan.name, to_plan: newPlan.name, diff_amount: diffAmount,
      days_remaining: daysRemaining, period_days: periodDays, license_applied: licenseApplied,
      invoice: invoiceOut?.number ?? null,
    },
  });
  return ok(c as never, {
    item: await one(db, "SELECT * FROM subscriptions WHERE id = ?", id),
    change: "upgrade",
    invoice: invoiceOut,
    license_applied: licenseApplied,
  });
});

// ---------------------------------------------------------------------------
// POST /:id/cancel — hủy cuối kỳ (cancel_at_period_end=1; cron chuyển cancelled khi hết kỳ).
// ---------------------------------------------------------------------------
subs.post("/:id/cancel", requireRole("billing_admin"), async (c) => {
  const db = c.env.CONTROL_DB;
  const user = c.get("user");
  const id = c.req.param("id");
  const body = await parseBody(c, z.object({ reason: z.string().optional() }));
  const reason = requireReason(body);

  const sub = await one<{ id: string; tenant_id: string; status: string; current_period_end: string | null; cancel_at_period_end: number }>(
    db, "SELECT id, tenant_id, status, current_period_end, cancel_at_period_end FROM subscriptions WHERE id = ?", id,
  );
  if (!sub) throw new ApiError("SUBSCRIPTION_NOT_FOUND", 404);
  if (["cancelled", "expired"].includes(sub.status)) throw new ApiError("CONFLICT", 409, "Thuê bao đã hủy/hết hạn.");

  await run(db, "UPDATE subscriptions SET cancel_at_period_end = 1, updated_at = ? WHERE id = ?", nowIso(), id);
  await writeAudit(db, {
    actor: user.id, actor_role: user.role, action: "subscription.cancel",
    tenant_id: sub.tenant_id, target: id, reason,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { effective_at: sub.current_period_end },
  });
  return ok(c as never, {
    item: await one(db, "SELECT * FROM subscriptions WHERE id = ?", id),
    effective_at: sub.current_period_end,
  });
});

export default subs;
