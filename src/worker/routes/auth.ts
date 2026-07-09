import { Hono } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../types";
import { ok } from "../lib/respond";
import { ApiError } from "../lib/errors";
import { parseBody } from "../lib/validate";
import { one, run } from "../lib/db";
import { nowIso } from "../lib/time";
import { verifyPassword, hashPassword } from "../lib/password";
import { createPlatformSession, revokePlatformSession, revokeAllPlatformSessions } from "../lib/session";
import { adminAuth, ADMIN_COOKIE } from "../middleware/auth";
import { writeAudit } from "../lib/audit";

/** /api/admin/auth — login/logout/me/change-password (platform_users). */
const auth = new Hono<AppEnv>();

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });

auth.post("/login", async (c) => {
  const body = await parseBody(c, loginSchema);
  const db = c.env.CONTROL_DB;
  const user = await one<{ id: string; email: string; name: string; role: string; password_hash: string; is_active: number }>(
    db, "SELECT id, email, name, role, password_hash, is_active FROM platform_users WHERE email = ?", body.email.toLowerCase(),
  );
  // Chống user-enumeration: verify mật khẩu TRƯỚC, trạng thái khóa chỉ lộ sau khi mật khẩu đúng.
  const valid = await verifyPassword(body.password, user?.password_hash, c.env.PASSWORD_SALT ?? "");
  if (!user || !valid) throw new ApiError("INVALID_CREDENTIALS", 401);
  if (!user.is_active) throw new ApiError("ACCOUNT_LOCKED", 403);

  const { token, expiresAt } = await createPlatformSession(db, user.id, {
    ip: c.req.header("cf-connecting-ip"), userAgent: c.req.header("user-agent"),
  });
  await run(db, "UPDATE platform_users SET last_login_at = ? WHERE id = ?", nowIso(), user.id);
  setCookie(c, ADMIN_COOKIE, token, {
    httpOnly: true, secure: true, sameSite: "Lax", path: "/", expires: new Date(expiresAt),
  });
  return ok(c as never, {
    token,
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
  });
});

auth.use("*", adminAuth);

auth.get("/me", (c) => ok(c as never, { user: c.get("user") }));

auth.post("/logout", async (c) => {
  await revokePlatformSession(c.env.CONTROL_DB, c.get("sessionToken"));
  deleteCookie(c, ADMIN_COOKIE, { path: "/" });
  return ok(c as never, { done: true });
});

const changePwSchema = z.object({ current_password: z.string().min(1), new_password: z.string().min(10) });

auth.post("/change-password", async (c) => {
  const body = await parseBody(c, changePwSchema);
  const db = c.env.CONTROL_DB;
  const me = c.get("user");
  const row = await one<{ password_hash: string }>(db, "SELECT password_hash FROM platform_users WHERE id = ?", me.id);
  if (!(await verifyPassword(body.current_password, row?.password_hash, c.env.PASSWORD_SALT ?? ""))) {
    throw new ApiError("INVALID_CREDENTIALS", 401);
  }
  await run(
    db,
    "UPDATE platform_users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?",
    await hashPassword(body.new_password, c.env.PASSWORD_SALT ?? ""), nowIso(), me.id,
  );
  await revokeAllPlatformSessions(db, me.id); // đổi mật khẩu → thu hồi mọi phiên khác
  await writeAudit(db, { actor: me.id, actor_role: me.role, action: "user.change_password", target: me.id });
  return ok(c as never, { done: true });
});

export default auth;
