/**
 * Thời gian: lưu UTC ISO; tính ngày theo giờ VN (UTC+7).
 * D1/SQLite so sánh chuỗi ISO = so sánh thời gian.
 */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Thời điểm hiện tại dạng ISO UTC 'YYYY-MM-DDTHH:MM:SSZ' (khớp default strftime của migration). */
export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Ngày hôm nay theo giờ VN 'YYYY-MM-DD'. */
export function todayVN(): string {
  return new Date(Date.now() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

/** Ngày hôm nay (giờ VN) trừ đi n ngày → 'YYYY-MM-DD' (dùng cho auto-close rolling). */
export function todayVNMinusDays(days: number): string {
  return new Date(Date.now() + VN_OFFSET_MS - days * 86400000).toISOString().slice(0, 10);
}

/** Cộng ms vào hiện tại, trả ISO UTC (dùng cho expires_at của session). */
export function expiryIso(ms: number): string {
  return new Date(Date.now() + ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}
