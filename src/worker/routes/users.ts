import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody } from "../lib/validate";
import { one, all, run } from "../lib/db";
import { genId } from "../lib/id";
import { nowIso } from "../lib/time";
import { hashPassword } from "../lib/password";
import { adminAuth, requireRole } from "../middleware/auth";
import { revokeAllPlatformSessions } from "../lib/session";
import { writeAudit } from "../lib/audit";

/**
 * /api/admin/users — quản lý tài khoản control plane (5 role).
 * "Đổi RBAC / super_admin" = super_admin-only (ma trận §8 dòng cuối).
 * Guard: không bao giờ để hệ thống mất super_admin active cuối cùng.
 */
const users = new Hono<AppEnv>();
users.use("*", adminAuth);

const ROLES = ["super_admin", "operator", "billing_admin", "support", "viewer"] as const;

users.get("/", requireRole("viewer", "support", "billing_admin", "operator"), async (c) => {
  const rows = await all(
    c.env.CONTROL_DB,
    "SELECT id, email, name, role, is_active, must_change_password, last_login_at, created_at FROM platform_users ORDER BY created_at",
  );
  return ok(c as never, { items: rows });
});

const createSchema = z.object({
  email: z.string().email(),
  name: z.string().trim().min(1).max(255),
  role: z.enum(ROLES),
  password: z.string().min(10),
});

users.post("/", requireRole("super_admin"), async (c) => {
  const body = await parseBody(c, createSchema);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const dup = await one(db, "SELECT id FROM platform_users WHERE email = ?", body.email.toLowerCase());
  if (dup) throw new ApiError("UNIQUE_CONFLICT", 409, "Email đã có tài khoản.");
  const now = nowIso();
  const id = genId("usr");
  await run(
    db,
    `INSERT INTO platform_users (id, email, name, password_hash, role, is_active, must_change_password, created_at, updated_at)
     VALUES (?,?,?,?,?,1,1,?,?)`,
    id, body.email.toLowerCase(), body.name,
    await hashPassword(body.password, c.env.PASSWORD_SALT ?? ""), body.role, now, now,
  );
  await writeAudit(db, { actor: me.id, actor_role: me.role, action: "user.create", target: id, meta: { role: body.role } });
  return ok(c as never, { id }, 201);
});

const patchSchema = z.object({
  role: z.enum(ROLES).optional(),
  is_active: z.union([z.literal(0), z.literal(1)]).optional(),
  name: z.string().trim().min(1).max(255).optional(),
});

/** Đếm super_admin đang active KHÁC user này — guard "super_admin cuối cùng". */
async function otherActiveSuperAdmins(db: D1Database, exceptId: string): Promise<number> {
  const row = await one<{ n: number }>(
    db, "SELECT COUNT(*) AS n FROM platform_users WHERE role='super_admin' AND is_active=1 AND id != ?", exceptId,
  );
  return row?.n ?? 0;
}

users.patch("/:id", requireRole("super_admin"), async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c, patchSchema);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const target = await one<{ id: string; role: string; is_active: number }>(
    db, "SELECT id, role, is_active FROM platform_users WHERE id = ?", id,
  );
  if (!target) throw new ApiError("NOT_FOUND", 404);

  // Guard: không hạ role / khóa super_admin active cuối cùng (kể cả tự khóa mình).
  const losesSuperAdmin =
    target.role === "super_admin" && target.is_active === 1 &&
    ((body.role && body.role !== "super_admin") || body.is_active === 0);
  if (losesSuperAdmin && (await otherActiveSuperAdmins(db, id)) === 0) {
    throw new ApiError("CONFLICT", 409, "Không thể khóa/hạ quyền super admin cuối cùng.");
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  if (body.role) { sets.push("role = ?"); params.push(body.role); }
  if (body.is_active !== undefined) { sets.push("is_active = ?"); params.push(body.is_active); }
  if (body.name) { sets.push("name = ?"); params.push(body.name); }
  if (!sets.length) throw new ApiError("BAD_REQUEST", 400);
  sets.push("updated_at = ?");
  params.push(nowIso(), id);
  await run(db, `UPDATE platform_users SET ${sets.join(", ")} WHERE id = ?`, ...params);
  if (body.is_active === 0 || body.role) await revokeAllPlatformSessions(db, id); // đổi quyền/khóa → out mọi phiên
  await writeAudit(db, { actor: me.id, actor_role: me.role, action: "user.update", target: id, meta: body });
  return ok(c as never, { done: true });
});

users.post("/:id/reset-password", requireRole("super_admin"), async (c) => {
  const id = c.req.param("id");
  const body = await parseBody(c, z.object({ new_password: z.string().min(10) }));
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const target = await one(db, "SELECT id FROM platform_users WHERE id = ?", id);
  if (!target) throw new ApiError("NOT_FOUND", 404);
  await run(
    db,
    "UPDATE platform_users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?",
    await hashPassword(body.new_password, c.env.PASSWORD_SALT ?? ""), nowIso(), id,
  );
  await revokeAllPlatformSessions(db, id);
  // Audit KHÔNG chứa mật khẩu (bất biến #5).
  await writeAudit(db, { actor: me.id, actor_role: me.role, action: "user.reset_password", target: id });
  return ok(c as never, { done: true });
});

export default users;
