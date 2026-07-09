import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { parseQuery } from "../lib/validate";
import { one, all } from "../lib/db";
import { todayVN } from "../lib/time";
import { writeAudit } from "../lib/audit";
import { adminAuth, requireRole } from "../middleware/auth";
import { runDailyCron, collectDunning } from "../lib/cron";

/**
 * /api/admin/dunning — màn Nhắc nợ (BRD §7.8): log đã gửi + lịch mốc sắp gửi + chạy tay.
 * Đọc: mọi role. POST /run: operator (chạy lại cron thủ công khi cần bù lỡ/kiểm thử).
 */
const dunning = new Hono<AppEnv>();

dunning.use("*", adminAuth);

// ---------------------------------------------------------------------------
// GET /log — notification_logs phân trang (filter tenant/kênh/trạng thái).
// ---------------------------------------------------------------------------
const logQuerySchema = z.object({
  tenant_id: z.string().trim().optional(),
  channel: z.enum(["email", "in_app"]).optional(),
  status: z.enum(["queued", "sent", "failed"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

dunning.get("/log", async (c) => {
  const db = c.env.CONTROL_DB;
  const query = parseQuery(c, logQuerySchema);

  const where: string[] = ["1=1"];
  const params: unknown[] = [];
  if (query.tenant_id) {
    where.push("n.tenant_id = ?");
    params.push(query.tenant_id);
  }
  if (query.channel) {
    where.push("n.channel = ?");
    params.push(query.channel);
  }
  if (query.status) {
    where.push("n.status = ?");
    params.push(query.status);
  }
  const whereSql = where.join(" AND ");
  const total = (await one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM notification_logs n WHERE ${whereSql}`, ...params))?.n ?? 0;
  const items = await all(
    db,
    `SELECT n.id, n.tenant_id, n.channel, n.event_key, n.dedup_key, n.payload_json, n.status, n.sent_at, n.created_at,
            t.code AS tenant_code, t.name AS tenant_name
       FROM notification_logs n LEFT JOIN tenants t ON t.id = n.tenant_id
      WHERE ${whereSql}
      ORDER BY n.created_at DESC
      LIMIT ? OFFSET ?`,
    ...params, query.limit, (query.page - 1) * query.limit,
  );
  return ok(c as never, { items, total, page: query.page, limit: query.limit });
});

// ---------------------------------------------------------------------------
// GET /preview — mốc CHƯA gửi của mọi invoice đang chờ thu: mốc đã tới (due_now=true —
// sẽ gửi ở lượt cron kế) + mốc tương lai, sort theo ngày. Không ghi gì, chỉ tính.
// ---------------------------------------------------------------------------
dunning.get("/preview", async (c) => {
  const today = todayVN();
  const items = (await collectDunning(c.env.CONTROL_DB))
    .filter((it) => !it.already_sent)
    .sort((a, b) => a.milestone_date.localeCompare(b.milestone_date))
    .map((it) => ({
      tenant_id: it.tenant_id,
      tenant_name: it.tenant_name,
      subscription_id: it.subscription_id,
      invoice_id: it.invoice_id,
      invoice_number: it.invoice_number,
      amount: it.amount,
      due_at: it.due_at,
      billing_period: it.billing_period,
      milestone: it.milestone,
      milestone_date: it.milestone_date,
      due_now: it.milestone_date <= today, // true = lượt cron tới sẽ gửi ngay
      message: it.message,
    }));
  return ok(c as never, { items, today });
});

// ---------------------------------------------------------------------------
// POST /run — chạy tay 1 lượt cron đầy đủ (bù lỡ/kiểm thử). Idempotent nhờ dedup/guard.
// ---------------------------------------------------------------------------
dunning.post("/run", requireRole("operator"), async (c) => {
  const user = c.get("user");
  const summary = await runDailyCron(c.env);
  await writeAudit(c.env.CONTROL_DB, {
    actor: user.id, actor_role: user.role, action: "dunning.manual_run",
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: summary,
  });
  return ok(c as never, { summary });
});

export default dunning;
