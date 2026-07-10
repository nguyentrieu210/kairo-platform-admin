import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { AppEnv, PlatformRole } from "../types";
import { ApiError } from "../lib/errors";
import { getPlatformUser, getPortalUser } from "../lib/session";

/** Cookie phiên PlatformAdmin & Portal (HttpOnly) — 2 cookie KHÁC nhau, không dùng chéo. */
export const ADMIN_COOKIE = "pa_sid";
export const PORTAL_COOKIE = "pa_portal_sid";

function readToken(c: Parameters<MiddlewareHandler<AppEnv>>[0], cookieName: string): string | null {
  const auth = c.req.header("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  return getCookie(c, cookieName) ?? null;
}

/** Xác thực PlatformAdmin: token → platform_users. */
export const adminAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = readToken(c, ADMIN_COOKIE);
  if (!token) throw new ApiError("UNAUTHENTICATED", 401);
  const user = await getPlatformUser(c.env.CONTROL_DB, token);
  if (!user) throw new ApiError("UNAUTHENTICATED", 401);
  c.set("user", user);
  c.set("sessionToken", token);
  await next();
};

/**
 * RBAC 5 role — ma trận §8 SAAS_PLATFORM_OPERATIONS.md, enforce ở SERVER từng route.
 * Dùng: route.use(requireRole("super_admin", "billing_admin")).
 * super_admin LUÔN qua (toàn quyền).
 */
export function requireRole(...roles: PlatformRole[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (!user) throw new ApiError("UNAUTHENTICATED", 401);
    if (user.role !== "super_admin" && !roles.includes(user.role)) {
      throw new ApiError("FORBIDDEN", 403);
    }
    await next();
  };
}

/**
 * Bắt buộc nhập reason cho action nguy hiểm (RULE O). Đọc body JSON 1 lần, gắn vào context qua
 * c.req.raw không được — nên route tự parse; middleware này chỉ chặn sớm khi thiếu.
 */
export function requireReason(body: { reason?: string | null | undefined }): string {
  const reason = (body.reason ?? "").trim();
  if (!reason) throw new ApiError("MISSING_REASON", 400);
  return reason;
}

/** Xác thực Customer Portal: token → portal_users; scope CỨNG tenant_id trong mọi query sau đó. */
export const portalAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = readToken(c, PORTAL_COOKIE);
  if (!token) throw new ApiError("UNAUTHENTICATED", 401);
  const user = await getPortalUser(c.env.CONTROL_DB, token);
  if (!user) throw new ApiError("UNAUTHENTICATED", 401);
  c.set("portalUser", user);
  c.set("sessionToken", token);
  await next();
};

/**
 * Chặn route hub chỉ dành cho OWNER (quản nhân viên/cấp app — BRD_HUB_SSO §6).
 * Member gọi → 403 (enforce SERVER, không chỉ ẩn UI). Dùng SAU portalAuth.
 */
export const requireOwner: MiddlewareHandler<AppEnv> = async (c, next) => {
  const pu = c.get("portalUser");
  if (!pu) throw new ApiError("UNAUTHENTICATED", 401);
  if (!pu.is_owner) throw new ApiError("FORBIDDEN", 403, "Chỉ chủ tài khoản mới thực hiện được thao tác này.");
  await next();
};

/** Auth executor provisioning (scripts/provision.mjs) — so token constant-time. */
export const provisionerAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const want = c.env.PROVISIONER_TOKEN;
  const got = c.req.header("x-provisioner-token") ?? "";
  if (!want) throw new ApiError("FORBIDDEN", 403, "Chưa cấu hình PROVISIONER_TOKEN.");
  const enc = new TextEncoder();
  const a = await crypto.subtle.digest("SHA-256", enc.encode(got));
  const b = await crypto.subtle.digest("SHA-256", enc.encode(want));
  const av = new Uint8Array(a), bv = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < av.length; i++) diff |= av[i] ^ bv[i];
  if (diff !== 0) throw new ApiError("FORBIDDEN", 403);
  await next();
};
