# BRD — PlatformAdmin & Commercial SaaS Platform (AppWeb)

> **Phiên bản:** 0.1 (PHA 2 — chờ duyệt Cổng 2) · **Ngày:** 2026-07-10
> **Nguồn thẩm quyền:** `C:\AppWeb\RULES.md` mục "PlatformAdmin, Billing, Dunning & Tenant Lifecycle — RULE SẮT" (A–O) + `C:\AppWeb\docs\SAAS_PLATFORM_OPERATIONS.md` (data model/HMAC/RBAC). BRD này KHÔNG lặp lại nguyên văn — chỉ chốt nghiệp vụ, tham chiếu mục tương ứng.
> **Quyết định đã chốt ở Cổng 1 (2026-07-10):** ① Workers for Platforms (dispatch namespace) ② payOS chính + SePay đối soát ③ app mới `PlatformAdmin/` ④ **pilot = KeToan chuẩn MISA v0.42** (user chốt: "tái dùng bộ kế toán chuẩn MISA hiện tại").

---

## 1. Vấn đề (Problem)

1. **12 app đã live nhưng KHÔNG có bộ máy bán hàng**: không nơi nào quản tập trung khách/gói/hạn dùng/hóa đơn. Sổ bàn giao (`_BanGiao`) chưa tồn tại — không biết chính thức ai đang dùng gì, trả bao nhiêu, hết hạn khi nào.
2. **Doanh thu rò rỉ**: không dunning, không suspend — khách hết hạn vẫn dùng tiếp vô thời hạn; gia hạn phụ thuộc trí nhớ con người.
3. **Provisioning thủ công hàng giờ/khách**: tạo D1, điền wrangler, deploy, seed owner, gửi bàn giao — mỗi bước đều tay, không lặp lại được, không rollback.
4. **Không license enforcement**: các app không biết khách đang ở gói nào, không giới hạn user/dung lượng/module theo giá tiền → không có lý do để khách nâng gói.
5. **Trần hạ tầng đang tới**: 500 Workers/account (thường) sẽ vỡ ở ~50 khách × 10 app; 250 cron/account vỡ ở ~25 khách nếu cron per-tenant.
6. **SpaGo có route `/api/platform` nhưng lệch chuẩn RULE SẮT** (nonce check-then-act, cửa sổ ±60s, canonical thiếu METHOD/PATH, header sai tên) — nợ kỹ thuật phải chuẩn hóa trước khi nhân rộng.

## 2. Mục tiêu (Goal)

**Kinh doanh:**
- Bán **N app × M khách** theo 3 gói/app, chu kỳ **năm là chính** (trả năm tặng 2 tháng), bundle ≥2 app giảm 20% — lợi thế "hệ 10 app" mà đối thủ đơn lẻ không có.
- **Pilot thương mại = KeToan chuẩn MISA v0.42** — sản phẩm chín nhất (parity MISA, đã audit bảo mật, live), nhân bản mỗi khách 1 instance riêng. Mục tiêu pilot: 3 khách trả phí đầu tiên chạy trên platform.
- 100% hóa đơn có vết; nhắc nợ tự động; quá hạn tự khóa đúng lịch — **0 rò rỉ doanh thu**.
- Provisioning bán tự động ≤ 15 phút/khách (từ "paid" đến email bàn giao).

**Kỹ thuật:**
- 1 app **PlatformAdmin** (control plane, Worker + PLATFORM DB riêng) + 1 **Customer Portal**.
- **WFP dispatch namespace** cho tenant instance mới; suspend/limited enforce **tại dispatch** (chặn ở cửa) + license Ed25519 enforce **trong app** (quota/module).
- Kit chuẩn `platform-kit` (tenant-side): HMAC verify + license verify + license gate — nhúng được vào MỌI app AppWeb, thay bản lệch chuẩn của SpaGo.

**Chỉ tiêu nghiệm thu MVP:** checklist §9 `SAAS_PLATFORM_OPERATIONS.md` đủ 12 mục; kịch bản E2E: tạo khách mới cho KeToan → thu tiền qua VietQR → license áp tự động → hết hạn giả lập → dunning → suspended → thanh toán → tự unsuspend.

## 3. Actor & Vai trò

| Actor | Là ai | Phạm vi thấy | Quyền chính |
|---|---|---|---|
| `super_admin` | Chủ platform (ít người, bật 2FA) | Tất cả | Toàn quyền; terminate (duy nhất); đổi RBAC |
| `operator` | Vận hành kỹ thuật | Tất cả tenant, không sửa tiền | Provision/deploy/migration; suspend/unsuspend + manual_hold (khi được cấp) |
| `billing_admin` | Kế toán/thu tiền | Tenant + toàn bộ tiền | Plan/giá; tạo/void invoice; refund; đối soát payment; KHÔNG reset password tenant |
| `support` | CSKH | Tenant + ticket | Ticket + attachment; reset password tenant (được cấp, có reason) |
| `viewer` | Xem báo cáo | Metadata, KHÔNG attachment | Chỉ đọc |
| `tenant_owner` | Chủ doanh nghiệp khách | Chỉ tenant mình (Portal) | Xem gói/hạn/invoice/usage; thanh toán; tạo ticket; **không bao giờ lockout** |
| `tenant_user` | Nhân viên khách | Trong tenant app | Theo RBAC nội bộ app (ngoài phạm vi BRD này) |
| Hệ thống: `cron` | Control plane cron | — | Sinh invoice, dunning, chuyển lifecycle, backup, health check |
| Hệ thống: `webhook` | payOS/SePay gọi vào | — | Ghi payment (idempotent), trigger applyPaymentSuccess |

Ma trận quyền chi tiết → §6.

## 4. Thực thể dữ liệu (Entities & Fields)

Dùng nguyên **24 bảng** tại `SAAS_PLATFORM_OPERATIONS.md` §2 làm chuẩn. BRD chỉ chốt phần **bổ sung/siết** cho quyết định Cổng 1:

**Bổ sung cột (WFP + payOS):**
- `app_instances` += `dispatch_namespace`, `dispatch_script_name`, `script_tags` (≤8: tenant_id, app_key, plan_key), `runtime_kind` (`wfp` \| `legacy_worker` — 12 app cũ giữ `legacy_worker` tới khi migrate).
- `invoices` += `payment_ref_code` **(UNIQUE)** — mã nội dung CK duy nhất (vd `AW-INV-000123`) để match tiền tự động; `pdf_file_key` (R2).
- `payments` += `provider` (`payos` \| `sepay` \| `manual`), `needs_review` (manual_hold nhận tiền → 1).
- `plans` += `app_key` (gói theo TỪNG app) + bảng mới `pricing_rules` (id, kind=`bundle_discount` \| `annual_bonus`, params_json) — bundle -20% từ app thứ 2, năm tặng 2 tháng.

**Ràng buộc UNIQUE bắt buộc (chống double/spam — RULE SẮT):**
- `payment_webhooks(provider, event_id)` UNIQUE — INSERT là BƯỚC ĐẦU của webhook handler.
- `notification_logs.dedup_key` UNIQUE = `tenant:subscription:current_period_end:milestone` (kèm chu kỳ).
- `invoices.number` UNIQUE, `invoices.payment_ref_code` UNIQUE.
- Tenant-side: `seen_nonces(nonce PRIMARY KEY)` — INSERT nguyên tử trước xử lý.

**Phân định tên tránh nhầm (quan trọng):** mỗi app AppWeb hiện có binding nội bộ tên `PLATFORM_DB` (DB auth riêng của app đó). DB của control plane đặt tên **`appweb-control`** (binding `CONTROL_DB`) — KHÔNG tái dùng chữ "platform" để khỏi lẫn.

**KeToan pilot mapping:** `app_catalog` row đầu tiên = `{key: 'ketoan', name: 'Kế Toán (chuẩn MISA, TT99)', current_version: '0.42.0', repo: 'C:\AppWeb\KeToan', template_ref: 'ketoan-template'}`. Mỗi khách mới = 1 cặp D1 (`ketoan-<slug>-platform`, `ketoan-<slug>-customer`) + 1 user Worker trong namespace + license riêng.

## 5. Luồng nghiệp vụ (Business Flows)

### 5.1 Bán mới (sales-assisted, KHÔNG self-signup)
1. Admin tạo `tenant` + chọn app (KeToan) + plan + chu kỳ → hệ tạo `subscription(status=trialing|pending_payment)` + `invoice(issued)` kèm `payment_ref_code` + VietQR payOS.
2. Gửi khách link thanh toán/QR (email + Portal).
3. Tiền về → webhook (5.2) → `paid` → **provisioning job** (5.3).

### 5.2 Thanh toán — webhook idempotent (RULE F nguyên văn)
Thứ tự CỨNG: verify chữ ký payOS (server-side) → `INSERT payment_webhooks(provider,event_id)` **ĐẦU TIÊN** (UNIQUE lỗi → trả 200, dừng, không credit) → ghi `payments` → match invoice bằng `payment_ref_code` + **đúng số tiền** (lệch → hàng đợi "cần đối soát tay") → `UPDATE invoices SET status='paid' WHERE id=? AND status!='paid'` (credit chỉ khi rowcount=1) → `applyPaymentSuccess()`: gia hạn subscription + ký license mới (Ed25519) + đẩy về `active` từ MỌI state nợ **trừ `manual_hold`** (giữ nguyên RULE: hold nhận tiền → needs_review + ticket high, KHÔNG unsuspend) → audit.
SePay webhook = kênh đối soát: ghi `payments(provider='sepay')` đối chiếu; nếu payOS đã credit cùng ref → chỉ đánh dấu khớp, không credit lần 2 (nhờ guard rowcount).

### 5.3 Provisioning (bán tự động — RULE I, qua Cloudflare REST API từ môi trường riêng)
`paid` → tạo `deploy_jobs(pending)` → script provisioning (chạy ở CI/máy quản trị với account-token, KHÔNG trong Worker khách): tạo 2 D1 → chạy migrations → upload user Worker (bundle KeToan) vào **dispatch namespace** kèm bindings + tags → ghi mapping `hostname → script` vào KV dispatch → seed owner (reset-link 1 lần) → ký + áp license → health check `/api/platform/health` → email bàn giao → `healthy` + audit. **Fail bước nào → rollback sạch** (xóa D1/script/mapping đã tạo), set `rolled_back`.
Subdomain mặc định: `<slug>.gpcds.site` qua wildcard → dispatch Worker (0 API call domain). Domain riêng của khách = Cloudflare for SaaS (phase sau).

### 5.4 Gia hạn + Dunning (cron control plane, mốc theo ngày lịch Asia/Ho_Chi_Minh, idempotent + bù lỡ)
- T-30 (chỉ gói năm), T-7, T-3, T-1: sinh invoice gia hạn (nếu chưa có) + nhắc (email/in-app; Zalo ZNS phase sau). D+1, D+3, D+7: nhắc quá hạn kèm hậu quả.
- Lifecycle tự động theo `due_at`: quá hạn → `past_due` (D+1) → `limited` (D+7, chỉ-đọc) → `suspended` (D+10, dispatch chặn, owner vẫn vào màn gia hạn). Mỗi mốc gửi đúng 1 lần/chu kỳ (dedup_key kèm `current_period_end`).

### 5.5 Suspend / unsuspend / manual_hold
Theo máy trạng thái §3 `SAAS_PLATFORM_OPERATIONS.md` (9 trạng thái) — enforce 2 lớp: **dispatch Worker** đọc trạng thái tenant (KV cache TTL 60s + fallback D1) chặn `suspended/terminated` tại cửa; **license trong app** chặn `limited/readOnly/quota`. Owner whitelist route gia hạn + đổi mật khẩu ở CẢ 2 lớp (bất biến #6).

### 5.6 Đổi gói giữa kỳ
Upgrade: invoice chênh lệch = (đơn giá mới − cũ) × ngày còn lại/ngày kỳ, hiệu lực ngay khi paid. Downgrade: hiệu lực đầu kỳ sau (không hoàn tiền). Không proration theo giây.

### 5.7 Terminate (super_admin-only + gate backup — bất biến #7)
`cancelled` hết kỳ → countdown `terminated_scheduled_at` (mặc định D+30, khách reactivate được) → backup pre_terminate (export D1 → R2, verify size>0) `succeeded` mới cho chuyển `terminated` → xóa user Worker/mapping, GIỮ backup R2 ≥ 90 ngày (`retained_until`) rồi mới purge. App cờ "dữ liệu vĩnh viễn": cấm terminate tự động, 2 người/2FA.

### 5.8 Reset mật khẩu owner tenant
Nguyên văn RULE L / §7: HMAC → tenant tự sinh reset-link 1 lần TTL 30–60', consume nguyên tử, gửi thẳng email owner, control plane không thấy giá trị, cấm log.

### 5.9 Đưa 12 app HIỆN CÓ vào platform (adopt-in-place)
Không migrate ồ ạt. Bước 1: đăng ký cả 12 app vào `app_catalog` + khách hiện hữu vào `tenants/app_instances(runtime_kind='legacy_worker')` — có sổ khách ngay. Bước 2: nhúng `platform-kit` (HMAC+license) vào **KeToan trước** (pilot), SpaGo thứ hai (thay route lệch chuẩn). Bước 3: khách MỚI provision qua WFP namespace; instance cũ chuyển namespace dần khi thuận tiện (không ép).

## 6. Ma trận quyền + cơ chế HMAC (enforce ở SERVER — không chỉ ẩn nút)

**RBAC:** dùng nguyên ma trận §8 `SAAS_PLATFORM_OPERATIONS.md` (5 role × 10 nhóm hành động, kèm chú thích `*`/`**`/`***`). Action nguy hiểm (reset password, terminate, đổi giá, refund, suspend, manual_hold, deploy prod) = confirm + `reason` bắt buộc + `platform_audit_logs`. Deny-by-default.

**HMAC internal API:** dùng nguyên spec §6 `SAAS_PLATFORM_OPERATIONS.md`, không chế biến: header `X-Platform-Tenant/-Timestamp/-Nonce/-Signature(/-Key-Id)`; canonical `METHOD\nPATH\nTENANT\nTIMESTAMP\nNONCE\nhex(SHA256(rawBody))`; cửa sổ 300s; nonce = INSERT UNIQUE nguyên tử trên D1 tenant; verify `crypto.subtle.verify`; transport secret per-tenant rotate 2-khóa; **license ký Ed25519** (private ở control plane, public nhúng trong app; cache license tenant TTL 24h, grace 72h khi control plane down — sau grace fail-closed); rate-limit + allowlist nguồn cho POST nhạy cảm; cấm log secret/nonce/token.

**Bất biến bảo mật:** 10 điều §11 `SAAS_PLATFORM_OPERATIONS.md` áp nguyên văn, là tiêu chí QA PHA 6.

## 7. Màn hình MVP

**PlatformAdmin** (desktop-first, stack RULES.md: shadcn + DataView + Ctrl+K):
1. **Dashboard**: MRR/ARR, số tenant theo trạng thái, sắp hết hạn 30 ngày, quá hạn, provisioning đang chạy, health đỏ — mọi số bấm được.
2. **Khách hàng (tenants)**: DataView + detail (instance/domain/gói/hạn/invoice/lifecycle timeline/nút hành động theo role).
3. **Catalog app** (12 app + version) · 4. **Gói & giá** (plans per app + pricing_rules) · 5. **Subscriptions** · 6. **Hóa đơn** (tạo/void/refund, ghi nhận CK tay, xuất PDF→R2) · 7. **Thanh toán & đối soát** (payOS/SePay, hàng đợi needs_review/lệch tiền) · 8. **Nhắc nợ** (log + lịch sắp gửi) · 9. **Provisioning jobs** (tiến độ từng bước, retry/rollback) · 10. **Tickets** · 11. **Audit log** · 12. **Cài đặt** (khóa Ed25519/HMAC — chỉ metadata, payOS/SePay config, RBAC).

**Customer Portal** (mobile-first, subdomain riêng vd `id.gpcds.site`):
1. Đăng nhập (chuẩn Login RULES). 2. **Tổng quan**: các app đang thuê + trạng thái + hạn + nút vào app. 3. **Hóa đơn**: danh sách + màn thanh toán **VietQR động + mã CK**, tự chuyển "Đã thanh toán" khi webhook về (poll). 4. Gói & nâng cấp (yêu cầu đổi gói → admin duyệt). 5. Usage. 6. Ticket hỗ trợ. 7. Thông tin công ty/MST. Chỉ thấy tenant mình.

**Tenant app (kit nhúng — KeToan pilot):** route `/api/platform/*` chuẩn + màn "Gia hạn dịch vụ" (owner-only, hiện cả khi suspended) + banner license (sắp hết hạn/chỉ-đọc).

## 8. Ngoài phạm vi (Out of Scope — phiên bản này)

- Self-signup/checkout công khai (chỉ sales-assisted; app nội bộ/công an CẤM self-serve — RULE).
- VNPay/MoMo/thẻ quốc tế (phase 2, cần pháp nhân). Hóa đơn điện tử VAT (phase 2 — cân nhắc SePay e-invoice/meInvoice).
- Full-auto tạo hạ tầng từ Worker runtime (bất khả thi — RULE I: bán tự động qua REST API/CI).
- Proration theo giây; multi-currency (chỉ VND INTEGER); Zalo ZNS/SMS (phase 2, email/in-app trước).
- Migrate ép 12 instance cũ vào WFP (adopt dần — 5.9); domain riêng khách (Cloudflare for SaaS, phase 2).
- Nghiệp vụ bên trong tenant app (app-factory lo).

## 9. Ràng buộc đã chốt (Decided)

| # | Quyết định | Giá trị |
|---|---|---|
| 1 | Runtime tenant mới | WFP dispatch namespace `appweb-tenants` ($25/th chấp nhận); 12 app cũ = `legacy_worker` adopt dần |
| 2 | Cổng thanh toán | payOS chính (VietQR động + webhook chữ ký) + SePay đối soát; manual bank luôn hỗ trợ |
| 3 | Giá 3 gói/app | 149k / 299k / 499k đ/tháng (niêm yết); bán theo NĂM tặng 2 tháng; bundle −20% từ app thứ 2; trial 14 ngày |
| 4 | Dunning | T-30(năm)/T-7/T-3/T-1 + D+1/D+3/D+7; `past_due` D+1 → `limited` D+7 → `suspended` D+10; mốc theo ngày lịch **Asia/Ho_Chi_Minh** |
| 5 | Terminate | Thủ công super_admin, sớm nhất D+30 sau cancel, backup verified trước, giữ backup ≥90 ngày |
| 6 | Pilot | **KeToan chuẩn MISA v0.42** (chốt 2026-07-10) → SpaGo thứ 2 (sửa route lệch chuẩn) |
| 7 | Tên DB control plane | `appweb-control` (binding `CONTROL_DB`) — tránh lẫn `PLATFORM_DB` nội bộ từng app |
| 8 | Cron | Gom hết về control plane (1–2 cron), không per-tenant (trần 250/account) |
| 9 | HMAC/License | Nguyên văn §6 + §11 SAAS_PLATFORM_OPERATIONS.md (Ed25519 license, nonce atomic, 300s, 2-khóa rotation) |
| 10 | Tiền | INTEGER đồng VND, không float (đồng bộ chuẩn KeToan) |
