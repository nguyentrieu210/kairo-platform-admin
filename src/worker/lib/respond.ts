import type { AppContext } from "../types";
import { ApiError, messageFor } from "./errors";

/** Chuẩn response thành công: { ok:true, data }. */
export function ok<T>(c: AppContext, data: T, status: 200 | 201 = 200) {
  return c.json({ ok: true, data }, status);
}

/** Chuẩn response lỗi: { ok:false, error:{code,message,details?} } (message tiếng Việt). */
export function fail(c: AppContext, code: string, status = 400, details?: unknown) {
  return c.json({ ok: false, error: { code, message: messageFor(code), details } }, status as never);
}

/** Bọc handler: bắt ApiError → response chuẩn; lỗi khác → INTERNAL 500. */
export function fromError(c: AppContext, e: unknown) {
  if (e instanceof ApiError) {
    return c.json(
      { ok: false, error: { code: e.code, message: messageFor(e.code, e.message), details: e.details } },
      e.status as never,
    );
  }
  console.error("Unhandled error:", e);
  return c.json({ ok: false, error: { code: "INTERNAL", message: messageFor("INTERNAL") } }, 500);
}
