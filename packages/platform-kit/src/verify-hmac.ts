/**
 * verify-hmac.ts — middleware Hono verify request HMAC từ control plane (PlatformAdmin).
 *
 * Spec NGUYÊN VĂN `C:\AppWeb\docs\SAAS_PLATFORM_OPERATIONS.md` §6 — khớp 2 đầu với
 * `PlatformAdmin/src/worker/lib/hmac.ts` (bên đó KÝ, bên này VERIFY):
 *
 *   bodyHash  = hex(SHA256(rawBody))                 // body rỗng → SHA256("")
 *   canonical = METHOD \n PATH \n TENANT \n TIMESTAMP \n NONCE \n bodyHash
 *   signature = hex(HMAC_SHA256(secret, canonical))
 *
 * Thứ tự verify CỨNG (không đảo):
 *   1. Đủ 4 header X-Platform-Tenant/-Timestamp/-Nonce/-Signature (X-Platform-Key-Id optional).
 *   2. |now − timestamp| ≤ 300s.
 *   3. Chống replay nonce = INSERT NGUYÊN TỬ vào seen_nonces TRƯỚC KHI verify chữ ký —
 *      lỗi UNIQUE/PK → 401 replay. KHÔNG SELECT-rồi-INSERT (check-then-act = cửa sổ đua),
 *      KHÔNG dùng KV (eventual-consistent). "Nhận nonce" và "từ chối trùng" là CÙNG 1 câu lệnh.
 *   4. crypto.subtle.verify('HMAC', ...) — constant-time, KHÔNG tự so chuỗi hex.
 *      Thử secret CURRENT trước, PREVIOUS sau (rotation 2-khóa overlap 24–48h).
 *
 * BẤT BIẾN: mọi nhánh fail trả 401 với CÙNG một message (không lộ fail ở bước nào);
 * KHÔNG BAO GIỜ log signature/secret/nonce (Bất biến #5).
 */
import type { Context, MiddlewareHandler } from "hono";

const enc = new TextEncoder();

/** Cửa sổ chấp nhận timestamp + TTL nonce (giây) — spec §6: 300s. */
export const HMAC_WINDOW_SECONDS = 300;

/** Message 401 DUY NHẤT cho mọi nhánh fail — không cho attacker phân biệt lý do. */
const FAIL_MESSAGE = "Chữ ký không hợp lệ.";

export type PlatformSecrets = {
  /** PLATFORM_HMAC_SECRET_CURRENT — secret transport per-tenant đang hiệu lực. */
  current: string;
  /** PLATFORM_HMAC_SECRET_PREVIOUS — khóa cũ trong cửa sổ rotate (xóa sau 24–48h). */
  previous?: string;
};

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const v = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (const b of v) s += b.toString(16).padStart(2, "0");
  return s;
}

async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

/** Hex → bytes; trả null nếu không phải hex hợp lệ (độ dài lẻ / ký tự lạ). */
function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-fA-F]/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Verify 1 chữ ký hex với 1 secret — constant-time qua crypto.subtle.verify. */
async function hmacVerifyOne(secret: string, signatureHex: string, canonical: string): Promise<boolean> {
  const sigBytes = hexToBytes(signatureHex);
  if (!sigBytes) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("HMAC", key, sigBytes as BufferSource, enc.encode(canonical));
}

function unauthorized(c: Context): Response {
  return c.json({ error: "HMAC_INVALID", message: FAIL_MESSAGE }, 401);
}

/**
 * Middleware verify HMAC cho các route /api/platform/* của tenant app.
 *
 * @param getDb      Lấy D1 chứa bảng `seen_nonces` (thường là PLATFORM_DB nội bộ của app —
 *                   chạy migrations/kit.sql trước).
 * @param getSecrets Lấy secret transport per-tenant từ env (Worker Secrets
 *                   PLATFORM_HMAC_SECRET_CURRENT / _PREVIOUS — executor đặt lúc provision).
 *
 * Sau khi verify OK: c.get('platformTenant') = tenant code đã xác thực.
 */
export function verifyPlatformHmac(
  getDb: (env: any) => D1Database,
  getSecrets: (env: any) => PlatformSecrets,
): MiddlewareHandler {
  return async (c, next) => {
    // (1) Đủ header — thiếu bất kỳ cái nào → 401 (message chung).
    const tenant = c.req.header("X-Platform-Tenant");
    const timestamp = c.req.header("X-Platform-Timestamp");
    const nonce = c.req.header("X-Platform-Nonce");
    const signature = c.req.header("X-Platform-Signature");
    // X-Platform-Key-Id: optional, KHÔNG phải secret (log được khi điều tra) — không tham gia canonical.
    if (!tenant || !timestamp || !nonce || !signature) return unauthorized(c);

    // (2) Cửa sổ thời gian ±300s — chống replay theo thời gian.
    const ts = Number(timestamp);
    if (!Number.isInteger(ts) || ts <= 0) return unauthorized(c);
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - ts) > HMAC_WINDOW_SECONDS) return unauthorized(c);

    // (3) Nonce: INSERT UNIQUE NGUYÊN TỬ TRƯỚC khi verify chữ ký (spec §6 bước 3).
    //     Trùng nonce (UNIQUE/PK) hay bất kỳ lỗi DB nào → 401 cùng message (fail-closed).
    try {
      await getDb(c.env)
        .prepare("INSERT INTO seen_nonces (nonce, tenant, expires_at) VALUES (?, ?, ?)")
        .bind(nonce, tenant, ts + HMAC_WINDOW_SECONDS)
        .run();
    } catch {
      return unauthorized(c); // replay hoặc DB lỗi — không phân biệt ra ngoài
    }

    // (4) Dựng canonical đúng format bên ký (hmac.ts control plane) rồi verify.
    //     c.req.text() được Hono cache — handler phía sau vẫn đọc json() bình thường.
    const rawBody = await c.req.text();
    const bodyHash = await sha256Hex(rawBody);
    const canonical = [c.req.method.toUpperCase(), c.req.path, tenant, timestamp, nonce, bodyHash].join("\n");

    const secrets = getSecrets(c.env);
    let ok = false;
    if (secrets?.current) ok = await hmacVerifyOne(secrets.current, signature, canonical);
    if (!ok && secrets?.previous) ok = await hmacVerifyOne(secrets.previous, signature, canonical);
    if (!ok) return unauthorized(c);

    c.set("platformTenant", tenant);
    await next();
  };
}

/**
 * Dọn nonce hết hạn — gọi từ cron/scheduled của tenant app (D1 không tự TTL).
 * Trả về số dòng đã xóa.
 */
export async function cleanupSeenNonces(db: D1Database): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const res = await db.prepare("DELETE FROM seen_nonces WHERE expires_at < ?").bind(now).run();
  return res.meta?.changes ?? 0;
}
