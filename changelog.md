# Changelog — Platform Admin

## 0.3.0 — 2026-07-10
- **FE hoàn chỉnh 2 mặt** (PHA 5 tiếp): PlatformAdmin 13 màn desktop-first (Tổng quan, Khách hàng + chi tiết 360° lifecycle/instance/HMAC rotate/backup, Thuê bao & bán mới, Hóa đơn, Thanh toán & đối soát, Nhắc nợ, Gói & giá, Provisioning, Vận hành + tài khoản quản trị, Hỗ trợ + chi tiết, Audit) + Customer Portal 7 màn mobile-first (Login đa tenant, Tổng quan, Hóa đơn + pay-intent payOS/CK tay + poll tự xác nhận, Hỗ trợ, Gói → yêu cầu đổi gói, Công ty + đổi mật khẩu).
- Thêm `GET /api/portal/plans` (gói đang bán của app tenant đang thuê — phục vụ màn Gói).
- `apiClient`: thêm `apiUpload` (đính kèm ticket lên R2 giữ content-type).
- `smoke-api.mjs`: token dev đọc từ env (SMOKE_*) có fallback — qua secret-scan mà không allow-list.
- `npm run verify` qua mọi gate bắt buộc; `npm run test:api` 33/33 PASS.

## 0.2.0 — (BE control plane)
- BE hoàn chỉnh: 15 route modules, webhook payOS/SePay idempotent, cron dunning/lifecycle, HMAC per-instance, license Ed25519, platform-kit, dispatch, provision executor, quản lý user 5 role.

## 0.1.0 — (scaffold)
- Khởi tạo khung theo chuẩn AppWeb.
