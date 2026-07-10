# Changelog — Platform Admin

## 0.5.0 — 2026-07-10 (Hub cổng ứng dụng + SSO toàn nhân viên — DEPLOYED PROD cùng ngày)
- **Kairo Desk** (BRD_HUB_SSO.md + TECHNICAL_DESIGN_HUB_SSO.md, duyệt đủ Cổng 1→4): Portal thành hub —
  mọi nhân viên tenant login 1 lần → lưới tile app được cấp → **bấm là vào thẳng app (SSO, không login lại)**.
- **SSO ticket Ed25519 keypair RIÊNG** (secret `SSO_PRIVATE_KEY`, tách khỏi license): TTL 120s, single-use
  (app consume jti nguyên tử), aud bind `appKey:tenantCode`, truyền qua URL fragment `#ticket=`.
- **Owner tự quản nhân viên** (`/portal/members`, requireOwner): mời (mật khẩu tạm CSPRNG hiện 1 lần +
  must_change_password), khóa/mở (reason, xóa session ngay), reset MK, **cấp/thu app** (`hub_app_grants`,
  UNIQUE partial chống trùng, soft-revoke + reason). Member: nav chỉ Desk + Hỗ trợ + Công ty; API
  hóa đơn/gói/overview owner-only 403. Admin: tab "Người dùng hub" read-only ở Tenant detail.
- Migration `0004_hub_sso.sql` (hub_app_grants + portal_users.invited_by/last_login_at). BE: `lib/sso.ts`
  + `routes/portal-hub.ts` (desk/launch/members/grants, rate-limit launch 30/5ph, audit đủ).
- QA `test:api` **51/51 PASS** (18 test Hub+SSO mới: ma trận owner/member 403, replay-safe ticket, khuôn
  payload, khóa member chết phiên ngay). Fix smoke: dev local giả lập host custom domain → chạy config staging.
- Phía app: platform-kit thêm `sso-exchange.ts` + bảng `sso_consumed_jti`; KeToan pilot v0.44 (xem changelog KeToan).
- **Deploy 2026-07-10**: staging (QA flow thật 9/9 + headless) → prod. Migration 0004 remote 2 môi trường
  (backup trước: `backup-control-pre-0500-*.sql`), secret `SSO_PRIVATE_KEY` bulk JSON. **Cổng khách chốt
  id.kairo.vn** (custom domain + redirect gốc → /portal; id.gpcds.site giữ tương thích).

## 0.4.1 — 2026-07-10 (HOTFIX: admin/portal kẹt skeleton vô hạn khi chưa đăng nhập)
- **Bug**: khách chưa có phiên vào admin.kairo.vn (hoặc /portal) → `me` 401 → apiClient bắn `SESSION_EXPIRED_EVENT` → handler `onExpired` reset query vô điều kiện → refetch `me` → 401 → lặp vô hạn, màn Login không bao giờ hiện (kẹt 3 skeleton).
- **Fix**: `AdminApp.tsx` + `PortalApp.tsx` — `onExpired` chỉ toast + reset khi `hadUser` (phiên hết hạn GIỮA CHỪNG); 401 lần đầu của khách vãng lai để query settle error → ra màn Login bình thường.
- Smoke staging headless Chrome: form Đăng nhập render đủ (trước fix: 3 skeleton vĩnh viễn). Verify xanh. Backup `appweb-control` trước deploy prod.

## 0.4.0 — 2026-07-10 (Landing bán hàng + đăng ký thật)
- **Landing công khai `/landing`** (alias `/dang-ky`): hero + lưới 9 phân hệ THẬT của hệ sinh thái (Kế toán/Kho/Gym/Spa/Nhà trọ/Điểm danh QR/Phòng khám/F&B + Sản xuất nhựa "sắp ra mắt"), số liệu nỗi đau có ghi nguồn (ITG), bảng giá 149/299/499k + năm tặng 2 tháng + bundle −20%, form đăng ký dùng thử 14 ngày.
- **Đăng ký THẬT**: `POST /api/public/signup` (endpoint public duy nhất) — zod validate SĐT VN, honeypot `website` (bot → nhận giả vờ OK, đánh dấu `spam`), rate-limit 5 lượt/giờ/IP, ghi `signups` (migration `0002_signups.sql`) + audit `signup.create`.
- **Màn admin "Đăng ký mới"** (`/dang-ky-moi`): danh sách lead, bấm gọi `tel:`, đổi trạng thái Mới → Đã liên hệ → Đã chốt/Spam (PATCH, role operator/billing_admin/super_admin) + audit.
- Smoke staging: signup 201 + lưu đúng, honeypot vào `spam`, admin list thấy lead. Verify xanh.

## 0.3.2 — 2026-07-10 (PROD infra — chờ DNS)
- Tạo hạ tầng PRODUCTION: D1 `appweb-control` (id `6e119b41…`, đã migrate 31 bảng) + R2 `appweb-control-files` + KV `36649df3…`; điền wrangler.toml (hết REPLACE_ME), APP_VERSION 0.3.1.
- Worker `platform-admin-prod` đã upload + cron chạy; **6 secrets PROD đã đặt** (sinh mới, lưu `.env.production.local` cùng keypair license PROD + mật khẩu bootstrap super_admin; payOS/SePay đang placeholder — [TÍCH HỢP] thay key thật).
- **⛔ BLOCKER gắn domain**: `admin.gpcds.site` (+ `id.gpcds.site`) trả 409/100117 — zone đã có bản ghi DNS tạo tay; token wrangler không có quyền DNS. Việc cần làm TAY: Cloudflare Dashboard → gpcds.site → DNS → xóa bản ghi `admin` + `id` → chạy `npx wrangler triggers deploy -c wrangler.toml`. Sau đó: POST /api/setup (X-Setup-Token) tạo super_admin.
- Pilot KeToan lên prod: CHƯA làm (chờ domain + gộp với kế hoạch hệ sinh thái).

## 0.3.1 — 2026-07-10 (STAGING LIVE)
- **Staging LIVE**: `https://platform-admin-staging.trieu-nt93.workers.dev` — D1 `appweb-control-staging` (31 bảng) + R2 `appweb-control-files-staging` + KV `DISPATCH_MAP_STAGING`; 6 secrets staging riêng (sinh ngẫu nhiên, lưu local `.env.staging.local` — gitignore) + keypair license Ed25519 STAGING riêng.
- `wrangler.staging.toml` viết lại đúng binding thật (`CONTROL_DB`/`FILES`/`DISPATCH_MAP` — bản cũ là template sai `PLATFORM_DB`/`CUSTOMER_DB`); chạy workers.dev, KHÔNG đụng DNS prod; giữ cron dunning giống prod.
- **Fix P0**: PBKDF2 210k vòng → **100k** — runtime Workers PRODUCTION giới hạn cứng 100.000 vòng (`NotSupportedError`), wrangler dev không chặn nên chỉ lộ khi lên staging. Hash cũ vẫn verify (số vòng đọc từ chuỗi lưu). Bù độ mạnh bằng pepper `PASSWORD_SALT`.
- **QA trên staging thật: `test:api` 33/33 PASS** (setup/RBAC/bán mới/webhook payOS idempotent/lệch tiền + manual_hold/terminate gate/executor/license/audit).
- Gotcha vận hành: đặt secret qua `wrangler secret put` bằng pipe PowerShell dính `\r` (CRLF) làm lệch giá trị → dùng `wrangler secret bulk <json>`.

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
