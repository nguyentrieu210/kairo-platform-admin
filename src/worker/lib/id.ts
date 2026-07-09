/** Sinh id uuid v4 (Workers có crypto.randomUUID). Thêm tiền tố tùy chọn cho dễ đọc. */
export function genId(prefix?: string): string {
  const u = crypto.randomUUID();
  return prefix ? `${prefix}_${u}` : u;
}
