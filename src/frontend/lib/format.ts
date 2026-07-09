/** Định dạng dùng chung: tiền VND, ngày dd/MM/yyyy, thời gian tương đối. */

const nf = new Intl.NumberFormat("vi-VN");

/** 1234567 → "1.234.567 ₫" (tiền = INTEGER đồng VND, không float). */
export function formatMoney(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return `${nf.format(n)} ₫`;
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return nf.format(n);
}

function toDate(iso: string | number | null | undefined): Date | null {
  if (iso === null || iso === undefined || iso === "") return null;
  const d = typeof iso === "number" ? new Date(iso * 1000) : new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** ISO → "dd/MM/yyyy" (định dạng thống nhất toàn app). */
export function formatDate(iso: string | number | null | undefined): string {
  const d = toDate(iso);
  if (!d) return "—";
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/** ISO → "dd/MM/yyyy HH:mm". */
export function formatDateTime(iso: string | number | null | undefined): string {
  const d = toDate(iso);
  if (!d) return "—";
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Số ngày (làm tròn lên) từ bây giờ tới mốc ISO — âm = đã quá. */
export function daysUntil(iso: string | null | undefined): number | null {
  const d = toDate(iso ?? null);
  if (!d) return null;
  return Math.ceil((d.getTime() - Date.now()) / 86400000);
}

/** "3 ngày trước" / "2 giờ trước" / "vừa xong". */
export function timeAgo(iso: string | null | undefined): string {
  const d = toDate(iso ?? null);
  if (!d) return "—";
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return "vừa xong";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins} phút trước`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} ngày trước`;
  return formatDate(iso);
}

/** "12,5 MB" từ MB số. */
export function formatMb(mb: number | null | undefined): string {
  if (mb === null || mb === undefined) return "—";
  if (mb >= 1024) return `${nf.format(Math.round((mb / 1024) * 10) / 10)} GB`;
  return `${nf.format(mb)} MB`;
}

/** Bytes → chuỗi đọc được. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes >= 1024 * 1024) return `${nf.format(Math.round((bytes / 1024 / 1024) * 10) / 10)} MB`;
  if (bytes >= 1024) return `${nf.format(Math.round(bytes / 1024))} KB`;
  return `${nf.format(bytes)} B`;
}

/** "AW-INV-000123" → mã CK "AW123" (đúng quy tắc nextInvoiceNumber của worker). */
export function refCodeFromInvoiceNumber(number: string): string {
  const m = number.match(/(\d+)$/);
  return m ? `AW${Number(m[1])}` : number;
}
