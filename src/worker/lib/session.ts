import { genId } from "./id";
import { nowIso, expiryIso } from "./time";
import { one, run } from "./db";
import type { AuthUser, PortalUser } from "../types";

/**
 * Phiên đăng nhập 2 phía trên CONTROL_DB:
 *  - platform_sessions / platform_users  (PlatformAdmin — 5 role)
 *  - portal_sessions / portal_users      (Customer Portal — scope cứng tenant_id)
 * KHÔNG lưu token thô — chỉ token_hash = SHA-256(token). Client giữ token (cookie HttpOnly/Bearer).
 */
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 giờ

function toHex(buf: Uint8Array): string {
  let s = "";
  for (const b of buf) s += b.toString(16).padStart(2, "0");
  return s;
}

/** Token thô ngẫu nhiên (32 byte → base64url). */
function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return toHex(new Uint8Array(digest));
}

// ---------------------------------------------------------------------------
// Platform (admin)
// ---------------------------------------------------------------------------
export async function createPlatformSession(
  db: D1Database,
  userId: string,
  meta?: { ip?: string | null; userAgent?: string | null },
): Promise<{ token: string; expiresAt: string }> {
  const token = newToken();
  const expiresAt = expiryIso(SESSION_TTL_MS);
  await run(
    db,
    "INSERT INTO platform_sessions (id, user_id, token_hash, expires_at, ip, user_agent, created_at) VALUES (?,?,?,?,?,?,?)",
    genId("ses"), userId, await hashToken(token), expiresAt, meta?.ip ?? null, meta?.userAgent ?? null, nowIso(),
  );
  return { token, expiresAt };
}

export async function getPlatformUser(db: D1Database, token: string): Promise<AuthUser | null> {
  const row = await one<AuthUser & { is_active: number }>(
    db,
    `SELECT u.id, u.email, u.name, u.role, u.is_active
       FROM platform_sessions s JOIN platform_users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`,
    await hashToken(token), nowIso(),
  );
  if (!row || !row.is_active) return null;
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}

export async function revokePlatformSession(db: D1Database, token: string): Promise<void> {
  await run(db, "DELETE FROM platform_sessions WHERE token_hash = ?", await hashToken(token));
}

export async function revokeAllPlatformSessions(db: D1Database, userId: string): Promise<void> {
  await run(db, "DELETE FROM platform_sessions WHERE user_id = ?", userId);
}

// ---------------------------------------------------------------------------
// Portal (khách)
// ---------------------------------------------------------------------------
export async function createPortalSession(
  db: D1Database,
  portalUserId: string,
  meta?: { ip?: string | null; userAgent?: string | null },
): Promise<{ token: string; expiresAt: string }> {
  const token = newToken();
  const expiresAt = expiryIso(SESSION_TTL_MS);
  await run(
    db,
    "INSERT INTO portal_sessions (id, portal_user_id, token_hash, expires_at, ip, user_agent, created_at) VALUES (?,?,?,?,?,?,?)",
    genId("pse"), portalUserId, await hashToken(token), expiresAt, meta?.ip ?? null, meta?.userAgent ?? null, nowIso(),
  );
  return { token, expiresAt };
}

export async function getPortalUser(db: D1Database, token: string): Promise<PortalUser | null> {
  const row = await one<PortalUser & { is_active: number }>(
    db,
    `SELECT u.id, u.tenant_id, u.email, u.name, u.is_owner, u.is_active
       FROM portal_sessions s JOIN portal_users u ON u.id = s.portal_user_id
      WHERE s.token_hash = ? AND s.expires_at > ?`,
    await hashToken(token), nowIso(),
  );
  if (!row || !row.is_active) return null;
  return { id: row.id, tenant_id: row.tenant_id, email: row.email, name: row.name, is_owner: row.is_owner };
}

export async function revokePortalSession(db: D1Database, token: string): Promise<void> {
  await run(db, "DELETE FROM portal_sessions WHERE token_hash = ?", await hashToken(token));
}
