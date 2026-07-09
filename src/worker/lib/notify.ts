import { genId } from "./id";
import { nowIso } from "./time";
import { run } from "./db";

/**
 * Notification qua notification_logs — dedup_key UNIQUE là hàng rào chống spam (RULE G):
 * INSERT TRƯỚC, gửi SAU — thà miss còn hơn gửi trùng. Chưa có hạ tầng email thật nên
 * email = status 'queued' (worker gửi thật ở phase sau, phát lại theo status), in_app = 'sent'.
 * Hàm KHÔNG BAO GIỜ ném lỗi ra ngoài — notify fail không được giết flow tiền/cron.
 */
export async function sendNotification(
  db: D1Database,
  args: {
    tenantId: string;
    channel: "email" | "in_app";
    eventKey: string;
    dedupKey: string;
    payload?: unknown;
  },
): Promise<{ sent: boolean; dup: boolean }> {
  const now = nowIso();
  try {
    await run(
      db,
      `INSERT INTO notification_logs (id, tenant_id, channel, event_key, dedup_key, payload_json, status, sent_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      genId("ntf"), args.tenantId, args.channel, args.eventKey, args.dedupKey,
      args.payload === undefined ? null : JSON.stringify(args.payload),
      args.channel === "in_app" ? "sent" : "queued",
      args.channel === "in_app" ? now : null,
      now,
    );
    return { sent: true, dup: false };
  } catch (e) {
    // Lỗi UNIQUE dedup_key = đã gửi mốc này trong chu kỳ này → bỏ qua êm.
    if (String(e).includes("UNIQUE")) return { sent: false, dup: true };
    console.error("sendNotification failed:", String(e).slice(0, 200));
    return { sent: false, dup: false };
  }
}

/**
 * Tạo support ticket hệ thống (hàng đợi đối soát: tiền không khớp / lệch amount /
 * tenant manual_hold nhận tiền — RULE F). Dùng chung cho webhook + route billing.
 */
export async function createSystemTicket(
  db: D1Database,
  args: {
    tenantId: string;
    subject: string;
    priority?: "low" | "normal" | "high" | "urgent";
    appInstanceId?: string | null;
    createdBy?: string;
    createdByType?: "customer" | "staff" | "system";
  },
): Promise<string> {
  const id = genId("tck");
  const now = nowIso();
  await run(
    db,
    `INSERT INTO support_tickets (id, tenant_id, app_instance_id, subject, status, priority, created_by, created_by_type, created_at, updated_at)
     VALUES (?,?,?,?,'open',?,?,?,?,?)`,
    id, args.tenantId, args.appInstanceId ?? null, args.subject,
    args.priority ?? "normal", args.createdBy ?? "system", args.createdByType ?? "system", now, now,
  );
  return id;
}
