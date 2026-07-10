# AI PROJECT CONTEXT — Platform Admin

## Tổng quan
Control plane SaaS của công xưởng AppWeb (kiểu hosting panel): quản lý **khách hàng thuê app (tenant)**, gói & giá, thuê bao, hóa đơn, thanh toán (payOS/SePay/CK tay), nhắc nợ, provisioning instance, license Ed25519, hỗ trợ và audit. KHÔNG chứa nghiệp vụ bên trong app của khách. 1 SPA — 2 mặt: **PlatformAdmin** (nội bộ, desktop-first, path `/`) và **Customer Portal** (khách hàng, mobile-first, path `/portal`).

## Kiến trúc
- React 19 + shadcn/ui + TanStack Query, Vite; Cloudflare Worker (Hono) + D1 `CONTROL_DB` (30 bảng) + R2 (`FILES` attachment, backup) + WFP dispatch namespace cho tenant instance.
- Nguồn thẩm quyền: `C:\AppWeb\RULES.md` mục "PlatformAdmin… RULE SẮT" (A–O) + `C:\AppWeb\docs\SAAS_PLATFORM_OPERATIONS.md`; thiết kế chi tiết: `docs/TECHNICAL_DESIGN.md`, `docs/BRD.md`.
- Bất biến chính đã enforce ở SERVER: RBAC 5 role (super_admin/operator/billing_admin/support/viewer), reason bắt buộc + audit append-only cho action nguy hiểm, webhook idempotent (UNIQUE event_id), manual_hold không tự mở khi tiền về, terminate gate backup pre-terminate + data_permanent cần 2 super admin/24h, HMAC per-instance (rotate 2 khóa), license ký Ed25519.

## Trạng thái (2026-07-10)
- **Landing bán hàng + lead (0.4.0)**: `/landing` (alias `/dang-ky`) công khai — 9 phân hệ thật + bảng giá; `POST /api/public/signup` (honeypot + rate-limit 5/h/IP) → bảng `signups` (migration 0002) → màn admin "Đăng ký mới" `/dang-ky-moi`. Smoke staging OK. Đây là mặt thứ 3 của SPA (landing/admin/portal).
- **STAGING LIVE**: `https://platform-admin-staging.trieu-nt93.workers.dev` (Worker `platform-admin-staging`, D1 `appweb-control-staging` id `d6014c88-b481-4def-9781-1eb1bcf2b572`, R2 `appweb-control-files-staging`, KV `152996e162fd4226a37c42db22973a6b`). Secrets staging + public key license STAGING ở `.env.staging.local` (local, gitignore). **QA 33/33 PASS chạy TRÊN staging** (`BASE_URL + SMOKE_* → npm run test:api`). ⚠️ Workers prod giới hạn PBKDF2 100k vòng (đã hạ từ 210k — 0.3.1); secret đặt bằng `wrangler secret bulk` (pipe PowerShell dính `\r`).
- **BE**: 15 route modules hoàn chỉnh; smoke QA bảo mật `npm run test:api` **33/33 PASS** (idempotent, RBAC, manual_hold, terminate gate, HMAC, Ed25519).
- **FE**: hoàn chỉnh 2 mặt.
  - Admin 13 màn: Tổng quan, Khách hàng (+chi tiết 360°: lifecycle actions/instances/HMAC rotate/backup/reset mật khẩu chủ app), Thuê bao & bán mới (đổi gói/hủy cuối kỳ), Hóa đơn (issue/void/refund/CK tay), Thanh toán & đối soát (gán invoice/hoàn), Nhắc nợ (preview mốc + log + chạy tay), Gói & giá (app catalog/plan+feature/pricing rule), Provisioning (job timeline/retry/rollback), Vận hành (backup/usage/tài khoản quản trị), Hỗ trợ (+chi tiết, ghi chú nội bộ, đính kèm R2), Audit.
  - Portal 7 màn (bottom-nav): Login (đa tenant theo tenant_code), Tổng quan (banner trạng thái + hóa đơn cần trả), Hóa đơn + chi tiết **pay-intent payOS/CK + poll tự xác nhận**, Hỗ trợ (+chi tiết), Gói (yêu cầu đổi gói → ticket), Công ty (+đổi mật khẩu).
- `npm run verify` qua mọi gate bắt buộc (typecheck web+worker, build, secret-scan, dep-audit). Còn WARN: chưa có ESLint + test tự động.

## Việc tiếp
1. ✅ XONG (2026-07-10) — platform-kit đã nhúng vào KeToan (nhánh `feat/platform-kit` bên KeToan, commit `747da69`, v0.43.0): license enforce fail-closed + suspended/readOnly/maintenance + HMAC replay-proof + reset mật khẩu owner; smoke 2 đầu `KeToan npm run test:platform-kit` **28/28 PASS** (ký HMAC + ký license Ed25519 y như control plane). Lưu ý khi lên prod KeToan: 4 bước bắt buộc trong `KeToan/changelog.md` 0.43.0 (migration 0002 → secret HMAC → thay public key PROD — đang khóa DEV — → apply-license ngay vì gate fail-closed).
2. ✅ XONG (2026-07-10) — STAGING LIVE + QA 33/33 trên staging (xem Trạng thái + changelog 0.3.1). Fix P0 PBKDF2 100k (giới hạn cứng Workers prod).
3. **PRODUCTION go-live** (cần user chốt): tạo D1 `appweb-control` + KV prod (wrangler.toml đang REPLACE_ME), custom domain `admin.gpcds.site` + `id.gpcds.site` (đụng DNS), sinh keypair license PROD + cấp HMAC secret cho KeToan, bật WFP dispatch namespace ($25/th) khi cần provisioning tenant mới, key payOS/SePay THẬT.
4. Bổ sung ESLint + integration test (webhook idempotent, HMAC replay, lifecycle) để tắt 2 WARN của verify.
5. `[TÍCH HỢP]` email: nối sendResetEmail (kit) + notification_logs vào dịch vụ email thật — reset-link owner hiện chưa có kênh gửi tự động.
