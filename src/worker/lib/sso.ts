import { ApiError } from "./errors";

/**
 * SSO ticket cho Hub cổng ứng dụng (TECHNICAL_DESIGN_HUB_SSO.md §2):
 * control plane KÝ bằng keypair Ed25519 RIÊNG (Worker Secret SSO_PRIVATE_KEY —
 * TÁCH khỏi LICENSE_PRIVATE_KEY: lộ/xoay key SSO không ảnh hưởng license và ngược lại).
 * App chỉ nhúng PUBLIC key (kit option ssoPublicKeysB64) để verify.
 *
 * Ticket = base64url(payloadJson) + "." + base64url(signature) — cùng khuôn license token.
 * Stateless phía control plane (không lưu); chống replay = jti consume nguyên tử PHÍA APP.
 */
export type SsoTicketPayload = {
  v: 1;
  /** Single-use id — app INSERT nguyên tử vào sso_consumed_jti. */
  jti: string;
  iss: "kairo-platform";
  /** App instance đích: `${appKey}:${tenantCode}` — app PHẢI so khớp chính mình. */
  aud: string;
  tenantCode: string;
  appKey: string;
  email: string;
  name: string;
  /** Từ hub_app_grants (owner luôn 'admin') — app map sang role nội bộ khi auto-provision. */
  accessLevel: "admin" | "member";
  iat: number; // unix seconds
  exp: number; // unix seconds — iat + SSO_TICKET_TTL_S
};

/** TTL ticket — NGẮN theo thiết kế (chỉ đủ cho 1 cú redirect). */
export const SSO_TICKET_TTL_S = 120;

function b64urlFromBytes(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesFromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Ký ticket SSO. Ném SSO_KEY_MISSING nếu chưa cấu hình secret (fail-closed). */
export async function signSsoTicket(
  privateKeyB64: string | undefined,
  args: Omit<SsoTicketPayload, "v" | "iss" | "jti" | "iat" | "exp">,
): Promise<string> {
  if (!privateKeyB64) throw new ApiError("SSO_KEY_MISSING", 500, "Chưa cấu hình khóa SSO.");
  const now = Math.floor(Date.now() / 1000);
  const payload: SsoTicketPayload = {
    v: 1,
    jti: crypto.randomUUID(),
    iss: "kairo-platform",
    ...args,
    iat: now,
    exp: now + SSO_TICKET_TTL_S,
  };
  const key = await crypto.subtle.importKey(
    "pkcs8", bytesFromB64(privateKeyB64) as BufferSource, { name: "Ed25519" }, false, ["sign"],
  );
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, payloadBytes as BufferSource));
  return `${b64urlFromBytes(payloadBytes)}.${b64urlFromBytes(sig)}`;
}
