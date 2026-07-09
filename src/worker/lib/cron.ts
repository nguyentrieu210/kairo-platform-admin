import { one, all, run } from "./db";
import { nowIso, todayVN, expiryIso } from "./time";
import { createRenewalInvoice, issueLicense } from "./billing";
import { transitionTenant } from "./lifecycle";
import { callTenant } from "./hmac";
import { sendNotification } from "./notify";
import { genId } from "./id";
import type { Env, TenantStatus } from "../types";

/**
 * Cron control plane (B2) — chạy 2 lượt/ngày, thuật toán DECLARATIVE: quét trạng thái
 * "đáng-lẽ-phải-là" theo NGÀY LỊCH VN, không giả định chạy đúng giờ (bù lỡ tự nhiên).
 * Idempotent nhờ: dedup_key UNIQUE (notification), check invoice tồn tại (renewal),
 * transitionTenant idempotent, backup pending check. Mỗi mục bọc try/catch riêng —
 * 1 mục lỗi không giết cả cron.
 */

const DAY_MS = 86400000;
const VN_OFFSET_MS = 7 * 3600 * 1000;

/** ISO UTC → ngày lịch VN 'YYYY-MM-DD'. */
function vnDate(iso: string): string {
  return new Date(new Date(iso).getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

/** Số ngày lịch từ a → b ('YYYY-MM-DD'); dương nếu b sau a. */
function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
}

/** Cộng n ngày vào 'YYYY-MM-DD'. */
function addDays(ymd: string, days: number): string {
  return new Date(Date.parse(ymd) + days * DAY_MS).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Mốc dunning (BRD §9.4): T-30 chỉ gói năm; D+ = sau hạn kèm hậu quả leo thang.
// ---------------------------------------------------------------------------
export const MILESTONES: { key: string; offset: number; yearOnly?: boolean; message: string }[] = [
  { key: "T-30", offset: -30, yearOnly: true, message: "Dịch vụ sẽ đến hạn gia hạn trong 30 ngày. Vui lòng thanh toán hóa đơn để không gián đoạn." },
  { key: "T-7", offset: -7, message: "Còn 7 ngày đến hạn thanh toán. Vui lòng thanh toán để dịch vụ liên tục." },
  { key: "T-3", offset: -3, message: "Còn 3 ngày đến hạn thanh toán." },
  { key: "T-1", offset: -1, message: "NGÀY MAI là hạn thanh toán. Quá hạn dịch vụ sẽ chuyển sang trạng thái nợ." },
  { key: "D+1", offset: 1, message: "Hóa đơn đã QUÁ HẠN 1 ngày. Sau 7 ngày quá hạn hệ thống chuyển CHỈ-ĐỌC, sau 10 ngày TẠM KHÓA dịch vụ." },
  { key: "D+3", offset: 3, message: "Hóa đơn đã quá hạn 3 ngày. Còn 4 ngày trước khi hệ thống chuyển CHỈ-ĐỌC." },
  { key: "D+7", offset: 7, message: "Hóa đơn quá hạn 7 ngày — hệ thống đã/sắp chuyển CHỈ-ĐỌC và sẽ TẠM KHÓA sau 10 ngày quá hạn. Thanh toán để mở lại ngay." },
];

export type DunningItem = {
  tenant_id: string;
  tenant_name: string;
  subscription_id: string;
  invoice_id: string;
  invoice_number: string;
  amount: number;
  due_at: string;
  billing_period: "month" | "year";
  milestone: string;
  milestone_date: string; // ngày lịch VN mốc này tới
  dedup_key: string;
  already_sent: boolean;
  message: string;
};

/**
 * Gom mọi mốc dunning của các invoice issued/overdue có subscription — dùng chung cho
 * cron (gửi mốc đã tới) và màn preview (mốc sắp gửi). dedup_key = tenant:sub:period_end:mốc.
 */
export async function collectDunning(db: D1Database): Promise<DunningItem[]> {
  const rows = await all<{
    invoice_id: string; number: string; amount: number; due_at: string;
    tenant_id: string; tenant_name: string; tenant_status: string;
    subscription_id: string; billing_period: "month" | "year";
    current_period_end: string | null; period_start: string | null;
  }>(
    db,
    `SELECT i.id AS invoice_id, i.number, i.amount, i.due_at, i.period_start,
            t.id AS tenant_id, t.name AS tenant_name, t.status AS tenant_status,
            s.id AS subscription_id, s.billing_period, s.current_period_end
       FROM invoices i
       JOIN subscriptions s ON s.id = i.subscription_id
       JOIN tenants t ON t.id = i.tenant_id
      WHERE i.status IN ('issued','overdue') AND i.due_at IS NOT NULL`,
  );

  const items: DunningItem[] = [];
  for (const r of rows) {
    // Tenant đã ngừng hẳn thì thôi nhắc.
    if (r.tenant_status === "terminated") continue;
    const dueDate = vnDate(r.due_at);
    // Chu kỳ trong dedup key: period_end hiện tại của sub (kèm chu kỳ — RULE G).
    const cycle = r.current_period_end ?? r.period_start ?? "first";
    const sent = await all<{ dedup_key: string }>(
      db, "SELECT dedup_key FROM notification_logs WHERE dedup_key LIKE ?", `${r.tenant_id}:${r.subscription_id}:${cycle}:%`,
    );
    const sentSet = new Set(sent.map((s) => s.dedup_key));
    for (const m of MILESTONES) {
      if (m.yearOnly && r.billing_period !== "year") continue;
      const dedupKey = `${r.tenant_id}:${r.subscription_id}:${cycle}:${m.key}`;
      items.push({
        tenant_id: r.tenant_id,
        tenant_name: r.tenant_name,
        subscription_id: r.subscription_id,
        invoice_id: r.invoice_id,
        invoice_number: r.number,
        amount: r.amount,
        due_at: r.due_at,
        billing_period: r.billing_period,
        milestone: m.key,
        milestone_date: addDays(dueDate, m.offset),
        dedup_key: dedupKey,
        already_sent: sentSet.has(dedupKey),
        message: m.message,
      });
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// runDailyCron — 8 mục theo B2, trả counts từng mục.
// ---------------------------------------------------------------------------
export async function runDailyCron(env: Env): Promise<Record<string, number>> {
  const db = env.CONTROL_DB;
  const today = todayVN(); // (1) mốc so sánh duy nhất — ngày lịch VN
  const counts: Record<string, number> = {
    renewal_invoices: 0, dunning_sent: 0, invoices_marked_overdue: 0,
    tenants_past_due: 0, tenants_limited: 0, tenants_suspended: 0,
    subscriptions_cancelled: 0, backups_queued: 0, health_checks: 0,
    sessions_cleaned: 0, health_rows_pruned: 0, errors: 0,
  };

  // (2) Sinh invoice gia hạn: active, period_end trong ≤30 ngày (năm) / ≤7 ngày (tháng),
  // chưa có invoice issued/overdue cho kỳ kế (period_start = current_period_end).
  try {
    const subs = await all<{
      id: string; tenant_id: string; plan_id: string; pending_plan_id: string | null;
      billing_period: "month" | "year"; current_period_end: string;
    }>(
      db,
      `SELECT id, tenant_id, plan_id, pending_plan_id, billing_period, current_period_end
         FROM subscriptions
        WHERE status = 'active' AND cancel_at_period_end = 0 AND current_period_end IS NOT NULL`,
    );
    for (const s of subs) {
      try {
        const window = s.billing_period === "year" ? 30 : 7;
        if (diffDays(today, vnDate(s.current_period_end)) > window) continue;
        const existing = await one<{ id: string }>(
          db,
          "SELECT id FROM invoices WHERE subscription_id = ? AND period_start = ? AND status IN ('issued','overdue')",
          s.id, s.current_period_end,
        );
        if (existing) continue;
        // Downgrade chờ (B4): áp pending_plan_id ở ranh giới kỳ — invoice gia hạn tính theo gói mới.
        let planId = s.plan_id;
        if (s.pending_plan_id) {
          await run(db, "UPDATE subscriptions SET plan_id = ?, pending_plan_id = NULL, updated_at = ? WHERE id = ?",
            s.pending_plan_id, nowIso(), s.id);
          planId = s.pending_plan_id;
        }
        await createRenewalInvoice(db, {
          tenantId: s.tenant_id, subscriptionId: s.id, planId,
          period: s.billing_period, periodStart: s.current_period_end,
          dueAt: s.current_period_end, actor: "cron",
        });
        counts.renewal_invoices++;
      } catch (e) {
        counts.errors++;
        console.error("cron renewal failed:", String(e).slice(0, 200));
      }
    }
  } catch (e) {
    counts.errors++;
    console.error("cron step2 failed:", String(e).slice(0, 200));
  }

  // (3) Dunning: mốc đã tới (≤ hôm nay, ngày lịch VN) mà chưa gửi → gửi 1 lần (dedup UNIQUE).
  try {
    for (const item of await collectDunning(db)) {
      if (item.already_sent || item.milestone_date > today) continue;
      try {
        const res = await sendNotification(db, {
          tenantId: item.tenant_id,
          channel: "email",
          eventKey: `dunning_${item.milestone}`,
          dedupKey: item.dedup_key,
          payload: {
            invoice_number: item.invoice_number,
            amount: item.amount,
            due_at: item.due_at,
            milestone: item.milestone,
            message: item.message,
          },
        });
        if (res.sent) counts.dunning_sent++;
      } catch (e) {
        counts.errors++;
        console.error("cron dunning failed:", String(e).slice(0, 200));
      }
    }
  } catch (e) {
    counts.errors++;
    console.error("cron step3 failed:", String(e).slice(0, 200));
  }

  // (4) Lifecycle theo due_at (ngày VN): ≥1 → invoice overdue + tenant past_due;
  // ≥7 → limited + license readOnly; ≥10 → suspended (reason=overdue) + license suspended.
  // CHỈ đụng tenant suspend_reason IS NULL/'overdue'; manual_hold/cancelled/terminated BỎ QUA.
  try {
    const overdueRows = await all<{
      invoice_id: string; invoice_status: string; due_at: string; subscription_id: string | null;
      tenant_id: string; tenant_status: TenantStatus; suspend_reason: string | null;
    }>(
      db,
      `SELECT i.id AS invoice_id, i.status AS invoice_status, i.due_at, i.subscription_id,
              t.id AS tenant_id, t.status AS tenant_status, t.suspend_reason
         FROM invoices i JOIN tenants t ON t.id = i.tenant_id
        WHERE i.status IN ('issued','overdue') AND i.due_at IS NOT NULL`,
    );

    // Gom theo tenant: lấy số ngày quá hạn LỚN NHẤT + các subscription liên quan.
    const byTenant = new Map<string, {
      status: TenantStatus; suspendReason: string | null; maxDays: number; subIds: Set<string>;
    }>();
    for (const r of overdueRows) {
      const days = diffDays(vnDate(r.due_at), today);
      if (days < 1) continue;
      // Đánh dấu invoice quá hạn (bất kể tenant thuộc diện nào — sổ sách phải đúng).
      if (r.invoice_status === "issued") {
        const u = await run(db, "UPDATE invoices SET status='overdue', updated_at=? WHERE id=? AND status='issued'", nowIso(), r.invoice_id);
        counts.invoices_marked_overdue += u.meta?.changes ?? 0;
      }
      if (["manual_hold", "cancelled", "terminated"].includes(r.tenant_status)) continue;
      if (r.suspend_reason !== null && r.suspend_reason !== "overdue") continue; // khóa vận hành: không đụng
      const cur = byTenant.get(r.tenant_id) ?? { status: r.tenant_status, suspendReason: r.suspend_reason, maxDays: 0, subIds: new Set<string>() };
      cur.maxDays = Math.max(cur.maxDays, days);
      if (r.subscription_id) cur.subIds.add(r.subscription_id);
      byTenant.set(r.tenant_id, cur);
    }

    for (const [tenantId, info] of byTenant) {
      try {
        let status = info.status;
        if (info.maxDays >= 1 && status === "active") {
          await transitionTenant(env, tenantId, "past_due", {
            actor: "cron", reason: `Hóa đơn quá hạn ${info.maxDays} ngày — tự động chuyển trạng thái nợ.`,
          });
          status = "past_due";
          counts.tenants_past_due++;
        }
        if (info.maxDays >= 7 && ["trial", "past_due", "grace"].includes(status)) {
          await transitionTenant(env, tenantId, "limited", {
            actor: "cron", reason: `Quá hạn ${info.maxDays} ngày — chuyển chỉ-đọc (D+7).`,
          });
          status = "limited";
          counts.tenants_limited++;
          for (const subId of info.subIds) {
            try {
              await issueLicense(env, { tenantId, subscriptionId: subId, readOnly: true, actor: "cron" });
            } catch (e) {
              counts.errors++;
              console.error("cron license readOnly failed:", String(e).slice(0, 200));
            }
          }
        }
        if (info.maxDays >= 10 && ["past_due", "grace", "limited"].includes(status)) {
          await transitionTenant(env, tenantId, "suspended", {
            actor: "cron", suspend_reason: "overdue",
            reason: `Quá hạn ${info.maxDays} ngày — tạm khóa dịch vụ (D+10). Thanh toán để tự mở lại.`,
          });
          counts.tenants_suspended++;
          for (const subId of info.subIds) {
            try {
              await issueLicense(env, { tenantId, subscriptionId: subId, suspended: true, actor: "cron" });
            } catch (e) {
              counts.errors++;
              console.error("cron license suspended failed:", String(e).slice(0, 200));
            }
          }
        }
      } catch (e) {
        counts.errors++;
        console.error("cron lifecycle failed:", String(e).slice(0, 200));
      }
    }
  } catch (e) {
    counts.errors++;
    console.error("cron step4 failed:", String(e).slice(0, 200));
  }

  // (5) Hủy cuối kỳ: cancel_at_period_end=1 hết kỳ → sub cancelled; tenant không còn thuê bao
  // sống nào → cancelled + countdown terminate D+30 (khách còn cửa reactivate).
  try {
    const now = nowIso();
    const toCancel = await all<{ id: string; tenant_id: string; current_period_end: string }>(
      db,
      `SELECT id, tenant_id, current_period_end FROM subscriptions
        WHERE cancel_at_period_end = 1 AND status IN ('active','past_due') AND current_period_end < ?`,
      now,
    );
    for (const s of toCancel) {
      try {
        await run(db, "UPDATE subscriptions SET status='cancelled', updated_at=? WHERE id=?", nowIso(), s.id);
        counts.subscriptions_cancelled++;
        const alive = await one<{ n: number }>(
          db,
          "SELECT COUNT(*) AS n FROM subscriptions WHERE tenant_id = ? AND id != ? AND status IN ('trialing','pending_payment','active','past_due')",
          s.tenant_id, s.id,
        );
        if ((alive?.n ?? 0) === 0) {
          await transitionTenant(env, s.tenant_id, "cancelled", {
            actor: "cron", reason: "Thuê bao hết kỳ sau khi đăng ký hủy — còn 30 ngày để kích hoạt lại.",
          });
          await run(db, "UPDATE tenants SET terminated_scheduled_at=?, updated_at=? WHERE id=? AND status='cancelled'",
            expiryIso(30 * DAY_MS), nowIso(), s.tenant_id);
          await sendNotification(db, {
            tenantId: s.tenant_id, channel: "email", eventKey: "subscription_cancelled",
            dedupKey: `${s.tenant_id}:${s.id}:${s.current_period_end}:cancelled`,
            payload: { message: "Dịch vụ đã hủy theo yêu cầu. Bạn còn 30 ngày để kích hoạt lại trước khi dữ liệu bị đưa vào diện xóa." },
          });
        }
      } catch (e) {
        counts.errors++;
        console.error("cron cancel failed:", String(e).slice(0, 200));
      }
    }
  } catch (e) {
    counts.errors++;
    console.error("cron step5 failed:", String(e).slice(0, 200));
  }

  // (6) Backup định kỳ: instance healthy chưa có backup succeeded trong 7 ngày và
  // chưa có job đang chờ/chạy → đặt backup_jobs(scheduled, pending) cho executor.
  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * DAY_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
    const due = await all<{ id: string; tenant_id: string }>(
      db,
      `SELECT ai.id, ai.tenant_id FROM app_instances ai
        WHERE ai.deploy_status = 'healthy'
          AND NOT EXISTS (SELECT 1 FROM backup_jobs b WHERE b.app_instance_id = ai.id AND b.status = 'succeeded' AND b.created_at >= ?)
          AND NOT EXISTS (SELECT 1 FROM backup_jobs b2 WHERE b2.app_instance_id = ai.id AND b2.status IN ('pending','running'))`,
      sevenDaysAgo,
    );
    for (const ins of due) {
      await run(
        db,
        "INSERT INTO backup_jobs (id, tenant_id, app_instance_id, kind, status, created_at) VALUES (?,?,?,'scheduled','pending',?)",
        genId("bak"), ins.tenant_id, ins.id, nowIso(),
      );
      counts.backups_queued++;
    }
  } catch (e) {
    counts.errors++;
    console.error("cron step6 failed:", String(e).slice(0, 200));
  }

  // (7) Health check: GET /api/platform/health (HMAC) từng instance wfp healthy có base_url.
  try {
    const instances = await all<{ id: string; base_url: string | null; tenant_code: string }>(
      db,
      `SELECT ai.id, ai.base_url, t.code AS tenant_code
         FROM app_instances ai JOIN tenants t ON t.id = ai.tenant_id
        WHERE ai.runtime_kind = 'wfp' AND ai.deploy_status = 'healthy' AND ai.base_url IS NOT NULL`,
    );
    for (const ins of instances) {
      const started = Date.now();
      let okFlag = 0, httpStatus: number | null = null, version: string | null = null, errMsg: string | null = null;
      try {
        const res = await callTenant(db, { id: ins.id, base_url: ins.base_url }, ins.tenant_code, "GET", "/api/platform/health");
        httpStatus = res.status;
        okFlag = res.status >= 200 && res.status < 300 ? 1 : 0;
        const j = res.json as { data?: { version?: string } } | null;
        version = j?.data?.version ?? null;
      } catch (e) {
        errMsg = String(e).slice(0, 200); // callTenant không kèm secret trong message
      }
      await run(
        db,
        "INSERT INTO health_checks (id, app_instance_id, checked_at, ok, http_status, latency_ms, version, error) VALUES (?,?,?,?,?,?,?,?)",
        genId("hc"), ins.id, nowIso(), okFlag, httpStatus, Date.now() - started, version, errMsg,
      );
      await run(db, "UPDATE app_instances SET health_status=?, healthy_at=COALESCE(?, healthy_at), updated_at=? WHERE id=?",
        okFlag ? "ok" : "error", okFlag ? nowIso() : null, nowIso(), ins.id);
      counts.health_checks++;
    }
  } catch (e) {
    counts.errors++;
    console.error("cron step7 failed:", String(e).slice(0, 200));
  }

  // (8) Dọn dẹp: session hết hạn + health_checks quá 30 ngày.
  try {
    const now = nowIso();
    const r1 = await run(db, "DELETE FROM platform_sessions WHERE expires_at < ?", now);
    const r2 = await run(db, "DELETE FROM portal_sessions WHERE expires_at < ?", now);
    counts.sessions_cleaned = (r1.meta?.changes ?? 0) + (r2.meta?.changes ?? 0);
    const cutoff = new Date(Date.now() - 30 * DAY_MS).toISOString().replace(/\.\d{3}Z$/, "Z");
    const r3 = await run(db, "DELETE FROM health_checks WHERE checked_at < ?", cutoff);
    counts.health_rows_pruned = r3.meta?.changes ?? 0;
  } catch (e) {
    counts.errors++;
    console.error("cron step8 failed:", String(e).slice(0, 200));
  }

  return counts;
}
