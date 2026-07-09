import { useAuthStore } from "@/stores/auth";
import { useCompanyStore } from "@/stores/company";

/** Envelope chuẩn backend KeToan: { ok, data } | { ok:false, error }. */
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

/** Thông điệp lỗi tiếng Việt theo code (fallback khi backend không kèm message). */
const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: "Email hoặc mật khẩu không đúng.",
  ACCOUNT_LOCKED: "Tài khoản đã bị khoá. Liên hệ quản trị viên.",
  ACCOUNT_INACTIVE: "Tài khoản chưa được kích hoạt.",
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.",
  PERMISSION_DENIED: "Bạn không có quyền thực hiện thao tác này.",
  X_COMPANY_ID_REQUIRED: "Vui lòng chọn công ty làm việc.",
  COMPANY_FORBIDDEN: "Bạn không có quyền truy cập công ty này.",
  COMPANY_NOT_FOUND: "Không tìm thấy công ty.",
  NOT_FOUND: "Không tìm thấy tài nguyên.",
  NETWORK: "Không kết nối được máy chủ. Kiểm tra mạng và thử lại.",
  INTERNAL: "Đã xảy ra lỗi. Vui lòng thử lại.",
};

function messageFor(code: string, fallback?: string): string {
  return fallback || MESSAGES[code] || MESSAGES.INTERNAL;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  query?: Record<string, unknown>,
): Promise<T> {
  const token = useAuthStore.getState().token;
  const companyId = useCompanyStore.getState().currentId;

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
  if (body !== undefined && !(body instanceof FormData)) headers["content-type"] = "application/json";
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (companyId) headers["X-Company-Id"] = companyId;

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("NETWORK", MESSAGES.NETWORK, 0);
  }

  const parsed = (await res.json().catch(() => null)) as Envelope<T> | null;

  if (res.status === 401) {
    useAuthStore.getState().onSessionExpired();
    throw new ApiError("UNAUTHENTICATED", MESSAGES.UNAUTHENTICATED, 401);
  }
  if (!res.ok || !parsed || !parsed.ok) {
    const code = parsed?.error?.code ?? "INTERNAL";
    throw new ApiError(code, messageFor(code, parsed?.error?.message), res.status, parsed?.error?.details);
  }
  return parsed.data as T;
}

export const api = {
  get: <T>(path: string, query?: Record<string, unknown>) => request<T>("GET", path, undefined, query),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
};
