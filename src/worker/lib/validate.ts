import type { Context } from "hono";
import type { z } from "zod";
import { ApiError } from "./errors";

/** Parse JSON body theo schema Zod; lỗi → ApiError VALIDATION_ERROR kèm details field-level. */
export async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new ApiError("VALIDATION_ERROR", 400, "Body phải là JSON hợp lệ.");
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    throw new ApiError("VALIDATION_ERROR", 400, "Dữ liệu nhập chưa hợp lệ.", r.error.flatten());
  }
  return r.data;
}

/** Parse query params theo schema Zod. */
export function parseQuery<T>(c: Context, schema: z.ZodType<T>): T {
  const r = schema.safeParse(c.req.query());
  if (!r.success) {
    throw new ApiError("VALIDATION_ERROR", 400, "Tham số truy vấn chưa hợp lệ.", r.error.flatten());
  }
  return r.data;
}
