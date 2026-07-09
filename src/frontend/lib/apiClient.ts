/**
 * apiClient — PlatformAdmin control plane (2 mặt: /api/admin/* và /api/portal/*).
 * Phiên = cookie HttpOnly (prod) + Bearer token localStorage (dự phòng dev http,
 * middleware worker đọc Bearer trước rồi mới tới cookie).
 * Chuẩn response backend: { ok:true, data } | { ok:false, error:{code,message,details?} }.
 */

export type Envelope<T> = {
  ok: boolean;
  data?: T;
  error?: { code: string; message?: string; details?: unknown };
};

export class ApiError extends Error {
  code: string;
  status: number;
  details?: unknown;
  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** Fallback tiếng Việt khi backend không kèm message (backend đã có bảng riêng, đây là lưới cuối). */
const MESSAGES: Record<string, string> = {
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.",
  INVALID_CREDENTIALS: "Email hoặc mật khẩu không đúng.",
  ACCOUNT_LOCKED: "Tài khoản đã bị khóa. Liên hệ quản trị viên.",
  FORBIDDEN: "Bạn không có quyền thực hiện thao tác này.",
  NETWORK: "Không kết nối được máy chủ. Kiểm tra mạng và thử lại.",
  INTERNAL: "Có lỗi hệ thống, vui lòng thử lại sau.",
};

function messageFor(code: string, fallback?: string): string {
  return fallback || MESSAGES[code] || MESSAGES.INTERNAL;
}

/** 2 phiên tách biệt: PlatformAdmin và Customer Portal (2 cookie/token khác nhau). */
export type SessionKind = "admin" | "portal";
const TOKEN_KEYS: Record<SessionKind, string> = { admin: "pa_admin_token", portal: "pa_portal_token" };

export function setSessionToken(kind: SessionKind, token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEYS[kind], token);
    else localStorage.removeItem(TOKEN_KEYS[kind]);
  } catch {
    /* storage bị chặn — vẫn còn cookie HttpOnly */
  }
}

function getSessionToken(kind: SessionKind): string | null {
  try {
    return localStorage.getItem(TOKEN_KEYS[kind]);
  } catch {
    return null;
  }
}

/** Event bắn khi phiên hết hạn giữa chừng — AdminApp/PortalApp lắng nghe để toast + về login. */
export const SESSION_EXPIRED_EVENT = "pa:session-expired";

function kindForPath(path: string): SessionKind {
  return path.startsWith("/portal") ? "portal" : "admin";
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  query?: Record<string, unknown>,
): Promise<T> {
  const kind = kindForPath(path);
  let url = `/api${path}`;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) url += `?${s}`;
  }

  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const token = getSessionToken(kind);
  if (token) headers["authorization"] = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("NETWORK", MESSAGES.NETWORK, 0);
  }

  const parsed = (await res.json().catch(() => null)) as Envelope<T> | null;

  if (!res.ok || !parsed || !parsed.ok) {
    const code = parsed?.error?.code ?? (res.status === 401 ? "UNAUTHENTICATED" : "INTERNAL");
    // 401 UNAUTHENTICATED = phiên mất hiệu lực (khác 401 INVALID_CREDENTIALS khi login sai).
    if (res.status === 401 && code === "UNAUTHENTICATED") {
      setSessionToken(kind, null);
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: { kind } }));
    }
    throw new ApiError(code, messageFor(code, parsed?.error?.message), res.status, parsed?.error?.details);
  }
  return parsed.data as T;
}

export const api = {
  get: <T>(path: string, query?: Record<string, unknown>) => request<T>("GET", path, undefined, query),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
};

/** Upload body thô (vd attachment ticket) — giữ content-type của file, kèm Bearer nếu có. */
export async function apiUpload<T>(path: string, file: File, query?: Record<string, string>): Promise<T> {
  const kind = kindForPath(path);
  let url = `/api${path}`;
  if (query) {
    const qs = new URLSearchParams(query).toString();
    if (qs) url += `?${qs}`;
  }
  const headers: Record<string, string> = { "content-type": file.type || "application/octet-stream" };
  const token = getSessionToken(kind);
  if (token) headers["authorization"] = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers, body: file });
  } catch {
    throw new ApiError("NETWORK", MESSAGES.NETWORK, 0);
  }
  const parsed = (await res.json().catch(() => null)) as Envelope<T> | null;
  if (!res.ok || !parsed || !parsed.ok) {
    const code = parsed?.error?.code ?? "INTERNAL";
    throw new ApiError(code, messageFor(code, parsed?.error?.message), res.status, parsed?.error?.details);
  }
  return parsed.data as T;
}

/** Tải file cần auth (vd attachment ticket) — fetch kèm Bearer rồi kích download blob. */
export async function apiDownload(path: string, filename: string): Promise<void> {
  const kind = kindForPath(path);
  const headers: Record<string, string> = {};
  const token = getSessionToken(kind);
  if (token) headers["authorization"] = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { headers });
  } catch {
    throw new ApiError("NETWORK", MESSAGES.NETWORK, 0);
  }
  if (!res.ok) {
    const parsed = (await res.json().catch(() => null)) as Envelope<never> | null;
    const code = parsed?.error?.code ?? "INTERNAL";
    throw new ApiError(code, messageFor(code, parsed?.error?.message), res.status);
  }
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}
