import { genId } from "./id";
import { nowIso } from "./time";
import { one, all, run } from "./db";
import { ApiError } from "./errors";
import { writeAudit } from "./audit";
import { signLicense, type LicensePayload } from "./license";
import { callTenant } from "./hmac";
import { transitionTenant } from "./lifecycle";
import type { Env } from "../types";

/**
 * Billing engine — RULE F + §4 SAAS_PLATFORM_OPERATIONS.md.
 * - Cấp số invoice/ref: pre-read + CAS + hàng rào UNIQUE (chuẩn KeToan, chống trùng concurrent).
 * - applyPaymentSuccess(): 1 hàm duy nhất đưa tenant về active từ MỌI state nợ (trừ manual_hold).
 */

// ---------------------------------------------------------------------------
// Cấp số
// ---------------------------------------------------------------------------
async function nextSeq(db: D1Database, key: string): Promise<number> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await one<{ next_value: number }>(db, "SELECT next_value FROM sequences WHERE key = ?", key);
    if (!row) {
      const r = await run(db, "INSERT OR IGNORE INTO sequences (key, next_value) VALUES (?, 2)", key);
      if ((r.meta?.changes ?? 0) === 1) return 1;
      continue; // thua race INSERT — đọc lại
    }
    const r = await run(
      db,
      "UPDATE sequences SET next_value = next_value + 1 WHERE key = ? AND next_value = ?",
      key, row.next_value,
    );
    if ((r.meta?.changes ?? 0) === 1) return row.next_value; // CAS thắng
  }
  throw new ApiError("CONFLICT", 409, "Cấp số đang bận, vui lòng thử lại.");
}

export async function nextInvoiceNumber(db: D1Database): Promise<{ number: string; refCode: string }> {
  const n = await nextSeq(db, "invoice");
  return { number: `AW-INV-${String(n).padStart(6, "0")}`, refCode: `AW${n}` };
}

// ---------------------------------------------------------------------------
// Kỳ & giá
// ---------------------------------------------------------------------------
const DAY_MS = 86400000;

export function addPeriod(fromIso: string, period: "month" | "year"): string {
  const d = new Date(fromIso);
  // Năm trả trước tặng 2 tháng (pricing_rules annual_bonus) — áp ở amountForPeriod, kỳ vẫn 12+2 tháng.
  if (period === "year") d.setUTCMonth(d.getUTCMonth() + 14);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Giá 1 kỳ theo plan + pricing_rules (bundle −20% từ app trả phí thứ 2 của cùng tenant). */
export async function amountForPeriod(
  db: D1Database,
  args: { tenantId: string; planId: string; period: "month" | "year"; excludeSubscriptionId?: string },
): Promise<{ amount: number; items: { description: string; amount: number }[] }> {
  const plan = await one<{ price_month: number; name: string; app_key: string }>(
    db, "SELECT price_month, name, app_key FROM plans WHERE id = ?", args.planId,
  );
  if (!plan) throw new ApiError("PLAN_NOT_FOUND", 404);
  const months = args.period === "year" ? 12 : 1; // năm: trả 12 tháng, dùng 14 (annual_bonus)
  let amount = plan.price_month * months;
  const items = [{
    description: `${plan.name} — ${args.period === "year" ? "12 tháng (tặng 2 tháng)" : "1 tháng"}`,
    amount,
  }];
  // Bundle discount: tenant đã có subscription active/past_due của app KHÁC → −20%.
  const rule = await one<{ params_json: string }>(
    db, "SELECT params_json FROM pricing_rules WHERE kind='bundle_discount' AND is_active=1 LIMIT 1",
  );
  if (rule) {
    const pct: number = JSON.parse(rule.params_json).pct ?? 20;
    const others = await one<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM subscriptions s
        JOIN app_instances ai ON ai.id = s.app_instance_id
       WHERE s.tenant_id = ? AND s.status IN ('active','past_due')
         AND ai.app_key != ? AND s.id != COALESCE(?, '')`,
      args.tenantId, plan.app_key, args.excludeSubscriptionId ?? null,
    );
    if ((others?.n ?? 0) > 0) {
      const discount = -Math.round((amount * pct) / 100 / 1000) * 1000; // làm tròn nghìn đồng
      amount += discount;
      items.push({ description: `Ưu đãi combo nhiều ứng dụng (−${pct}%)`, amount: discount });
    }
  }
  return { amount, items };
}

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------
export async function createRenewalInvoice(
  db: D1Database,
  args: {
    tenantId: string;
    subscriptionId: string;
    planId: string;
    period: "month" | "year";
    periodStart: string;
    dueAt: string;
    actor: string;
  },
): Promise<{ id: string; number: string; amount: number }> {
  const { amount, items } = await amountForPeriod(db, {
    tenantId: args.tenantId, planId: args.planId, period: args.period, excludeSubscriptionId: args.subscriptionId,
  });
  const { number, refCode } = await nextInvoiceNumber(db);
  const now = nowIso();
  const id = genId("inv");
  await run(
    db,
    `INSERT INTO invoices (id, tenant_id, subscription_id, number, status, amount, payment_ref_code,
       period_start, period_end, issued_at, due_at, created_at, updated_at)
     VALUES (?,?,?,?,'issued',?,?,?,?,?,?,?,?)`,
    id, args.tenantId, args.subscriptionId, number, amount, refCode,
    args.periodStart, addPeriod(args.periodStart, args.period), now, args.dueAt, now, now,
  );
  for (const it of items) {
    await run(
      db,
      "INSERT INTO invoice_items (id, invoice_id, description, qty, unit_amount, amount, created_at) VALUES (?,?,?,1,?,?,?)",
      genId("ivi"), id, it.description, it.amount, it.amount, now,
    );
  }
  await writeAudit(db, { actor: args.actor, action: "invoice.issue", tenant_id: args.tenantId, target: id, meta: { number, amount } });
  return { id, number, amount };
}

// ---------------------------------------------------------------------------
// License
// ---------------------------------------------------------------------------
/** Ký license mới cho 1 subscription (theo plan_features) + apply sang tenant (best-effort). */
export async function issueLicense(
  env: Env,
  args: {
    tenantId: string;
    subscriptionId: string;
    readOnly?: boolean;
    suspended?: boolean;
    actor: string;
  },
): Promise<{ licenseId: string; applied: boolean }> {
  const db = env.CONTROL_DB;
  const sub = await one<{
    id: string; plan_id: string; app_instance_id: string; current_period_end: string | null;
    plan_key: string; app_key: string; tenant_code: string; base_url: string | null;
  }>(
    db,
    `SELECT s.id, s.plan_id, s.app_instance_id, s.current_period_end,
            p.key AS plan_key, p.app_key, t.code AS tenant_code, ai.base_url
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
       JOIN tenants t ON t.id = s.tenant_id
       JOIN app_instances ai ON ai.id = s.app_instance_id
      WHERE s.id = ?`,
    args.subscriptionId,
  );
  if (!sub) throw new ApiError("SUBSCRIPTION_NOT_FOUND", 404);

  const features: LicensePayload["features"] = {};
  for (const f of await all<{ feature_key: string; value_json: string }>(
    db, "SELECT feature_key, value_json FROM plan_features WHERE plan_id = ?", sub.plan_id,
  )) {
    (features as Record<string, unknown>)[f.feature_key] = JSON.parse(f.value_json);
  }

  const now = nowIso();
  const payload: LicensePayload = {
    v: 1,
    tenantCode: sub.tenant_code,
    appKey: sub.app_key,
    planKey: sub.plan_key,
    features,
    readOnly: args.readOnly ?? false,
    suspended: args.suspended ?? false,
    maintenanceMode: false,
    issuedAt: now,
    expiresAt: sub.current_period_end ?? now,
  };
  const token = await signLicense(env.LICENSE_PRIVATE_KEY, payload);

  await run(db, "UPDATE tenant_licenses SET status='superseded' WHERE app_instance_id=? AND status='active'", sub.app_instance_id);
  const licenseId = genId("lic");
  await run(
    db,
    `INSERT INTO tenant_licenses (id, tenant_id, app_instance_id, features_json, license_token, status, issued_at, expires_at, created_at)
     VALUES (?,?,?,?,?,'active',?,?,?)`,
    licenseId, args.tenantId, sub.app_instance_id, JSON.stringify(payload), token, now, payload.expiresAt, now,
  );

  // Apply sang tenant qua HMAC — best-effort retry 3 lần; fail KHÔNG rollback (cron/manual resend).
  let applied = false;
  for (let i = 0; i < 3 && !applied; i++) {
    try {
      const res = await callTenant(db, { id: sub.app_instance_id, base_url: sub.base_url }, sub.tenant_code,
        "POST", "/api/platform/apply-license", { license: token });
      applied = res.status >= 200 && res.status < 300;
    } catch {
      applied = false;
    }
  }
  if (applied) await run(db, "UPDATE tenant_licenses SET delivered_at=? WHERE id=?", nowIso(), licenseId);
  await writeAudit(db, {
    actor: args.actor, action: "license.issue", tenant_id: args.tenantId, target: licenseId,
    meta: { subscriptionId: args.subscriptionId, applied, expiresAt: payload.expiresAt },
  });
  return { licenseId, applied };
}

// ---------------------------------------------------------------------------
// applyPaymentSuccess — RULE F (1 hàm duy nhất, không xử lẻ từng state)
// ---------------------------------------------------------------------------
/**
 * Sau khi invoice→paid: gia hạn subscription + ký license mới + đưa tenant về active
 * từ MỌI state nợ — TRỪ manual_hold (route webhook đã chặn trước khi gọi hàm này).
 * Auto-unsuspend CHỈ khi suspend_reason='overdue'; khóa vận hành giữ nguyên.
 */
export async function applyPaymentSuccess(
  env: Env,
  args: { invoiceId: string; actor: string },
): Promise<void> {
  const db = env.CONTROL_DB;
  const inv = await one<{
    id: string; tenant_id: string; subscription_id: string | null; period_end: string | null;
  }>(db, "SELECT id, tenant_id, subscription_id, period_end FROM invoices WHERE id = ?", args.invoiceId);
  if (!inv) throw new ApiError("INVOICE_NOT_FOUND", 404);

  const now = nowIso();
  if (inv.subscription_id) {
    const sub = await one<{ id: string; billing_period: "month" | "year"; current_period_end: string | null }>(
      db, "SELECT id, billing_period, current_period_end FROM subscriptions WHERE id = ?", inv.subscription_id,
    );
    if (sub) {
      // Gia hạn từ max(now, period_end cũ) — trả sớm không mất ngày, trả trễ tính từ hôm nay.
      const base = sub.current_period_end && sub.current_period_end > now ? sub.current_period_end : now;
      const newEnd = inv.period_end && inv.period_end > base ? inv.period_end : addPeriod(base, sub.billing_period);
      await run(
        db,
        "UPDATE subscriptions SET status='active', current_period_start=?, current_period_end=?, updated_at=? WHERE id=?",
        base, newEnd, now, sub.id,
      );
      await issueLicense(env, { tenantId: inv.tenant_id, subscriptionId: sub.id, actor: args.actor });
    }
  }

  const tenant = await one<{ status: string; suspend_reason: string | null }>(
    db, "SELECT status, suspend_reason FROM tenants WHERE id = ?", inv.tenant_id,
  );
  const debtStates = ["past_due", "grace", "limited", "suspended"];
  if (tenant && debtStates.includes(tenant.status)) {
    const operational = tenant.status === "suspended" && tenant.suspend_reason === "operational";
    if (!operational) {
      await transitionTenant(env, inv.tenant_id, "active", {
        actor: args.actor, reason: "Thanh toán thành công — tự động mở lại dịch vụ.",
      });
    }
  } else if (tenant && tenant.status === "trial") {
    await transitionTenant(env, inv.tenant_id, "active", {
      actor: args.actor, reason: "Thanh toán lần đầu — kích hoạt chính thức.",
    });
  }
}
