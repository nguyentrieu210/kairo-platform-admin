import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { parseQuery } from "../lib/validate";
import { one, all } from "../lib/db";
import { adminAuth } from "../middleware/auth";

/**
 * /api/admin/audit — platform_audit_logs APPEND-ONLY (§A2):
 * CHỈ có GET read-only cho mọi role đã đăng nhập. TUYỆT ĐỐI không có API sửa/xóa —
 * kể cả super_admin (bất biến: audit không sửa được qua API).
 */
const audit = new Hono<AppEnv>();
audit.use("*", adminAuth);

const listSchema = z.object({
  action: z.string().optional(),   // match tiền tố: 'tenant.' khớp mọi action tenant.*
  tenant_id: z.string().optional(),
  actor: z.string().optional(),
  from: z.string().optional(),     // ISO hoặc 'YYYY-MM-DD'
  to: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

audit.get("/", async (c) => {
  const q = parseQuery(c, listSchema);
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.action) { where.push("action LIKE ?"); params.push(`${q.action}%`); }
  if (q.tenant_id) { where.push("tenant_id = ?"); params.push(q.tenant_id); }
  if (q.actor) { where.push("actor = ?"); params.push(q.actor); }
  if (q.from) { where.push("created_at >= ?"); params.push(q.from); }
  if (q.to) {
    // 'YYYY-MM-DD' → hết ngày đó (so sánh chuỗi ISO); ISO đầy đủ giữ nguyên.
    const to = q.to.length === 10 ? `${q.to}T23:59:59Z` : q.to;
    where.push("created_at <= ?");
    params.push(to);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT id, actor, actor_role, action, tenant_id, target, reason, ip, user_agent, meta_json, created_at
       FROM platform_audit_logs ${whereSql}
      ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    ...params, q.limit, q.offset,
  );
  const total = await one<{ n: number }>(
    c.env.CONTROL_DB, `SELECT COUNT(*) AS n FROM platform_audit_logs ${whereSql}`, ...params,
  );
  return ok(c as never, { items, total: total?.n ?? 0, limit: q.limit, offset: q.offset });
});

export default audit;
