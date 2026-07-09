/**
 * license-gate.ts — middleware Hono enforce license Ed25519 trong tenant app.
 *
 * Phân lớp enforce (TECHNICAL_DESIGN §A1/A3): dispatch Worker chặn THÔ tại cửa
 * (suspended/terminated theo KV); gate này chặn CHÍNH XÁC trong app:
 * hết hạn (grace 72h), suspended, readOnly (chỉ-đọc do quá hạn), maintenance, quota.
 *
 * BẤT BIẾN #6 — OWNER KHÔNG BAO GIỜ LOCKOUT: mọi path trong `ownerBypassPaths`
 * (mặc định /api/platform, /gia-han, /api/auth) đi qua gate VÔ ĐIỀU KIỆN — kể cả khi
 * suspended/hết hạn, owner vẫn đăng nhập được + vào màn gia hạn + control plane vẫn
 * gọi được /api/platform/apply-license để mở khóa lại.
 */
import type { Context, MiddlewareHandler } from "hono";
import { verifyLicenseToken, type LicensePayload, type LicenseVerifyResult } from "./verify-license";

export type LicenseGateOptions = {
  /** Đọc token license ĐÃ LƯU trong DB app (bảng platform_license — xem migrations/kit.sql). */
  loadLicense: (env: any) => Promise<string | null>;
  /** Public key Ed25519 (SPKI base64) — nhúng cứng trong code app, KHÔNG phải secret. */
  publicKeyB64: string;
  /** Prefix path owner luôn đi qua (BẤT BIẾN #6). Mặc định: /api/platform, /gia-han, /api/auth. */
  ownerBypassPaths?: string[];
  /** Grace sau expiresAt trước khi khóa hẳn — mặc định 72h (spec A3). */
  graceHours?: number;
  /** TTL cache verify in-memory (đỡ đọc DB + verify mỗi request) — mặc định 60s. */
  cacheTtlMs?: number;
};

const DEFAULT_BYPASS = ["/api/platform", "/gia-han", "/api/auth"];
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function deny(c: Context, status: 403 | 503, error: string, message: string): Response {
  return c.json({ error, message }, status);
}

function pathMatches(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : prefix + "/");
}

/**
 * Middleware gate license — mount SAU auth nội bộ app, TRƯỚC các route nghiệp vụ.
 * Sau khi qua gate: c.get('license') = LicensePayload đã verify.
 */
export function licenseGate(opts: LicenseGateOptions): MiddlewareHandler {
  const bypassPaths = opts.ownerBypassPaths ?? DEFAULT_BYPASS;
  const graceMs = (opts.graceHours ?? 72) * 3_600_000;
  const cacheTtlMs = opts.cacheTtlMs ?? 60_000;

  // Cache theo isolate: apply-license mới nhất muộn tối đa cacheTtlMs (60s) mới có hiệu lực — chấp nhận được.
  let cache: { result: LicenseVerifyResult | null; until: number } | null = null;

  return async (c, next) => {
    const path = c.req.path;

    // (0) Owner bypass — BẤT BIẾN #6: không điều kiện, không đọc license.
    if (bypassPaths.some((p) => pathMatches(path, p))) return next();

    // (1) Đọc + verify license (có cache TTL ngắn).
    const nowMs = Date.now();
    let result: LicenseVerifyResult | null;
    if (cache && cache.until > nowMs) {
      result = cache.result;
    } else {
      const token = await opts.loadLicense(c.env);
      result = token ? await verifyLicenseToken(opts.publicKeyB64, token) : null;
      cache = { result, until: nowMs + cacheTtlMs };
    }

    // (2) Chưa có license → coi như hết hạn (fail-closed).
    if (!result) {
      return deny(c, 403, "LICENSE_EXPIRED", "Ứng dụng chưa có giấy phép sử dụng hợp lệ. Vui lòng liên hệ nhà cung cấp để kích hoạt.");
    }

    // (3) Chữ ký/format sai → fail-closed (không grace — đây không phải "hết hạn").
    let license: LicensePayload;
    if (result.ok) {
      license = result.payload;
    } else if (result.code === "EXPIRED") {
      // Hết hạn nhưng chữ ký ĐÚNG → xét grace 72h (control plane down vẫn chạy tiếp — A3).
      const expiresMs = Date.parse(result.payload.expiresAt);
      if (nowMs > expiresMs + graceMs) {
        return deny(c, 403, "LICENSE_EXPIRED", "Giấy phép sử dụng đã hết hạn. Vui lòng gia hạn dịch vụ để tiếp tục sử dụng.");
      }
      license = result.payload; // trong grace — cho chạy tiếp bình thường
    } else {
      return deny(c, 403, "LICENSE_INVALID", "Giấy phép sử dụng không hợp lệ. Vui lòng liên hệ hỗ trợ.");
    }

    // (4) suspended → chặn TẤT CẢ trừ bypass (đã qua ở bước 0) — owner vẫn còn đường gia hạn.
    if (license.suspended) {
      return deny(c, 403, "SERVICE_SUSPENDED", "Dịch vụ tạm khóa do quá hạn thanh toán. Vui lòng gia hạn để mở khóa.");
    }

    // (5) maintenanceMode → dừng phục vụ nghiệp vụ (bypass paths vẫn hoạt động).
    if (license.maintenanceMode) {
      return deny(c, 503, "MAINTENANCE", "Hệ thống đang bảo trì. Vui lòng quay lại sau ít phút.");
    }

    // (6) readOnly (limited do quá hạn) → chặn mọi method ghi.
    if (license.readOnly && MUTATING_METHODS.has(c.req.method.toUpperCase())) {
      return deny(c, 403, "READ_ONLY", "Dịch vụ đang ở chế độ chỉ đọc do quá hạn thanh toán.");
    }

    c.set("license", license);
    await next();
  };
}

/** Lấy license đã verify từ context (sau licenseGate). */
export function licenseFromContext(c: Context): LicensePayload | null {
  return (c.get("license") as LicensePayload | undefined) ?? null;
}

// ============================ Quota helpers ============================
// Gọi ở các route nghiệp vụ (tạo user, upload file...) — trả lỗi tiếng Việt rõ ràng.

export type QuotaCheck = { ok: true } | { ok: false; error: string; message: string };

/** Kiểm quota số người dùng — gọi TRƯỚC khi tạo user mới (currentCount = số user hiện có). */
export function checkMaxUsers(license: LicensePayload, currentCount: number): QuotaCheck {
  const max = license.features?.maxUsers;
  if (max === undefined || max <= 0) return { ok: true }; // gói không giới hạn
  if (currentCount < max) return { ok: true };
  return {
    ok: false,
    error: "QUOTA_MAX_USERS",
    message: `Gói hiện tại (${license.planKey}) chỉ cho phép tối đa ${max} người dùng — hiện đã có ${currentCount}. Vui lòng nâng gói để thêm người dùng.`,
  };
}

/** Kiểm quota dung lượng lưu trữ — gọi TRƯỚC khi ghi thêm dữ liệu/file (usedMb = MB đang dùng). */
export function checkStorageMb(license: LicensePayload, usedMb: number): QuotaCheck {
  const max = license.features?.maxStorageMb;
  if (max === undefined || max <= 0) return { ok: true }; // gói không giới hạn
  if (usedMb < max) return { ok: true };
  return {
    ok: false,
    error: "QUOTA_MAX_STORAGE",
    message: `Gói hiện tại (${license.planKey}) giới hạn ${max} MB lưu trữ — đã dùng ${Math.round(usedMb)} MB. Vui lòng dọn bớt dữ liệu hoặc nâng gói.`,
  };
}
