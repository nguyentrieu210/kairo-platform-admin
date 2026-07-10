# BRD — Hub cổng ứng dụng + SSO toàn nhân viên (Kairo Desk)

> Phiên bản: 1.0 — 2026-07-10 · Trạng thái: **ĐÃ DUYỆT Cổng 2 (user, 2026-07-10)** · Skill: `saas-platform` (PHA 2)
> Phạm vi user chốt ở Cổng 1: **B — full desk mọi nhân viên** + **auto-provision** user trong app khi email chưa tồn tại.
> Nguồn kỹ thuật nền: `docs/TECHNICAL_DESIGN.md`, `C:\AppWeb\docs\SAAS_PLATFORM_OPERATIONS.md` §6 (HMAC), platform-kit (`KeToan/packages/platform-kit`).

## 1. Vấn đề (Problem)
- Khách thuê nhiều app (Kế toán, Sản xuất…) nhưng mỗi app một URL, một tài khoản, một lần đăng nhập — nhân viên phải nhớ nhiều mật khẩu, chủ doanh nghiệp không có chỗ nào nhìn thấy "toàn bộ phần mềm của công ty tôi".
- Nút "Mở app" ở Portal hiện mở `base_url` trần — không mang danh tính, ai bấm cũng phải đăng nhập lại.
- Chủ DN không tự quản được nhân viên: muốn thêm/khóa nhân viên hay cấp/thu quyền dùng app phải nhờ vào từng app riêng lẻ.
- Đối thủ (MISA AMIS, ERPNext) đều có "home/desk": 1 đăng nhập → lưới ứng dụng theo quyền. Thiếu cái này thì hệ Kairo trông rời rạc, khó bán bundle.

## 2. Mục tiêu (Goal)
1. **1 đăng nhập duy nhất tại hub** (Customer Portal nâng cấp) cho MỌI nhân viên tenant → thấy lưới tile app được cấp → bấm tile **vào thẳng app, không đăng nhập lại**.
2. Chủ DN (owner) **tự quản nhân viên**: mời, khóa/mở, đặt lại mật khẩu, cấp/thu app — không cần đụng platform admin.
3. SSO **an toàn theo chuẩn**: ticket ký Ed25519, sống ≤120 giây, single-use (consume nguyên tử), bind đúng tenant + app instance; app enforce license/suspend như cũ, không mở lỗ hổng mới.
4. Auto-provision: nhân viên được cấp app mà chưa có tài khoản trong app → app tự tạo user với role an toàn mặc định — chủ DN không phải tạo tay 2 lần.
5. Nền desk này là **mặt tiền chung mọi phân hệ về sau** (roadmap #9): app mới live chỉ cần nhúng platform-kit là tự có SSO.

## 3. Actor & Vai trò

| Actor | Là ai | Phạm vi thấy | Quyền chính |
|---|---|---|---|
| **Owner** (portal_user, `is_owner=1`) | Chủ DN / người ký hợp đồng | Toàn tenant: desk đủ mọi app + hóa đơn/gói/công ty | Quản nhân viên (mời/khóa/reset mật khẩu), cấp/thu app + mức quyền, thanh toán, ticket |
| **Member** (portal_user, `is_owner=0`) | Nhân viên tenant | Desk chỉ gồm app ĐƯỢC CẤP + màn Hỗ trợ | Mở app qua SSO, đổi mật khẩu bản thân, tạo/xem ticket hỗ trợ |
| Platform `super_admin`/`operator` | Vận hành Kairo | Màn tenant detail: tab "Người dùng hub" (read-only) + audit | Chỉ XEM danh sách user hub + grants; KHÔNG tự cấp app thay khách (tôn trọng chủ quyền dữ liệu tenant) |
| Platform `support` | CSKH | Như trên + reset mật khẩu owner (flow cũ) | Không đụng member (member do owner tự quản) |
| App instance (máy) | Worker app của tenant | — | Verify ticket SSO, auto-provision user, tạo session local |

Nguyên tắc: **quản trị nhân sự hub là việc của OWNER**, platform chỉ quan sát + hỗ trợ owner. Enforce toàn bộ ở server.

## 4. Thực thể dữ liệu (Entities & Fields)

### 4.1 CONTROL_DB (platform) — sửa/thêm
- **`portal_users`** (đã có, giữ `UNIQUE(tenant_id,email)` — 1 danh tính/tenant; người làm 2 công ty = 2 tài khoản, login phân giải bằng `tenant_code` như hiện tại). Thêm cột:
  - `invited_by` TEXT NULL (portal_user_id của owner mời)
  - `last_login_at` TEXT NULL
- **`hub_app_grants`** (MỚI — nhân viên nào được app nào):
  - `id` TEXT PK, `tenant_id` NOT NULL, `portal_user_id` NOT NULL, `app_instance_id` NOT NULL
  - `access_level` TEXT CHECK IN (`admin`,`member`) — map sang role trong app khi auto-provision
  - `granted_by` TEXT NOT NULL, `created_at`, `revoked_at` TEXT NULL (soft-revoke, KHÔNG xóa cứng — audit)
  - **UNIQUE partial**: `(portal_user_id, app_instance_id) WHERE revoked_at IS NULL` (chống cấp trùng)
  - Owner KHÔNG cần grant (mặc nhiên thấy mọi app của tenant, access_level=admin)
- **`platform_audit_logs`** (đã có): thêm action mới `hub.member.invite|lock|unlock|reset_password`, `hub.grant.create|revoke`, `hub.sso.launch` (kèm app_instance_id) — bắt buộc `reason` cho lock/revoke.
- **Keypair SSO Ed25519 RIÊNG** (tách khỏi keypair license — key separation): private = Worker secret `SSO_PRIVATE_KEY`, public phát cho app qua kit option `ssoPublicKeyB64`. KHÔNG lưu ticket ở control plane (stateless, chỉ audit log launch).

### 4.2 Kit-side (PLATFORM_DB từng app) — thêm qua migration kit
- **`sso_consumed_jti`**: `jti_hash` TEXT PK (SHA-256), `expires_at` TEXT NOT NULL — **INSERT nguyên tử TRƯỚC khi verify chữ ký** (chống replay, cùng pattern `seen_nonces`); dọn rác `DELETE WHERE expires_at < now` mỗi lần insert.
- `users` app: không đổi schema; auto-provision dùng cột sẵn có (`email`, `full_name`, `status`, `password_hash` = random 32 byte — muốn login thẳng phải reset mật khẩu).

### 4.3 Ticket SSO (định dạng — không phải bảng)
`base64url(payloadJSON) + "." + base64url(Ed25519_sig)` — cùng khuôn license token. Payload:
```json
{
  "jti": "uuid-v4",                  // single-use id
  "iss": "kairo-platform",
  "aud": "<app_key>:<tenant_code>",  // app instance đích — app PHẢI so khớp chính mình
  "tenantCode": "...", "appKey": "...",
  "email": "...", "name": "...",
  "accessLevel": "admin|member",     // từ grant (owner luôn admin)
  "iat": 1234567890, "exp": 1234568010   // exp − iat ≤ 120s
}
```

## 5. Luồng nghiệp vụ (Business Flows)

### F1 — Owner mời nhân viên (chưa có email service → mật khẩu tạm)
1. Owner vào màn "Nhân viên" → "Mời nhân viên": nhập email + tên.
2. BE (portal, owner-only): tạo `portal_users` row (`is_owner=0`, `must_change_password=1`, mật khẩu tạm CSPRNG 12 ký tự) → trả mật khẩu tạm **hiển thị đúng 1 lần** cho owner tự gửi nhân viên (giống seed-owner). `[TÍCH HỢP]` khi có email service: gửi invite-link thay vì hiện mật khẩu.
3. Audit `hub.member.invite`.
4. Nhân viên đăng nhập lần đầu → bắt đổi mật khẩu (`must_change_password` — cơ chế có sẵn).

### F2 — Owner cấp/thu app
1. Màn "Nhân viên" → chọn người → drawer "Cấp ứng dụng": tick app (danh sách `app_instances` của tenant) + mức `admin`/`member`.
2. BE validate: app_instance thuộc đúng tenant, người được cấp thuộc đúng tenant, chưa có grant sống → INSERT grant. Thu hồi = set `revoked_at` + reason. Audit đủ.
3. Thu hồi KHÔNG tự xóa user trong app (dữ liệu nghiệp vụ của khách) — chỉ chặn SSO từ hub; owner muốn khóa hẳn thì khóa trong app.

### F3 — Đăng nhập hub & desk
1. Nhân viên login tại id.gpcds.site (+ alias `hub.kairo.vn`) — email + mật khẩu (+ `tenant_code` nếu trùng email nhiều tenant, flow sẵn có).
2. `GET /api/portal/desk`: owner → mọi app_instance của tenant; member → chỉ app có grant sống. Kèm `deploy_status/health_status` để tile hiện trạng thái (đang chạy/bảo trì/tạm khóa).
3. Member KHÔNG thấy Hóa đơn/Gói/Công ty (ẩn UI **và** chặn 403 ở API — route portal owner-only).

### F4 — Bấm tile → SSO vào app (lõi)
1. FE: `POST /api/portal/sso/launch {app_instance_id}` (session hub).
2. BE kiểm: instance thuộc tenant của session + (owner ‖ grant sống) + instance `deploy_status=healthy`. Fail → 403.
3. BE ký ticket (payload §4.3, exp 120s) → audit `hub.sso.launch` → trả `launch_url = {base_url}/sso#ticket=...` (**fragment** `#`, không phải query `?` — không lọt server log/Referer).
4. FE `window.open(launch_url)`.
5. App FE trang `/sso`: đọc fragment → `POST /api/auth/sso-exchange {ticket}` (xóa fragment khỏi history ngay).
6. App BE (kit, mount dưới `/api/auth` — sẵn trong `ownerBypassPaths`, KHÔNG nằm sau HMAC vì browser gọi):
   a. Parse + kiểm `iss`, `aud` khớp chính mình (appKey+tenantCode từ license đang áp), `|now−iat| ≤ exp` window.
   b. **INSERT nguyên tử `jti_hash` vào `sso_consumed_jti` TRƯỚC verify chữ ký** — trùng → 401 (chống replay).
   c. Verify Ed25519 bằng `ssoPublicKeyB64`. Fail → 401 cùng message chung (không lộ lý do).
   d. Resolve user theo `email` (users app): có → dùng; **chưa có → auto-provision** (F5). User `status != active` → 403 "Tài khoản trong app đã bị khóa".
   e. `createSession()` → set cookie + trả `{token}` → FE `setSession` → điều hướng màn chính. Audit app-side `auth.sso_login` (+ `auth.sso_provision` nếu vừa tạo).
7. License gate của app vẫn chạy NGUYÊN như cũ sau khi có session (suspended = chặn write…). SSO không bypass license.

### F5 — Auto-provision trong app (quyết định Cổng 1)
- Kit gọi callback `resolveOrCreateUser({email, name, accessLevel})` do **app cung cấp** (kit không tự biết bảng role của từng app):
  - KeToan mẫu: `admin` → role `tenant_admin`; `member` → role **thấp nhất** (`accountant_viewer`). App khác tự khai map khi nhúng kit.
  - Tạo user: email, full_name, `password_hash` = random (không dùng được để login thẳng), status `active`, gán role.
- Nguyên tắc an toàn: mức mặc định luôn là role tối thiểu; nâng quyền chi tiết vẫn làm TRONG app (không phá RBAC nội bộ app).

### F6 — Vòng đời & trạng thái tenant
- Tenant `suspended`: desk vẫn hiện tile (mờ + badge "tạm khóa"), SSO launch vẫn cho (owner cần vào trang gia hạn của app) — app tự chặn theo license (bất biến sẵn có). Member bấm tile → vào app thấy màn suspended của app.
- Khóa member (`is_active=0`): chặn login hub tức thì; session hub hiện có bị vô hiệu (kiểm `is_active` mỗi request — sẵn có).
- Terminate tenant: theo quy trình cũ; grants đi theo tenant, không cần xử lý riêng.

## 6. Ma trận quyền (enforce SERVER, không chỉ ẩn UI)

| Hành động | Owner | Member | Platform super_admin/operator | Platform support | Platform viewer |
|---|---|---|---|---|---|
| Xem desk (app của mình) | ✅ mọi app tenant | ✅ chỉ app được cấp | — | — | — |
| SSO launch | ✅ | ✅ (có grant) | ❌ (không mạo danh khách) | ❌ | ❌ |
| Mời/khóa/reset mật khẩu member | ✅ | ❌ | ❌ | ❌ | ❌ |
| Cấp/thu app (grants) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Xem hóa đơn/gói/công ty (portal) | ✅ | ❌ 403 | (màn admin riêng như cũ) | như cũ | như cũ |
| Xem tab "Người dùng hub" (admin) | — | — | ✅ read-only | ✅ read-only | ✅ read-only |
| Reset mật khẩu OWNER | — | — | ✅ (flow ops cũ) | ✅ | ❌ |

**Cơ chế xác thực liên hệ thống:** SSO ticket Ed25519 (keypair RIÊNG, không dùng chung key license) — browser mang ticket; KHÔNG có HMAC ở bước exchange (browser không giữ được secret). HMAC platform→app giữ nguyên cho các lệnh quản trị. Chống double-use: `jti` UNIQUE consume nguyên tử phía app (§4.2, tương đương `payment_webhooks.event_id`).

## 7. Màn hình MVP
1. **Desk** (nâng cấp Overview portal): lưới tile app (icon + tên + trạng thái + nút Mở), banner trạng thái dịch vụ giữ nguyên; owner thấy thêm khối hóa đơn cần trả như cũ.
2. **Nhân viên** (owner-only, màn mới): bảng member (tên/email/trạng thái/lần đăng nhập cuối/số app), nút Mời (dialog → hiện mật khẩu tạm 1 lần), hàng: khóa/mở, reset mật khẩu, drawer "Cấp ứng dụng" (tick app + mức quyền).
3. **App `/sso` callback** (mỗi app, template từ kit): spinner "Đang vào <tên app>…" → lỗi thì thông báo rõ (+nút về /login).
4. **Admin — tab "Người dùng hub"** trong Tenant detail: bảng read-only member + grants + audit gần nhất.

## 8. Ngoài phạm vi (Out of scope đợt này)
- SAML/OIDC federation cho khách enterprise; 2FA/TOTP; passkey.
- 1 danh tính dùng chung nhiều tenant (giữ mô hình 1 tài khoản/tenant).
- SCIM/đồng bộ nhân sự từ app HRMS vào hub; đổi email tài khoản.
- Phân quyền chi tiết theo module TRONG app từ hub (vẫn quản trong app).
- Email service (invite link, thông báo) — `[TÍCH HỢP]` chờ nợ vận hành email; tạm dùng mật khẩu tạm hiển thị 1 lần.
- Gỡ/gộp đăng nhập các app CŨ chưa nhúng platform-kit (chỉ app đã nhúng kit mới SSO được; KeToan làm pilot).

## 9. Ràng buộc đã chốt (Decided)
| Tham số | Giá trị |
|---|---|
| TTL ticket SSO | **120 giây**, single-use (jti consume nguyên tử) |
| Truyền ticket | URL **fragment** `#ticket=`, FE xóa khỏi history ngay khi đọc |
| Chữ ký | Ed25519, **keypair SSO riêng** (private = secret Worker platform; public → kit option `ssoPublicKeyB64`) |
| Auto-provision role | `admin`→role quản trị app; `member`→role thấp nhất; map do app khai khi nhúng kit |
| Mời nhân viên | Mật khẩu tạm CSPRNG hiển thị 1 lần + `must_change_password=1` (chưa có email service) |
| Session hub | Giữ 8h, cookie `pa_portal_sid` như hiện tại |
| Thu hồi grant | Soft (`revoked_at` + reason), không xóa user trong app |
| Pilot | KeToan (đã nhúng kit) → SanXuatNhua ngay sau |
| Audit | Mọi invite/lock/grant/revoke/sso-launch (platform) + sso_login/sso_provision (app) |
