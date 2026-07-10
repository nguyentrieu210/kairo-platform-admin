import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso } from "../lib/time";
import { parseBody, parseQuery } from "../lib/validate";
import { adminAuth, requireRole } from "../middleware/auth";
import { writeAudit } from "../lib/audit";

/**
 * /api/public — endpoint CÔNG KHAI duy nhất của control plane: nhận đăng ký từ landing.
 * Phòng thủ: honeypot field `website` (bot điền → nhận giả vờ OK, đánh dấu spam),
 * rate-limit 5 đăng ký/giờ/IP (đếm trên D1 — đủ cho form bán hàng), zod validate chặt.
 * KHÔNG auto-provision từ input công khai — lead chờ admin liên hệ (bán hàng có trợ giúp).
 */
export const publicRoutes = new Hono<AppEnv>();

const signupSchema = z.object({
  name: z.string().trim().min(2, "Vui lòng nhập họ tên").max(120),
  phone: z.string().trim().regex(/^(0|\+84)\d{8,10}$/, "Số điện thoại không hợp lệ"),
  email: z.string().trim().email("Email không hợp lệ").max(200).optional().or(z.literal("")),
  company: z.string().trim().max(200).optional(),
  interest_app: z.string().trim().max(60).optional(),
  note: z.string().trim().max(1000).optional(),
  /** Honeypot — người thật không thấy field này; bot điền là spam. */
  website: z.string().max(200).optional(),
});

publicRoutes.post("/signup", async (c) => {
  const body = await parseBody(c, signupSchema);
  const db = c.env.CONTROL_DB;
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const now = nowIso();

  // Honeypot: trả về như thành công (không cho bot biết bị bắt) nhưng đánh dấu spam.
  const isSpam = !!body.website;

  if (!isSpam) {
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    const recent = await one<{ n: number }>(
      db, "SELECT COUNT(*) AS n FROM signups WHERE ip = ? AND created_at >= ?", ip, hourAgo,
    );
    if ((recent?.n ?? 0) >= 5) {
      throw new ApiError("RATE_LIMITED", 429, "Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.");
    }
  }

  const id = genId("sgn");
  await run(
    db,
    `INSERT INTO signups (id, name, phone, email, company, interest_app, note, source, status, ip, user_agent, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, body.name, body.phone, body.email || null, body.company ?? null,
    body.interest_app ?? null, body.note ?? null, "landing",
    isSpam ? "spam" : "new", ip, c.req.header("user-agent") ?? null, now, now,
  );
  // Đăng ký mới là sự kiện bán hàng — ghi audit để dashboard/nhật ký nhìn thấy ngay.
  if (!isSpam) {
    await writeAudit(db, {
      actor: "public", actor_role: "public", action: "signup.create",
      tenant_id: null, target: id, reason: null,
      ip, user_agent: c.req.header("user-agent"),
      meta: { name: body.name, interest_app: body.interest_app ?? null },
    });
  }
  return ok(c as never, { received: true }, 201);
});

/**
 * GET /api/public/apps — danh mục phân hệ BÁN CÔNG KHAI cho landing (goal: vô hạn ngành).
 * Chỉ lộ key/name/is_active của app is_public=1 — KHÔNG lộ repo/worker/app nội bộ.
 * is_active=0 + is_public=1 = "sắp ra mắt".
 */
publicRoutes.get("/apps", async (c) => {
  const items = await all<{ key: string; name: string; is_active: number }>(
    c.env.CONTROL_DB,
    "SELECT key, name, is_active FROM app_catalog WHERE is_public = 1 ORDER BY is_active DESC, name",
  );
  return ok(c as never, { items });
});

/** /api/admin/signups — admin xem + xử lý lead (mọi role xem; đổi trạng thái: operator/billing_admin+). */
export const adminSignupRoutes = new Hono<AppEnv>();
adminSignupRoutes.use("*", adminAuth);

const listSchema = z.object({
  status: z.enum(["new", "contacted", "converted", "spam"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

adminSignupRoutes.get("/", async (c) => {
  const q = parseQuery(c, listSchema);
  const where = q.status ? "WHERE status = ?" : "";
  const params = q.status ? [q.status] : [];
  const items = await all(
    c.env.CONTROL_DB,
    `SELECT id, name, phone, email, company, interest_app, note, status, source, created_at
       FROM signups ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    ...params, q.limit, q.offset,
  );
  const total = await one<{ n: number }>(c.env.CONTROL_DB, `SELECT COUNT(*) AS n FROM signups ${where}`, ...params);
  return ok(c as never, { items, total: total?.n ?? 0, limit: q.limit, offset: q.offset });
});

const patchSchema = z.object({ status: z.enum(["new", "contacted", "converted", "spam"]) });

adminSignupRoutes.patch("/:id", requireRole("super_admin", "operator", "billing_admin"), async (c) => {
  const body = await parseBody(c, patchSchema);
  const me = c.get("user");
  const id = c.req.param("id");
  const row = await one<{ id: string; status: string }>(c.env.CONTROL_DB, "SELECT id, status FROM signups WHERE id = ?", id);
  if (!row) throw new ApiError("NOT_FOUND", 404);
  await run(c.env.CONTROL_DB, "UPDATE signups SET status = ?, updated_at = ? WHERE id = ?", body.status, nowIso(), id);
  await writeAudit(c.env.CONTROL_DB, {
    actor: me.id, actor_role: me.role, action: "signup.status",
    tenant_id: null, target: id, reason: null,
    ip: c.req.header("cf-connecting-ip"), user_agent: c.req.header("user-agent"),
    meta: { from: row.status, to: body.status },
  });
  return ok(c as never, { updated: true });
});
