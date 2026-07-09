/**
 * Nhãn tiếng Việt + màu badge thống nhất toàn app.
 * Màu lifecycle chốt theo spec: trial=xám, active=xanh lá, past_due/grace=vàng, limited=cam,
 * suspended=đỏ, cancelled=xám đậm, terminated=đen, manual_hold=tím.
 */

export type StatusMeta = { label: string; className: string };
export type StatusMap = Record<string, StatusMeta>;

const gray = "border-transparent bg-muted text-muted-foreground";
const grayDark = "border-transparent bg-zinc-500/20 text-zinc-700 dark:text-zinc-300";
const green = "border-transparent bg-success/15 text-success";
const yellow = "border-transparent bg-warning/15 text-warning";
const orange = "border-transparent bg-orange-500/15 text-orange-600 dark:text-orange-400";
const red = "border-transparent bg-danger/15 text-danger";
const black = "border-transparent bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900";
const purple = "border-transparent bg-locked/15 text-locked";
const blue = "border-transparent bg-primary/10 text-primary";

export const TENANT_STATUS: StatusMap = {
  trial: { label: "Dùng thử", className: gray },
  active: { label: "Đang hoạt động", className: green },
  past_due: { label: "Quá hạn", className: yellow },
  grace: { label: "Gia hạn ân hạn", className: yellow },
  limited: { label: "Giới hạn (chỉ đọc)", className: orange },
  suspended: { label: "Tạm khóa", className: red },
  cancelled: { label: "Đã hủy", className: grayDark },
  terminated: { label: "Ngừng dịch vụ", className: black },
  manual_hold: { label: "Tạm giữ (review)", className: purple },
};

export const SUBSCRIPTION_STATUS: StatusMap = {
  trialing: { label: "Dùng thử", className: gray },
  pending_payment: { label: "Chờ thanh toán", className: yellow },
  active: { label: "Đang hiệu lực", className: green },
  past_due: { label: "Quá hạn", className: yellow },
  cancelled: { label: "Đã hủy", className: grayDark },
  expired: { label: "Hết hạn", className: red },
};

export const INVOICE_STATUS: StatusMap = {
  draft: { label: "Nháp", className: gray },
  issued: { label: "Đã phát hành", className: blue },
  paid: { label: "Đã thanh toán", className: green },
  overdue: { label: "Quá hạn", className: red },
  void: { label: "Đã hủy", className: grayDark },
  refunded: { label: "Đã hoàn tiền", className: purple },
};

export const PAYMENT_STATUS: StatusMap = {
  pending: { label: "Đang chờ", className: yellow },
  succeeded: { label: "Thành công", className: green },
  failed: { label: "Thất bại", className: red },
  refunded: { label: "Đã hoàn", className: purple },
};

export const PAYMENT_PROVIDER: Record<string, string> = {
  payos: "payOS",
  sepay: "SePay",
  manual: "CK tay",
};

export const PAYMENT_METHOD: Record<string, string> = {
  gateway: "Cổng thanh toán",
  bank_transfer: "Chuyển khoản",
};

export const JOB_STATUS: StatusMap = {
  pending: { label: "Chờ chạy", className: gray },
  running: { label: "Đang chạy", className: blue },
  succeeded: { label: "Thành công", className: green },
  failed: { label: "Thất bại", className: red },
  rolled_back: { label: "Đã rollback", className: orange },
};

export const JOB_KIND: Record<string, string> = {
  provision: "Provision",
  deploy: "Deploy",
  rollback: "Rollback",
  terminate_cleanup: "Dọn terminate",
};

export const DEPLOY_STATUS: StatusMap = {
  pending: { label: "Chờ triển khai", className: gray },
  provisioning: { label: "Đang provision", className: blue },
  deployed: { label: "Đã deploy", className: blue },
  healthy: { label: "Khỏe mạnh", className: green },
  failed: { label: "Lỗi", className: red },
  rolled_back: { label: "Đã rollback", className: orange },
};

export const TICKET_STATUS: StatusMap = {
  open: { label: "Mới", className: blue },
  pending: { label: "Đang chờ", className: yellow },
  resolved: { label: "Đã xử lý", className: green },
  closed: { label: "Đã đóng", className: grayDark },
};

export const TICKET_PRIORITY: StatusMap = {
  low: { label: "Thấp", className: gray },
  normal: { label: "Bình thường", className: blue },
  high: { label: "Cao", className: orange },
  urgent: { label: "Khẩn", className: red },
};

export const BACKUP_STATUS: StatusMap = {
  pending: { label: "Chờ chạy", className: gray },
  running: { label: "Đang chạy", className: blue },
  succeeded: { label: "Thành công", className: green },
  failed: { label: "Thất bại", className: red },
};

export const BACKUP_KIND: Record<string, string> = {
  manual: "Thủ công",
  scheduled: "Định kỳ",
  pre_migration: "Trước migration",
  pre_terminate: "Trước terminate",
};

export const NOTIFY_STATUS: StatusMap = {
  queued: { label: "Đang xếp hàng", className: yellow },
  sent: { label: "Đã gửi", className: green },
  failed: { label: "Thất bại", className: red },
};

export const NOTIFY_CHANNEL: Record<string, string> = {
  email: "Email",
  in_app: "In-app",
};

export const BILLING_PERIOD: Record<string, string> = {
  month: "Theo tháng",
  year: "Theo năm",
};

export const RUNTIME_KIND: Record<string, string> = {
  wfp: "WFP namespace",
  legacy_worker: "Worker riêng (cũ)",
};

export const ROLE_LABEL: Record<string, string> = {
  super_admin: "Super admin",
  operator: "Vận hành",
  billing_admin: "Kế toán/Billing",
  support: "CSKH",
  viewer: "Chỉ xem",
};

export const PRICING_RULE_KIND: Record<string, string> = {
  bundle_discount: "Giảm giá combo nhiều app",
  annual_bonus: "Ưu đãi trả năm",
};

export const SUSPEND_REASON: Record<string, string> = {
  overdue: "Quá hạn thanh toán",
  operational: "Vận hành/khác",
};

export function statusMeta(map: StatusMap, value: string | null | undefined): StatusMeta {
  if (value && map[value]) return map[value];
  return { label: value ?? "—", className: gray };
}
