# TECHNICAL DESIGN — Hub cổng ứng dụng + SSO (Kairo Desk)

> Phiên bản: 1.0 — 2026-07-10 · Trạng thái: **ĐÃ DUYỆT Cổng 3+4 (user, 2026-07-10) — build xong, QA local 51/51 + 15/15** · BRD: `docs/BRD_HUB_SSO.md` (đã duyệt Cổng 2)
> Nguyên tắc kế thừa: bám pattern ĐANG CHẠY THẬT — license Ed25519 (`verify-license.ts`), nonce nguyên tử (`verify-hmac.ts`), reset-token one-time (`routes-platform.ts`), session (`lib/session.ts` 2 đầu).

## 1. Data model

### 1.1 CONTROL_DB — migration `migrations/control/0004_hub_sso.sql`
```sql
-- Nhân viên hub: bổ sung vết mời + lần đăng nhập cuối
ALTER TABLE portal_users ADD COLUMN invited_by TEXT;          -- portal_user_id owner mời
ALTER TABLE portal_users ADD COLUMN last_login_at TEXT;       -- cập nhật mỗi login OK

-- Nhân viên nào được cấp app nào
CREATE TABLE IF NOT EXISTS hub_app_grants (
  id              TEXT PRIMARY KEY,                            -- hag_<uuid>
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  portal_user_id  TEXT NOT NULL REFERENCES portal_users(id),
  app_instance_id TEXT NOT NULL REFERENCES app_instances(id),
  access_level    TEXT NOT NULL CHECK (access_level IN ('admin','member')),
  granted_by      TEXT NOT NULL,                               -- portal_user_id owner
  created_at      TEXT NOT NULL,
  revoked_at      TEXT,                                        -- soft revoke
  revoke_reason   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hub_grants_live
  ON hub_app_grants (portal_user_id, app_instance_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_hub_grants_tenant ON hub_app_grants (tenant_id);
```
Không bảng ticket ở control plane — ticket stateless (ký rồi quên), chống replay nằm PHÍA APP.

### 1.2 Kit-side — thêm vào `packages/platform-kit/migrations/kit.sql`
```sql
CREATE TABLE IF NOT EXISTS sso_consumed_jti (
  jti_hash   TEXT PRIMARY KEY,   -- SHA-256(jti) hex
  expires_at TEXT NOT NULL
);
```
Dọn rác: mỗi lần exchange chạy `DELETE FROM sso_consumed_jti WHERE expires_at < ?now` trước INSERT (bảng luôn nhỏ: TTL 120s).

## 2. Khóa & ticket

### 2.1 Keypair SSO Ed25519 RIÊNG (tách key license)
- Sinh bằng script sẵn có kiểu license (`crypto.subtle.generateKey Ed25519` → private PKCS8 b64, public SPKI b64).
- Private: Worker secret **`SSO_PRIVATE_KEY`** (platform-admin prod/staging riêng biệt; lưu `.env.production.local`/`.env.staging.local` như keypair license).
- Public: hằng số trong app — file mới `<app>/src/worker/lib/sso-key.ts` (`SSO_PUBLIC_KEY`), truyền vào kit qua option `ssoPublicKeyB64`. Nhúng cứng như `license-key.ts` (không fetch runtime — fail-closed, không phụ thuộc mạng).
- **Rotation (thiết kế sẵn, chưa làm tự động):** kit option nhận `ssoPublicKeysB64: string[]` — verify thử lần lượt (tối đa 2 key: current/previous, giống HMAC current/previous). Xoay = phát key mới vào app (deploy) → đổi secret platform → gỡ key cũ kỳ deploy sau.

### 2.2 Ticket
`base64url(utf8(payloadJSON)) + "." + base64url(sig)` — sig = Ed25519 trên **đúng chuỗi base64url của payload** (cùng khuôn license token, tái dùng codepath verify).

Payload (đủ, không thêm bớt):
```json
{
  "v": 1,
  "jti": "<uuid v4>",
  "iss": "kairo-platform",
  "aud": "<app_key>:<tenant_code>",
  "tenantCode": "...", "appKey": "...",
  "email": "...", "name": "...",
  "accessLevel": "admin" | "member",
  "iat": <unix s>, "exp": <unix s>   // exp = iat + 120
}
```

## 3. API — platform (Hono, `src/worker/routes/portal.ts` + module mới `portal-hub.ts`)

Tất cả sau `portalAuth` (scope cứng tenant từ session). `requireOwner` = middleware mới: `portal_user.is_owner=1` else 403 `FORBIDDEN`.

| # | Method | Path | Quyền | Việc |
|---|---|---|---|---|
| 1 | GET | `/api/portal/desk` | mọi user hub | Owner: mọi `app_instances` tenant; member: JOIN `hub_app_grants` sống. Trả `{id, app_key, name, base_url, deploy_status, health_status, version, access_level}` |
| 2 | POST | `/api/portal/sso/launch` | mọi user hub | Body `{app_instance_id}`. Kiểm: instance thuộc tenant + (owner ‖ grant sống) + `deploy_status='healthy'`. Ký ticket (owner→`admin`, member→`access_level` của grant) → audit `hub.sso.launch` → `{launch_url: base_url + "/sso#ticket=" + ticket}` |
| 3 | GET | `/api/portal/members` | owner | List member tenant (`is_owner=0` + owner chính nó để tham chiếu): id, email, name, is_active, must_change_password, last_login_at, COUNT grants sống |
| 4 | POST | `/api/portal/members` | owner | `{email, name}` — zod email; trùng `(tenant_id,email)` → 409. Tạo `is_owner=0`, `must_change_password=1`, temp password CSPRNG 12 ký tự → trả `{temp_password}` MỘT LẦN. Audit `hub.member.invite` |
| 5 | POST | `/api/portal/members/:id/lock` | owner | `{reason}` bắt buộc → `is_active=0` + xóa portal_sessions của user đó. Không tự khóa chính mình. Audit |
| 6 | POST | `/api/portal/members/:id/unlock` | owner | `is_active=1`. Audit |
| 7 | POST | `/api/portal/members/:id/reset-password` | owner | Temp password mới + `must_change_password=1` + xóa sessions → `{temp_password}`. Audit |
| 8 | GET | `/api/portal/members/:id/grants` | owner | Grants sống + đã thu hồi (lịch sử) |
| 9 | POST | `/api/portal/members/:id/grants` | owner | `{app_instance_id, access_level}` — instance thuộc tenant; UNIQUE partial chặn trùng (bắt lỗi → 409). Audit `hub.grant.create` |
| 10 | POST | `/api/portal/members/:id/grants/:grantId/revoke` | owner | `{reason}` bắt buộc → set `revoked_at`. Audit `hub.grant.revoke` |
| 11 | GET | `/api/admin/tenants/:id/hub-users` | admin viewer+ | Read-only: members + grants (màn Tenant detail tab mới) |

Mọi input qua zod; member gọi 3–10 → 403 từ `requireOwner` (test bắt buộc). `:id` luôn kiểm `tenant_id` khớp session (chống IDOR xuyên tenant).

## 4. API — app/kit (browser gọi, KHÔNG HMAC)

### 4.1 `POST /api/auth/sso-exchange` — kit export `createSsoExchangeRoute(opts)`
Mount vào app dưới `/api/auth` (đã nằm `ownerBypassPaths` → không bị license-gate chặn khi suspended; license vẫn enforce SAU khi có session như mọi request khác).

Thứ tự cứng (fail nào cũng 401 message chung "Phiên đăng nhập không hợp lệ hoặc đã hết hạn.", trừ bước g):
```
a. Parse "p.s" → payload JSON; thiếu trường/v!==1 → 401
b. iss === "kairo-platform"; aud === `${appKey}:${tenantCode}` lấy từ license ĐANG áp
   (license missing → 401 fail-closed)
c. now ≤ exp; exp − iat ≤ 120; iat ≤ now + 30 (skew 30s)
d. DELETE jti hết hạn; INSERT sso_consumed_jti(jti_hash, exp) — conflict → 401 (replay)
   [INSERT TRƯỚC verify — đồng nhất pattern seen_nonces]
e. crypto.subtle.verify Ed25519 với từng key trong ssoPublicKeysB64 → fail hết → 401
f. user = opts.resolveOrCreateUser({email, name, accessLevel})
   — app tự lo: tìm theo email (users.email UNIQUE); chưa có → tạo
     (password_hash = random 32B, status active, role map: admin→role quản trị,
      member→role THẤP NHẤT — KeToan: tenant_admin / accountant_viewer)
g. user.status !== 'active' → 403 "Tài khoản trong ứng dụng đã bị khóa."
h. createSession(db, user.id) → set cookie (kt_sid...) + trả {token, user{id,email,name}}
i. Audit app: auth.sso_login (+ auth.sso_provision nếu vừa tạo)
```

`PlatformKitSsoOptions` (thêm vào kit): `{ getPlatformDb, ssoPublicKeysB64: string[], resolveOrCreateUser, createSession, setSessionCookie, audit? }` — kit generic, app cắm phần riêng.

### 4.2 FE app — trang `/sso` (template kit, copy vào app như DatLaiMatKhauPage)
1. Đọc `location.hash` → ticket; `history.replaceState` xóa fragment NGAY.
2. Không ticket → redirect `/login`.
3. `POST /api/auth/sso-exchange {ticket}` → OK: `setSession(token,...)` → navigate màn chính. Lỗi: thông báo + nút "Đăng nhập thường" → `/login`.
4. Trang không render gì nhạy cảm — chỉ spinner + error state.

## 5. FE hub (PlatformAdmin `src/frontend/portal/`)
- **Desk**: nâng `OverviewScreen` — tile grid (icon app_key, tên, badge trạng thái, nút Mở). "Mở" gọi launch → `window.open(launch_url, "_blank", "noopener")`. Member: ẩn khối hóa đơn (data đã 403 từ BE). Route nav: member chỉ thấy Desk + Hỗ trợ + Công ty(chỉ đổi mật khẩu).
- **MembersScreen** (mới, owner-only): bảng + dialog Mời (hiện temp password 1 lần, nút copy, cảnh báo "không hiển thị lại") + row actions (khóa/mở/reset — dialog reason) + drawer Cấp ứng dụng (checkbox app + radio mức quyền).
- **Admin**: `TenantDetailScreen` thêm tab "Người dùng hub" (read-only DataView).
- Alias domain `hub.kairo.vn`: thêm custom domain vào worker + FE nhận host này như id.gpcds.site (PORTAL_HOST thành danh sách). Làm CUỐI, sau khi QA (đụng DNS).

## 6. Lifecycle × SSO (PHA 4)

| Trạng thái tenant | Desk | SSO launch | Trong app |
|---|---|---|---|
| trial/active | bình thường | ✅ | bình thường |
| past_due/grace | banner nhắc (sẵn có) | ✅ | bình thường |
| limited | tile badge "chỉ đọc" | ✅ | license readOnly chặn write (sẵn có) |
| suspended | tile mờ + badge "tạm khóa" | ✅ (để owner vào /gia-han) | license suspended chặn (sẵn có) |
| cancelled/terminated | tile ẩn (instance gỡ) | ❌ 403 | — |
| member bị khóa hub | không login được hub | ❌ (session đã xóa) | user trong app KHÔNG tự khóa (chủ quyền app) |
| grant bị thu hồi | tile biến mất | ❌ 403 | user trong app còn nguyên (BRD F2.3) |

Provisioning app mới (executor): sau `healthy`, owner mặc nhiên thấy tile (không cần grant). Không đổi flow billing/webhook nào.

## 7. Bảo mật — threat model tóm tắt
| Mối đe dọa | Chặn bằng |
|---|---|
| Replay ticket | jti single-use INSERT nguyên tử + TTL 120s |
| Ticket lộ qua log/Referer | fragment `#`, FE xóa history ngay, TTL ngắn |
| Ticket app A dùng cho app B / tenant khác | `aud = appKey:tenantCode` so với license đang áp |
| Giả mạo ticket | Ed25519, private chỉ ở Worker platform (secret), fail-closed khi thiếu license/key |
| Member tự nâng quyền | accessLevel do SERVER platform ký từ grant; member không sửa được; API grants owner-only + zod |
| IDOR xuyên tenant | mọi route portal scope `tenant_id` session; `:id` kiểm khớp tenant |
| Spam launch | rate-limit `sso/launch` 30 lượt/5 phút/user (pattern rate-limit signup sẵn có) |
| Temp password lộ | hiện 1 lần, must_change_password, audit invite/reset |
| Open redirect | không có tham số redirect — launch_url build từ `base_url` DB, callback về màn chính cố định |

## 8. Rollout (PHA 5–7 dự kiến)
1. **Platform**: migration 0004 (local→staging→prod, backup trước) + routes portal-hub + FE Desk/Members + keypair SSO staging/prod (sinh mới, lưu .env local) + secret `SSO_PRIVATE_KEY`.
2. **Kit** bump: bảng jti + `createSsoExchangeRoute` + template trang /sso + README map role.
3. **KeToan pilot** (nhánh riêng như platform-kit cũ): nhúng route + sso-key.ts + trang /sso + `resolveOrCreateUser` (tenant_admin/accountant_viewer); deploy demo.gpcds.site test E2E.
4. **QA chặn** (PHA 6): unit ticket verify (aud sai/exp/skew/replay/chữ ký sai) + API test phân quyền (member gọi API owner → 403; IDOR tenant khác → 403) + E2E: mời member → cấp app → login hub → bấm tile → vào KeToan đúng role thấp nhất → thu hồi → 403; replay ticket → 401; suspended vẫn vào được màn gia hạn.
5. **SanXuatNhua** nhúng sau khi pilot xanh. Alias hub.kairo.vn cuối cùng.
6. Docs: SAAS_PLATFORM_OPERATIONS.md thêm §Hub/SSO, changelog 2 repo, cập nhật roadmap #9.
