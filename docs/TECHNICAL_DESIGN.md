# Technical Design — PlatformAdmin (control plane AppWeb)

> **Phiên bản:** 0.2 (Cổng 3+4 ĐÃ DUYỆT 2026-07-10 — đang build PHA 5) · **BRD:** `docs/BRD.md`
> Bám RULE SẮT A–O + `SAAS_PLATFORM_OPERATIONS.md` §2/§6/§8/§11. Tiền = INTEGER đồng VND. Thời gian = **TEXT ISO UTC 'YYYY-MM-DDTHH:MM:SSZ'** (đổi từ unix giây khi build — tái dùng lib time/session đã audit của KeToan; so sánh chuỗi ISO = so sánh thời gian trên SQLite), mốc nghiệp vụ cắt theo ngày lịch Asia/Ho_Chi_Minh.

---

# PHẦN A — THIẾT KẾ (PHA 3)

## A1. Kiến trúc triển khai

```
                        ┌──────────────────────────────────────────┐
 admin.gpcds.site  ───► │  Worker platform-admin-prod (control)     │──► D1 appweb-control (CONTROL_DB)
 id.gpcds.site     ───► │  /api/admin/* · /api/portal/* · /api/     │──► R2 appweb-control-files (PDF hóa đơn,
 (Portal cùng Worker)   │  webhooks/{payos,sepay} · cron dunning    │      backup export, attachment ticket)
                        └───────────────┬──────────────────────────┘
                     HMAC X-Platform-* (outbound, ký per-tenant)
                                        │
 *.gpcds.site (khách WFP) ─► Worker appweb-dispatch ─► KV DISPATCH_MAP ─► env.TENANTS.get(script)
                                        │                                   (dispatch namespace appweb-tenants)
                              tenant status check tại cửa                 mỗi khách: user Worker + 2 D1 + license
 ketoan.gpcds.site (12 app cũ) ─► Worker riêng như hiện tại (legacy_worker, adopt dần)
```
- **3 Worker mới**: `platform-admin-prod` (control plane + Portal), `appweb-dispatch` (cửa ngõ WFP), user Workers trong namespace `appweb-tenants` (mỗi khách/app 1 script, tên `t-<tenant>-<app>`, tags: tenant, app, plan).
- **Provisioning executor** KHÔNG chạy trong Worker: `PlatformAdmin/scripts/provision.mjs` (Node, chạy tay/CI) cầm `CLOUDFLARE_API_TOKEN` account-level, đọc job từ CONTROL_DB qua API admin (hoặc wrangler d1 execute), thực thi rồi báo tiến độ về control plane. RULE I: token account-level không bao giờ nằm trong Worker phục vụ khách.

## A2. Schema CONTROL_DB (D1 `appweb-control`) — 30 bảng

Quy ước chung: `id TEXT PRIMARY KEY` (nanoid), `created_at/updated_at INTEGER NOT NULL` (unix giây). FK bật `PRAGMA foreign_keys` mức logic (D1 không enforce xuyên câu lệnh — app tự đảm bảo).

### Nhóm 1 — Auth control plane & Portal (4)
| Bảng | Cột & ràng buộc |
|---|---|
| `platform_users` | id, email **UNIQUE**, name, password_hash (PBKDF2-SHA256 ≥210k vòng — chuẩn KeToan v0.42), role CHECK IN (super_admin,operator,billing_admin,support,viewer), is_active INT DEFAULT 1, must_change_password INT, last_login_at |
| `platform_sessions` | id, user_id, token_hash **UNIQUE** (SHA-256 của token — không lưu token thô), expires_at, ip, user_agent |
| `portal_users` | id, tenant_id, email, name, password_hash, is_owner INT, must_change_password INT, is_active INT, **UNIQUE(tenant_id, email)** |
| `portal_sessions` | id, portal_user_id, token_hash **UNIQUE**, expires_at, ip, user_agent |

### Nhóm 2 — Tenant & hạ tầng (6)
| Bảng | Cột & ràng buộc |
|---|---|
| `tenants` | id, code **UNIQUE** (slug), name, contact_email, contact_phone, tax_code, status CHECK IN (trial,active,past_due,grace,limited,suspended,cancelled,terminated,manual_hold), pre_hold_status, suspend_reason (`overdue`\|`operational`), terminated_scheduled_at, retained_until, data_permanent INT DEFAULT 0 (app cư dân/công an — chặn terminate tự động), notes |
| `app_catalog` | id, key **UNIQUE** (ketoan, spago…), name, description, repo, current_version, template_ref (tên bundle trong R2/CI), is_active |
| `app_instances` | id, tenant_id, app_key, runtime_kind CHECK IN (wfp,legacy_worker), worker_name, dispatch_namespace, dispatch_script_name, script_tags, version, deploy_status CHECK IN (pending,provisioning,deployed,healthy,failed,rolled_back), health_status, healthy_at, customer_db_id, app_platform_db_id, r2_prefix, base_url, **UNIQUE(tenant_id, app_key)** |
| `tenant_domains` | id, tenant_id, app_instance_id, domain **UNIQUE**, is_primary INT, verified_at |
| `tenant_resources` | id, tenant_id, kind CHECK IN (d1,r2,kv,secret,domain,worker), identifier, meta_json — sổ tài nguyên để rollback/terminate dọn đúng |
| `tenant_hmac_keys` | id, tenant_id, app_instance_id, key_id, secret (⚠ chỉ đọc bởi module ký outbound; KHÔNG bao giờ trả ra API/log), status CHECK IN (current,previous,retired), rotated_at, **UNIQUE(app_instance_id, key_id)** |

### Nhóm 3 — Gói & bán hàng (4)
| Bảng | Cột & ràng buộc |
|---|---|
| `plans` | id, app_key, key (basic,pro,premium), name, price_month INTEGER (149000/299000/499000 seed), currency DEFAULT 'VND', trial_days INT DEFAULT 14, is_active, sort, **UNIQUE(app_key, key)** |
| `plan_features` | id, plan_id, feature_key (maxUsers, maxStorageMb, enabledModules…), value_json, **UNIQUE(plan_id, feature_key)** |
| `pricing_rules` | id, kind CHECK IN (bundle_discount,annual_bonus), params_json (`{"pct":20,"fromNthApp":2}` / `{"payMonths":12,"getMonths":14}`), is_active |
| `subscriptions` | id, tenant_id, app_instance_id, plan_id, status CHECK IN (trialing,pending_payment,active,past_due,cancelled,expired), billing_period CHECK IN (month,year), current_period_start, current_period_end, cancel_at_period_end INT, trial_end |

### Nhóm 4 — Tiền (4)
| Bảng | Cột & ràng buộc |
|---|---|
| `invoices` | id, tenant_id, subscription_id, number **UNIQUE** (`AW-INV-{seq:06}`), status CHECK IN (draft,issued,paid,overdue,void,refunded), amount INTEGER, currency, payment_ref_code **UNIQUE** (`AW{seq}` — nội dung CK, ngắn để khách gõ đúng), pdf_file_key, issued_at, due_at, paid_at |
| `invoice_items` | id, invoice_id, description, qty, unit_amount INTEGER, amount INTEGER, meta_json (app_key/plan/kỳ/prorate) |
| `payments` | id, tenant_id, invoice_id NULL (chưa match), provider CHECK IN (payos,sepay,manual), method CHECK IN (gateway,bank_transfer), status CHECK IN (pending,succeeded,failed,refunded), amount INTEGER, currency, gateway_ref, needs_review INT DEFAULT 0, matched_by (auto\|actor id), paid_at |
| `payment_webhooks` | id, provider, event_id, payload_json, status CHECK IN (received,processed,ignored,error), error_msg, processed_at, **UNIQUE(provider, event_id)** ← INSERT bảng này là BƯỚC ĐẦU handler |

### Nhóm 5 — License & usage (2)
| Bảng | Cột & ràng buộc |
|---|---|
| `tenant_licenses` | id, tenant_id, app_instance_id, features_json, issued_at, expires_at, signature (Ed25519 base64url), key_version INT, delivered_at (apply-license OK), status CHECK IN (active,superseded) |
| `tenant_usage_snapshots` | id, tenant_id, app_instance_id, captured_at, users_count, storage_mb, records_count, extra_json |

### Nhóm 6 — Lifecycle & vận hành (5)
| Bảng | Cột & ràng buộc |
|---|---|
| `tenant_lifecycle_events` | id, tenant_id, from_status, to_status, reason, actor (user id \| `cron` \| `webhook`), created_at |
| `deploy_jobs` | id, tenant_id, app_key, kind CHECK IN (provision,deploy,rollback,terminate_cleanup), target_version, status CHECK IN (pending,running,succeeded,failed,rolled_back), current_step, steps_json (mảng `{step,status,at,error}` — resume được), started_at, finished_at, error_msg |
| `migration_runs` | id, tenant_id, app_instance_id, migration_name, status CHECK IN (pending,applied,failed,rolled_back), applied_at, **UNIQUE(app_instance_id, migration_name)** |
| `backup_jobs` | id, tenant_id, app_instance_id, kind CHECK IN (manual,scheduled,pre_migration,pre_terminate), status CHECK IN (pending,running,succeeded,failed), file_key, size_bytes, retained_until, finished_at |
| `health_checks` | id, app_instance_id, checked_at, ok INT, http_status, latency_ms, version, error — cron ghi, giữ 30 ngày |

### Nhóm 7 — Support & notify & audit (5)
| Bảng | Cột & ràng buộc |
|---|---|
| `support_tickets` | id, tenant_id, app_instance_id, subject, status CHECK IN (open,pending,resolved,closed), priority CHECK IN (low,normal,high,urgent), assignee, created_by, created_by_type CHECK IN (customer,staff,system) |
| `ticket_messages` | id, ticket_id, author, author_type CHECK IN (customer,staff), body, internal INT DEFAULT 0 |
| `ticket_attachments` | id, ticket_id, message_id, file_key, name, size, content_type — tải qua URL R2 ký ngắn hạn theo role, audit mọi lượt |
| `notification_logs` | id, tenant_id, channel CHECK IN (email,in_app), event_key, dedup_key **UNIQUE**, payload_json, status CHECK IN (queued,sent,failed), sent_at |
| `platform_audit_logs` | id, actor, actor_role, action, tenant_id, target, reason, ip, user_agent, meta_json (CẤM secret/token/mật khẩu tạm), created_at — **append-only, không API sửa/xóa** |

**KV `DISPATCH_MAP`** (bind vào `appweb-dispatch`): key `host:<hostname>` → `{script, tenantId, appKey, status}` — control plane ghi khi provisioning/lifecycle đổi; TTL không đặt (ghi đè chủ động), dispatch cache thêm in-memory 60s. KV eventual-consistent chỉ dùng cho ROUTING + chặn thô; chặn chính xác (limited/readOnly) do license trong app đảm nhiệm — đúng phân lớp, không dùng KV làm nguồn sự thật.

## A3. HMAC + License (chốt spec thi công — nguyên văn §6, cụ thể hóa)

**Outbound control-plane → tenant** (7 endpoint RULE C):
- Header: `X-Platform-Tenant` (tenant code), `X-Platform-Timestamp` (unix giây), `X-Platform-Nonce` (hex 32 ký tự từ `crypto.getRandomValues` 16 byte), `X-Platform-Signature`, `X-Platform-Key-Id`.
- `canonical = METHOD + "\n" + PATH + "\n" + tenant + "\n" + timestamp + "\n" + nonce + "\n" + hex(SHA256(rawBody))` (body rỗng → SHA256("")).
- `signature = hex(HMAC_SHA256(secret_theo_key_id, canonical))`. Secret lấy từ `tenant_hmac_keys` (status=current khi ký; tenant verify chấp nhận current+previous trong cửa sổ rotate 48h).

**Tenant-side (trong `platform-kit`) — thứ tự verify CỨNG:** đủ header → `|now−ts| ≤ 300` → `INSERT INTO seen_nonces(nonce, tenant, expires_at) VALUES (?,?,ts+300)` **TRƯỚC khi xử lý** (lỗi UNIQUE/PK → 401 replay) → `crypto.subtle.verify("HMAC", key, sigBytes, canonicalBytes)` → xử lý; action nhạy cảm ghi audit tenant. Cron tenant dọn `seen_nonces` hết hạn. **Không log** signature/secret/nonce.

**License Ed25519:**
- Payload JSON: `{v:1, tenantCode, appKey, planKey, features:{maxUsers, maxStorageMb, enabledModules[], enabledFeatures[]}, readOnly, suspended, maintenanceMode, issuedAt, expiresAt}`.
- Chuỗi license = `base64url(payload) + "." + base64url(Ed25519_sign(private, payloadBytes))`. Private key = Worker Secret `LICENSE_PRIVATE_KEY` (PKCS8) CHỈ ở platform-admin Worker; public key nhúng cứng trong `platform-kit` của app.
- Tenant verify bằng `crypto.subtle.verify("Ed25519")`, cache bản đã verify trong DB app + kiểm `issuedAt ≤ now ≤ expiresAt`; **grace 72h** nếu không fetch được bản mới khi hết TTL cache 24h, sau grace → coi như hết hạn (fail-closed).
- Đổi trạng thái/gói → control plane ký license MỚI + gọi `apply-license`; bản cũ set `superseded`.

## A4. API endpoints (RBAC enforce SERVER từng route)

**`/api/admin/*`** — session platform_users; guard `requireRole(...)` theo ma trận §8:
| Nhóm | Endpoints | Role tối thiểu |
|---|---|---|
| Auth | POST login/logout · GET me | — |
| Tenants | GET list/:id · POST · PATCH · POST :id/suspend \| unsuspend \| hold \| unhold \| schedule-terminate \| terminate | xem: viewer · suspend/hold: operator* · terminate: super_admin |
| Catalog | GET/POST/PATCH app-catalog | operator |
| Plans | GET · POST/PATCH plans, plan-features, pricing-rules | xem: viewer · sửa: billing_admin |
| Subs | GET · POST (bán mới) · PATCH (đổi gói → sinh invoice chênh) · POST :id/cancel | billing_admin |
| Invoices | GET · POST · POST :id/issue \| void \| refund · POST :id/manual-payment (ghi CK tay) · GET :id/pdf | billing_admin (viewer đọc) |
| Payments | GET (lọc needs_review/unmatched) · POST :id/match (gán invoice) · POST :id/mark-refunded | billing_admin |
| Dunning | GET log · GET preview (mốc sắp gửi) · POST run (chạy tay 1 lượt cron) | operator |
| Provisioning | GET jobs/:id · POST jobs (tạo lệnh) · POST :id/retry \| rollback · **POST /api/admin/jobs/:id/report** (executor báo tiến độ — auth bằng `PROVISIONER_TOKEN` secret riêng, không phải session) | operator |
| Ops | GET usage · GET health · POST instances/:id/check-health · POST backups · POST licenses/:id/resign · POST tenants/:id/reset-owner-password (reason bắt buộc) | operator / reset-pw: support*+super_admin |
| Tickets | CRUD + reply + attachment (URL ký theo role) | support |
| Audit | GET (read-only) | viewer |
| Settings | GET/PATCH cấu hình payOS/SePay (chỉ metadata, secret qua wrangler secret) · POST hmac-keys/:instance/rotate | super_admin |

**`/api/portal/*`** — session portal_users, scope cứng `tenant_id` của session (mọi query `WHERE tenant_id=?`):
GET overview · GET invoices/:id · **POST invoices/:id/pay-intent** (tạo payOS payment-link/QR động, trả về QR + mã CK) · GET invoices/:id/status (poll sau khi quét QR) · GET usage · POST plan-change-request (tạo ticket cho billing_admin) · CRUD tickets của mình · GET/PATCH company-info · POST auth login/logout/change-password.

**`/api/webhooks/payos` · `/api/webhooks/sepay`** — không session; verify chữ ký provider + xử lý idempotent (Phần B1). **`GET /api/health`** — public: version + trạng thái CONTROL_DB/R2/KV.

**Trang Portal khi suspended:** dispatch trả trang "hết hạn" render link `id.gpcds.site` — owner luôn còn đường thanh toán (bất biến #6).

## A5. Secrets & config

| Nơi | Secret |
|---|---|
| platform-admin Worker | `LICENSE_PRIVATE_KEY` (Ed25519 PKCS8) · `PAYOS_CLIENT_ID/API_KEY/CHECKSUM_KEY` · `SEPAY_WEBHOOK_APIKEY` · `SESSION_PEPPER` · `PROVISIONER_TOKEN` · `SETUP_TOKEN` |
| appweb-dispatch Worker | không secret (chỉ KV + namespace binding) |
| tenant Worker (per khách) | `PLATFORM_HMAC_SECRET_CURRENT/_PREVIOUS` (per-tenant, executor đặt lúc provision) — public key license nằm trong code kit, không phải secret |
| Executor (local/CI) | `CLOUDFLARE_API_TOKEN` (account-level) + `PROVISIONER_TOKEN` — file `.env` ngoài git |

---

# PHẦN B — FLOW CHI TIẾT (PHA 4)

## B1. Webhook thanh toán — trình tự + mọi nhánh fail

```
POST /api/webhooks/payos
 1. Verify chữ ký payOS (checksum key, server-side)          sai → 401, KHÔNG ghi gì
 2. INSERT payment_webhooks(provider,event_id,'received')     UNIQUE lỗi → trả 200 {đã xử lý}, DỪNG
 3. Parse: amount, ref_code (orderCode payOS = payment_ref_code), gateway_ref
 4. Tìm invoice WHERE payment_ref_code=? AND status IN (issued, overdue)
    4a. KHÔNG thấy       → payments(status=succeeded, invoice_id=NULL, needs_review=1) + ticket normal "tiền không khớp" → 200
    4b. Thấy, LỆCH tiền  → payments(needs_review=1, invoice_id=?) KHÔNG credit + ticket high → 200
    4c. Khớp → 5
 5. INSERT payments(succeeded)
 6. UPDATE invoices SET status='paid', paid_at=? WHERE id=? AND status!='paid'
    rowcount=0 (đã paid trước — race 2 webhook) → đánh dấu payment trùng needs_review, DỪNG, 200
 7. tenant.status='manual_hold'? → payments.needs_review=1 + ticket high + notify; KHÔNG unsuspend → 200
 8. applyPaymentSuccess():
    a. subscriptions: current_period_end += kỳ (tính từ max(now, period_end cũ)); status='active'
    b. Ký license MỚI (expiresAt=period_end mới, readOnly=false, suspended=false) → apply-license HMAC
       (fail → retry 3 lần backoff; vẫn fail → ticket high + cờ license_pending, KHÔNG rollback tiền)
    c. tenant.status ∈ {past_due,grace,limited,suspended} VÀ suspend_reason='overdue' → 'active' + lifecycle_event + cập nhật KV DISPATCH_MAP
    d. suspend_reason='operational' → GIỮ trạng thái, ticket high (không tự gỡ khóa vận hành)
 9. notification(payment_succeeded) + audit(actor='webhook') → 200
Webhook SePay: bước 1 verify Apikey header; bước 4 match bằng content chứa payment_ref_code + amount;
  nếu invoice ĐÃ paid bởi payOS cùng ref → payments(provider='sepay') đánh dấu "khớp đối soát", không credit (guard bước 6 tự chặn).
Mọi bước ném lỗi → payment_webhooks.status='error' + error_msg (đã INSERT ở bước 2 nên retry của provider bị chặn trùng; xử lý lại bằng nút "Re-process" của billing_admin).
```

## B2. Cron dunning + lifecycle (1 cron `0 0,7 * * *` UTC ≈ 7h & 14h VN — chạy 2 lượt/ngày để bù lỡ)

Thuật toán **declarative — quét trạng thái đáng-lẽ-phải-là**, không giả định "chạy đúng ngày":
1. `todayVN = ngày lịch tại Asia/Ho_Chi_Minh`.
2. **Sinh invoice gia hạn**: mọi subscription `active` có `current_period_end − todayVN ≤ 30 ngày` (gói năm) / `≤ 7 ngày` (gói tháng) mà CHƯA có invoice `issued` cho kỳ kế → tạo invoice (items theo plan + pricing_rules) + notify.
3. **Nhắc nợ**: với mỗi subscription có invoice `issued/overdue`, tính mốc {T-30(năm), T-7, T-3, T-1, D+1, D+3, D+7} có `mốc ≤ todayVN`; mốc nào chưa có `notification_logs.dedup_key = tenant:sub:period_end:mốc` → gửi email/in-app + INSERT log (UNIQUE đảm bảo 1 lần; INSERT trước gửi sau — thà miss còn hơn spam, cột status=queued→sent để phát lại bản failed).
4. **Chuyển lifecycle theo due_at** (chỉ tenant `suspend_reason IS NULL OR ='overdue'`): quá hạn ≥1 ngày → `past_due`; ≥7 → `limited` (+ ký license readOnly=true + apply); ≥10 → `suspended` (+ license suspended=true + KV status) ; invoice quá hạn → `overdue`. Mỗi chuyển = lifecycle_event(actor='cron') + audit + notify. `manual_hold`/`cancelled` KHÔNG bị cron đụng.
5. **Backup định kỳ**: đặt `backup_jobs(kind=scheduled, pending)` cho instance đến hạn (executor chạy export thật).
6. **Health check**: fetch `GET /api/platform/health` (HMAC) từng instance healthy → ghi `health_checks`; fail ≥3 lượt liên tiếp → notify vận hành.
7. Dọn: `health_checks` >30 ngày, session hết hạn.

## B3. Provisioning — bước & ma trận rollback (job-queue, executor ngoài Worker)

`deploy_jobs.steps_json` — mỗi bước ghi trước-khi-làm (resume an toàn):
| # | Bước | Rollback khi fail ở bước này |
|---|---|---|
| 1 | Tạo D1 ×2 (`t-<slug>-<app>-platform/customer`) qua REST | xóa D1 đã tạo |
| 2 | Chạy migrations 2 DB (`/d1/database/{id}/query` từng file) | xóa 2 D1 |
| 3 | Upload user Worker vào namespace (bundle từ `app_catalog.template_ref`, bindings D1+R2 prefix+secrets HMAC per-tenant, tags) | xóa script + 2 D1 |
| 4 | Ghi `tenant_hmac_keys` + KV `host:<slug>.gpcds.site` | xóa KV entry + script + D1 |
| 5 | Seed owner (gọi `/api/platform/seed-owner` HMAC — tạo owner + reset-link 1 lần; giá trị đi thẳng email khách) | best-effort: dọn như 4 |
| 6 | Ký license + `apply-license` | như 4 (license chưa áp = instance chưa mở) |
| 7 | Health check (5 lần × 10s) | như 4 nếu không bao giờ healthy |
| 8 | `app_instances.deploy_status='healthy'` + email bàn giao + audit | — (đã xong) |
Fail → `status='failed'` + rollback ngược thứ tự các bước đã ghi trong steps_json → `rolled_back`; tài nguyên đã xóa đối chiếu `tenant_resources`. Retry = job mới, slug giữ nguyên (idempotent: bước 1 kiểm tra D1 tồn tại thì tái dùng).

## B4. Đổi gói / hủy / terminate
- **Upgrade**: invoice items = `(giá_mới − giá_cũ) × ngày_còn_lại / ngày_kỳ` (làm tròn nghìn đồng, INTEGER); paid → ký license gói mới hiệu lực ngay.
- **Downgrade**: ghi `subscriptions.pending_plan_id` — cron áp đầu kỳ sau (license mới lúc gia hạn).
- **Hủy**: `cancel_at_period_end=1` → hết kỳ cron chuyển `cancelled` → đặt `terminated_scheduled_at = period_end + 30 ngày` + notify "còn 30 ngày reactivate".
- **Terminate** (thủ công): nút chỉ hiện super_admin; server kiểm `backup_jobs(kind=pre_terminate, status=succeeded, size_bytes>0)` mới cho chuyển; `data_permanent=1` → thêm xác nhận 2 người (confirm bởi 2 tài khoản super_admin khác nhau trong 24h) — thiếu 1 điều kiện = 403. Sau terminate: job `terminate_cleanup` xóa script + KV, D1 export đã nằm ở R2 (`retained_until = +90 ngày`), cron purge sau hạn.

## B5. Adopt 12 app hiện có (không đụng code app cũ ở phase này)
1. Seed `app_catalog` 12 dòng + `app_instances(runtime_kind='legacy_worker')` + `tenants` cho khách đang dùng thật (nhập tay từ hiểu biết hiện tại — thay cho `_BanGiao` chưa tồn tại).
2. KeToan pilot: PR riêng nhúng `platform-kit` (route `/api/platform/*` chuẩn + license gate + màn gia hạn owner) — làm ở PHA 5 như một hạng mục độc lập, theo quy trình app-factory của repo KeToan.
3. SpaGo: thay `routes/platform.ts` lệch chuẩn bằng kit (PR riêng, sau KeToan).

## B6. Thứ tự build PHA 5 (để chốt kỳ vọng)
1. Scaffold `PlatformAdmin/` (`node templates/scaffold.mjs platform-admin "Platform Admin"`) + migrations CONTROL_DB 30 bảng + seed (plans 149/299/499k × app, pricing_rules, catalog 12 app, super_admin đầu — mật khẩu qua `/api/setup` + SETUP_TOKEN, không mặc định cứng).
2. BE core: auth/RBAC/audit → tenants/plans/subs/invoices/payments → webhook payOS/SePay → cron dunning → HMAC signer + license signer.
3. `packages/platform-kit` (tenant-side): verify HMAC (nonce atomic) + verify license Ed25519 + middleware license-gate + màn gia hạn — dùng cho KeToan/SpaGo và mọi app sau.
4. FE PlatformAdmin 12 màn + Portal 7 màn (theo RULES UI: DataView, desktop/mobile tách, skeleton, empty-state).
5. Dispatch Worker + provision.mjs executor.
6. Nhúng kit vào KeToan (pilot E2E thật). — Mỗi bước commit nhánh `feat/platform-admin`, không đụng `main`.
```
