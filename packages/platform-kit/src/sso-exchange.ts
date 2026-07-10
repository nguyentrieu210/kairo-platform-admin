/**
 * sso-exchange.ts — SSO Hub cổng ứng dụng (TECHNICAL_DESIGN_HUB_SSO.md §4).
 *
 * Control plane ký SSO ticket Ed25519 (keypair RIÊNG khỏi license); BROWSER mang ticket
 * tới app qua URL fragment → FE POST /api/auth/sso-exchange {ticket} → handler này:
 * verify + consume jti 1 lần + resolve/auto-provision user + tạo session local.
 *
 * KHÁC /api/platform/*: endpoint này KHÔNG có HMAC (browser không giữ được secret) —
 * an toàn dựa trên chữ ký Ed25519 + aud bind license + jti single-use + TTL 120s.
 * Mount dưới /api/auth (nằm trong ownerBypassPaths — license gate KHÔNG chặn, nhưng
 * license vẫn enforce như cũ ở MỌI request sau khi có session; SSO không bypass license).
 *
 * BẤT BIẾN: không log ticket/chữ ký; mọi nhánh fail verify trả 401 cùng MESSAGE CHUNG
 * (không lộ lý do); chỉ user bị khóa mới 403 (BRD F4.g — sau khi ticket đã hợp lệ).
 */
import type { LicensePayload } from "./verify-license";

/** Payload ticket — GIỐNG HỆT SsoTicketPayload trong PlatformAdmin/src/worker/lib/sso.ts. */
export type SsoTicketPayload = {
  v: 1;
  jti: string;
  iss: "kairo-platform";
  aud: string; // `${appKey}:${tenantCode}`
  tenantCode: string;
  appKey: string;
  email: string;
  name: string;
  accessLevel: "admin" | "member";
  iat: number;
  exp: number;
};

/** TTL tối đa chấp nhận (platform ký 120s; +chặn payload exp-iat bất thường). */
const MAX_TTL_S = 180;
/** Lệch đồng hồ cho phép với iat (giây). */
const CLOCK_SKEW_S = 30;

export type SsoUser = { id: string; email: string; name: string; status: string };

export type SsoExchangeOptions = {
  /** D1 của kit (sso_consumed_jti + platform_license — migrations/kit.sql). */
  getDb: (env: any) => D1Database;
  /** Public key SSO Ed25519 (SPKI base64) — [current] hoặc [current, previous] khi xoay khóa. */
  ssoPublicKeysB64: string[];
  /**
   * App tìm user theo email; CHƯA CÓ → auto-provision (Cổng 1 đã chốt): tạo user
   * password random (không login thẳng được), role map accessLevel admin→role quản trị,
   * member→role THẤP NHẤT của app. Trả null khi không tạo được.
   */
  resolveOrCreateUser: (
    c: any,
    info: { email: string; name: string; accessLevel: "admin" | "member" },
  ) => Promise<(SsoUser & { provisioned?: boolean }) | null>;
  /** Tạo session local của app (vd KeToan createSession(PLATFORM_DB, userId)). */
  createSession: (c: any, userId: string) => Promise<{ token: string; expiresAt: string }>;
  /** Hook set cookie session (app tự chọn tên cookie/opts) + audit tùy nghiệp vụ. */
  onSession?: (c: any, session: { token: string; expiresAt: string }, user: SsoUser) => void | Promise<void>;
  audit?: (c: any, event: "sso_login" | "sso_provision", user: SsoUser) => Promise<void>;
};

const enc = new TextEncoder();

function bytesFromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesFromB64url(b64url: string): Uint8Array {
  let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4 !== 0) b64 += "=";
  return bytesFromB64(b64);
}

async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(data));
  let s = "";
  for (const b of new Uint8Array(digest)) s += b.toString(16).padStart(2, "0");
  return s;
}

/** Response fail CHUNG — mọi nhánh verify hỏng đều giống hệt nhau (không lộ lý do). */
function invalid(c: any): Response {
  return c.json(
    { ok: false, error: { code: "SSO_TICKET_INVALID", message: "Phiên đăng nhập không hợp lệ hoặc đã hết hạn." } },
    401,
  );
}

/**
 * Verify chữ ký Ed25519 trên chuỗi payload — thử lần lượt các public key (xoay khóa).
 * Export riêng để test đơn vị.
 */
export async function verifySsoSignature(
  publicKeysB64: string[],
  payloadBytes: Uint8Array,
  sigBytes: Uint8Array,
): Promise<boolean> {
  for (const pub of publicKeysB64) {
    if (!pub) continue;
    try {
      const key = await crypto.subtle.importKey(
        "spki", bytesFromB64(pub) as BufferSource, { name: "Ed25519" }, false, ["verify"],
      );
      if (await crypto.subtle.verify({ name: "Ed25519" }, key, sigBytes as BufferSource, payloadBytes as BufferSource)) {
        return true;
      }
    } catch {
      // key hỏng/format sai → thử key kế tiếp
    }
  }
  return false;
}

/** Handler POST /api/auth/sso-exchange — mount vào router auth của app. */
export function createSsoExchangeHandler(opts: SsoExchangeOptions): (c: any) => Promise<Response> {
  return async (c: any): Promise<Response> => {
    // ---- a. Parse body + ticket "payload.sig" ----
    let ticket = "";
    try {
      const body = (await c.req.json()) as { ticket?: string };
      ticket = typeof body?.ticket === "string" ? body.ticket : "";
    } catch {
      return invalid(c);
    }
    const parts = ticket.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return invalid(c);

    let payloadBytes: Uint8Array;
    let sigBytes: Uint8Array;
    let p: SsoTicketPayload;
    try {
      payloadBytes = bytesFromB64url(parts[0]);
      sigBytes = bytesFromB64url(parts[1]);
      p = JSON.parse(new TextDecoder().decode(payloadBytes)) as SsoTicketPayload;
    } catch {
      return invalid(c);
    }
    if (
      p?.v !== 1 || p.iss !== "kairo-platform" ||
      typeof p.jti !== "string" || !p.jti ||
      typeof p.aud !== "string" || typeof p.email !== "string" || !p.email ||
      typeof p.iat !== "number" || typeof p.exp !== "number" ||
      (p.accessLevel !== "admin" && p.accessLevel !== "member")
    ) {
      return invalid(c);
    }

    // ---- b. aud PHẢI khớp chính instance này (appKey:tenantCode từ license ĐANG áp).
    // Chưa áp license → fail-closed (không đoán danh tính bản thân).
    const db = opts.getDb(c.env);
    const licRow = await db
      .prepare("SELECT payload_json FROM platform_license WHERE id = 1")
      .first<{ payload_json: string | null }>();
    let lic: LicensePayload | null = null;
    try {
      lic = licRow?.payload_json ? (JSON.parse(licRow.payload_json) as LicensePayload) : null;
    } catch {
      lic = null;
    }
    if (!lic?.appKey || !lic?.tenantCode) return invalid(c);
    if (p.aud !== `${lic.appKey}:${lic.tenantCode}`) return invalid(c);

    // ---- c. Cửa sổ thời gian: chưa hết hạn + TTL hợp lý + iat không ở tương lai xa ----
    const now = Math.floor(Date.now() / 1000);
    if (now > p.exp) return invalid(c);
    if (p.exp - p.iat > MAX_TTL_S) return invalid(c);
    if (p.iat > now + CLOCK_SKEW_S) return invalid(c);

    // ---- d. Consume jti NGUYÊN TỬ TRƯỚC verify chữ ký (pattern seen_nonces §6) ----
    const jtiHash = await sha256Hex(p.jti);
    const expIso = new Date(p.exp * 1000).toISOString();
    try {
      await db.prepare("DELETE FROM sso_consumed_jti WHERE expires_at < ?").bind(new Date().toISOString()).run();
      await db.prepare("INSERT INTO sso_consumed_jti (jti_hash, expires_at) VALUES (?, ?)").bind(jtiHash, expIso).run();
    } catch {
      return invalid(c); // trùng jti = replay
    }

    // ---- e. Verify chữ ký Ed25519 (thử current → previous) ----
    if (!(await verifySsoSignature(opts.ssoPublicKeysB64, payloadBytes, sigBytes))) return invalid(c);

    // ---- f–g. Resolve / auto-provision user; chỉ lộ trạng thái khóa SAU khi ticket hợp lệ ----
    const email = p.email.trim().toLowerCase();
    const user = await opts.resolveOrCreateUser(c, { email, name: p.name ?? email, accessLevel: p.accessLevel });
    if (!user) return invalid(c);
    if (user.status !== "active") {
      return c.json(
        { ok: false, error: { code: "ACCOUNT_LOCKED", message: "Tài khoản trong ứng dụng đã bị khóa." } },
        403,
      );
    }

    // ---- h–i. Session local + cookie + audit ----
    const session = await opts.createSession(c, user.id);
    if (opts.onSession) await opts.onSession(c, session, user);
    if (opts.audit) {
      await opts.audit(c, user.provisioned ? "sso_provision" : "sso_login", user);
    }
    return c.json({
      ok: true,
      data: {
        token: session.token,
        expires_at: session.expiresAt,
        user: { id: user.id, email: user.email, name: user.name },
        provisioned: !!user.provisioned,
      },
    });
  };
}
