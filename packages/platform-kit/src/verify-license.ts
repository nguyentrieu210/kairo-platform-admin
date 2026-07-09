/**
 * verify-license.ts — verify token license Ed25519 do control plane (PlatformAdmin) phát hành.
 *
 * Token = base64url(payloadJson) + "." + base64url(Ed25519_sign(private, payloadBytes))
 * — khớp NGUYÊN VĂN với `PlatformAdmin/src/worker/lib/license.ts` (bên đó KÝ, bên này VERIFY).
 *
 * BẤT BIẾN #3: license ký khóa BẤT ĐỐI XỨNG — tenant app chỉ nhúng PUBLIC key (SPKI base64,
 * KHÔNG phải secret). Lộ HMAC transport secret của 1 tenant KHÔNG forge được license.
 */

/**
 * Payload license — GIỐNG HỆT LicensePayload trong PlatformAdmin/src/worker/lib/license.ts.
 * KHÔNG thêm/bớt field ở đây mà không đổi cả 2 đầu (control plane ký JSON.stringify(payload)).
 */
export type LicensePayload = {
  v: 1;
  tenantCode: string;
  appKey: string;
  planKey: string;
  features: {
    maxUsers?: number;
    maxStorageMb?: number;
    enabledModules?: string[];
    enabledFeatures?: string[];
  };
  readOnly: boolean;
  suspended: boolean;
  maintenanceMode: boolean;
  issuedAt: string; // ISO UTC
  expiresAt: string; // ISO UTC
};

/**
 * Kết quả verify — discriminated union để license-gate xử lý được grace 72h:
 * code 'EXPIRED' vẫn kèm payload (chữ ký ĐÚNG, chỉ quá hạn) — các code khác fail-closed.
 */
export type LicenseVerifyResult =
  | { ok: true; payload: LicensePayload }
  | { ok: false; code: "INVALID_FORMAT" | "BAD_SIGNATURE" | "BAD_PAYLOAD" | "NOT_YET_VALID"; payload?: undefined }
  | { ok: false; code: "EXPIRED"; payload: LicensePayload };

/** base64 chuẩn (SPKI public key từ generateLicenseKeyPair) → bytes. */
function bytesFromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** base64url (không padding) → bytes. Ném lỗi nếu chuỗi không hợp lệ. */
function bytesFromB64url(b64url: string): Uint8Array {
  let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4 !== 0) b64 += "=";
  return bytesFromB64(b64);
}

/**
 * Verify token license bằng public key Ed25519 (SPKI base64 — NHÚNG CỨNG trong code app).
 * Kiểm: format → chữ ký (crypto.subtle.verify constant-time) → parse payload
 * → issuedAt ≤ now ≤ expiresAt.
 *
 * KHÔNG log token/signature ở bất kỳ nhánh nào.
 */
export async function verifyLicenseToken(publicKeyB64: string, token: string): Promise<LicenseVerifyResult> {
  // — Tách base64url(payload).base64url(signature) —
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, code: "INVALID_FORMAT" };

  let payloadBytes: Uint8Array;
  let sigBytes: Uint8Array;
  try {
    payloadBytes = bytesFromB64url(parts[0]);
    sigBytes = bytesFromB64url(parts[1]);
  } catch {
    return { ok: false, code: "INVALID_FORMAT" };
  }

  // — Verify chữ ký Ed25519 (spki public key) TRƯỚC khi tin payload —
  let valid = false;
  try {
    const key = await crypto.subtle.importKey(
      "spki",
      bytesFromB64(publicKeyB64) as BufferSource,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    valid = await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      sigBytes as BufferSource,
      payloadBytes as BufferSource,
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, code: "BAD_SIGNATURE" };

  // — Parse payload (chỉ sau khi chữ ký đúng) —
  let payload: LicensePayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as LicensePayload;
  } catch {
    return { ok: false, code: "BAD_PAYLOAD" };
  }
  if (
    payload?.v !== 1 ||
    typeof payload.tenantCode !== "string" ||
    typeof payload.appKey !== "string" ||
    typeof payload.expiresAt !== "string" ||
    typeof payload.issuedAt !== "string"
  ) {
    return { ok: false, code: "BAD_PAYLOAD" };
  }

  // — Cửa sổ hiệu lực: issuedAt ≤ now ≤ expiresAt (cho lệch đồng hồ 60s với issuedAt) —
  const issuedMs = Date.parse(payload.issuedAt);
  const expiresMs = Date.parse(payload.expiresAt);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)) return { ok: false, code: "BAD_PAYLOAD" };
  const nowMs = Date.now();
  if (nowMs < issuedMs - 60_000) return { ok: false, code: "NOT_YET_VALID" };
  if (nowMs > expiresMs) return { ok: false, code: "EXPIRED", payload }; // payload kèm theo để gate xét grace 72h

  return { ok: true, payload };
}
