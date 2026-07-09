/**
 * ApiError + bảng thông điệp tiếng Việt cho control plane.
 * Mọi lỗi trả { ok:false, error:{code,message,details?} } — message rõ ràng, không 500 thô.
 */
export class ApiError extends Error {
  code: string;
  status: number;
  details?: unknown;
  constructor(code: string, status = 400, message?: string, details?: unknown) {
    super(message ?? code);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const MESSAGES: Record<string, string> = {
  // Auth chung
  UNAUTHENTICATED: "Vui lòng đăng nhập.",
  SESSION_EXPIRED: "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.",
  INVALID_CREDENTIALS: "Email hoặc mật khẩu không đúng.",
  ACCOUNT_LOCKED: "Tài khoản đã bị khóa. Liên hệ quản trị viên.",
  FORBIDDEN: "Bạn không có quyền thực hiện thao tác này.",
  MISSING_REASON: "Vui lòng nhập lý do (bắt buộc với thao tác này).",

  // Chung
  NOT_FOUND: "Không tìm thấy dữ liệu.",
  VALIDATION_ERROR: "Dữ liệu nhập chưa hợp lệ, vui lòng kiểm tra lại.",
  BAD_REQUEST: "Yêu cầu không hợp lệ.",
  UNIQUE_CONFLICT: "Dữ liệu đã tồn tại (trùng lặp).",
  CONFLICT: "Thao tác xung đột với trạng thái hiện tại.",
  ALREADY_SETUP: "Hệ thống đã được khởi tạo.",
  INTERNAL: "Có lỗi hệ thống, vui lòng thử lại sau.",

  // Tenant lifecycle
  TENANT_NOT_FOUND: "Không tìm thấy khách hàng.",
  TENANT_CODE_TAKEN: "Mã khách hàng (slug) đã được dùng.",
  INVALID_TRANSITION: "Không thể chuyển sang trạng thái này từ trạng thái hiện tại.",
  TENANT_ON_HOLD: "Khách hàng đang bị tạm giữ (manual hold) — cần super admin review.",
  TERMINATE_NEEDS_BACKUP: "Chưa có backup pre-terminate thành công — không thể ngừng dịch vụ.",
  TERMINATE_SUPER_ADMIN_ONLY: "Chỉ super admin được ngừng dịch vụ khách hàng.",
  TERMINATE_DATA_PERMANENT: "App dữ liệu vĩnh viễn: cần xác nhận của 2 super admin trong 24 giờ.",
  TERMINATE_TOO_EARLY: "Chưa tới ngày ngừng dịch vụ theo lịch (countdown reactivate).",

  // Billing
  PLAN_NOT_FOUND: "Không tìm thấy gói dịch vụ.",
  SUBSCRIPTION_NOT_FOUND: "Không tìm thấy thuê bao.",
  INVOICE_NOT_FOUND: "Không tìm thấy hóa đơn.",
  INVOICE_NOT_DRAFT: "Chỉ sửa được hóa đơn ở trạng thái nháp.",
  INVOICE_NOT_PAYABLE: "Hóa đơn không ở trạng thái chờ thanh toán.",
  INVOICE_ALREADY_PAID: "Hóa đơn đã được thanh toán trước đó.",
  PAYMENT_NOT_FOUND: "Không tìm thấy giao dịch thanh toán.",
  PAYMENT_MISMATCH: "Số tiền không khớp hóa đơn — đã chuyển vào hàng đợi đối soát.",
  WEBHOOK_INVALID_SIGNATURE: "Chữ ký webhook không hợp lệ.",
  REFUND_NOT_ALLOWED: "Giao dịch không ở trạng thái cho phép hoàn tiền.",

  // License / HMAC / provisioning
  LICENSE_KEY_MISSING: "Chưa cấu hình khóa ký license (LICENSE_PRIVATE_KEY).",
  INSTANCE_NOT_FOUND: "Không tìm thấy instance ứng dụng.",
  APP_NOT_FOUND: "Không tìm thấy ứng dụng trong catalog.",
  HMAC_KEY_MISSING: "Instance chưa có khóa HMAC transport.",
  TENANT_CALL_FAILED: "Gọi sang hệ thống của khách thất bại.",
  JOB_NOT_FOUND: "Không tìm thấy lệnh triển khai.",
  JOB_NOT_RETRYABLE: "Lệnh không ở trạng thái cho phép chạy lại.",

  // Portal
  PORTAL_TENANT_SUSPENDED: "Dịch vụ đang tạm khóa. Vui lòng thanh toán để mở lại hoặc liên hệ hỗ trợ.",
  TICKET_NOT_FOUND: "Không tìm thấy yêu cầu hỗ trợ.",
};

export function messageFor(code: string, fallback?: string): string {
  return MESSAGES[code] ?? fallback ?? code;
}
