-- ============================================================================
-- CONTROL_DB (appweb-control) — 0001_init: 30 bảng control plane AppWeb.
-- Thiết kế: docs/TECHNICAL_DESIGN.md §A2 (bám RULES.md A–O + SAAS_PLATFORM_OPERATIONS.md §2).
-- Quy ước: id TEXT PK · thời gian TEXT ISO UTC 'YYYY-MM-DDTHH:MM:SSZ' · tiền INTEGER đồng VND.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Nhóm 1 — Auth control plane & Portal
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS platform_users (
  id                   TEXT PRIMARY KEY,
  email                TEXT NOT NULL UNIQUE,
  name                 TEXT NOT NULL,
  password_hash        TEXT NOT NULL,
  role                 TEXT NOT NULL CHECK (role IN ('super_admin','operator','billing_admin','support','viewer')),
  is_active            INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login_at        TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  ip         TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_platform_sessions_user ON platform_sessions(user_id);

CREATE TABLE IF NOT EXISTS portal_users (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL,
  email                TEXT NOT NULL,
  name                 TEXT NOT NULL,
  password_hash        TEXT NOT NULL,
  is_owner             INTEGER NOT NULL DEFAULT 0,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  is_active            INTEGER NOT NULL DEFAULT 1,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  UNIQUE (tenant_id, email)
);
CREATE INDEX IF NOT EXISTS idx_portal_users_tenant ON portal_users(tenant_id);

CREATE TABLE IF NOT EXISTS portal_sessions (
  id             TEXT PRIMARY KEY,
  portal_user_id TEXT NOT NULL,
  token_hash     TEXT NOT NULL UNIQUE,
  expires_at     TEXT NOT NULL,
  ip             TEXT,
  user_agent     TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_portal_sessions_user ON portal_sessions(portal_user_id);

-- ---------------------------------------------------------------------------
-- Nhóm 2 — Tenant & hạ tầng
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenants (
  id                      TEXT PRIMARY KEY,
  code                    TEXT NOT NULL UNIQUE,          -- slug: dùng làm X-Platform-Tenant + subdomain
  name                    TEXT NOT NULL,
  contact_email           TEXT,
  contact_phone           TEXT,
  tax_code                TEXT,
  status                  TEXT NOT NULL DEFAULT 'trial' CHECK (status IN
    ('trial','active','past_due','grace','limited','suspended','cancelled','terminated','manual_hold')),
  pre_hold_status         TEXT,                          -- trạng thái trước khi vào manual_hold
  suspend_reason          TEXT CHECK (suspend_reason IN ('overdue','operational') OR suspend_reason IS NULL),
  terminated_scheduled_at TEXT,                          -- countdown reactivate
  retained_until          TEXT,                          -- giữ backup sau terminate
  data_permanent          INTEGER NOT NULL DEFAULT 0,    -- app cư dân/công an: cấm terminate tự động
  notes                   TEXT,
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status);

CREATE TABLE IF NOT EXISTS app_catalog (
  id              TEXT PRIMARY KEY,
  key             TEXT NOT NULL UNIQUE,                  -- ketoan, spago, gym...
  name            TEXT NOT NULL,
  description     TEXT,
  repo            TEXT,
  current_version TEXT,
  template_ref    TEXT,                                  -- bundle provisioning (R2/CI)
  is_active       INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_instances (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL,
  app_key              TEXT NOT NULL,
  runtime_kind         TEXT NOT NULL DEFAULT 'wfp' CHECK (runtime_kind IN ('wfp','legacy_worker')),
  worker_name          TEXT,
  dispatch_namespace   TEXT,
  dispatch_script_name TEXT,
  script_tags          TEXT,
  version              TEXT,
  deploy_status        TEXT NOT NULL DEFAULT 'pending' CHECK (deploy_status IN
    ('pending','provisioning','deployed','healthy','failed','rolled_back')),
  health_status        TEXT,
  healthy_at           TEXT,
  customer_db_id       TEXT,
  app_platform_db_id   TEXT,
  r2_prefix            TEXT,
  base_url             TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  UNIQUE (tenant_id, app_key)
);
CREATE INDEX IF NOT EXISTS idx_app_instances_tenant ON app_instances(tenant_id);

CREATE TABLE IF NOT EXISTS tenant_domains (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  app_instance_id TEXT,
  domain          TEXT NOT NULL UNIQUE,
  is_primary      INTEGER NOT NULL DEFAULT 0,
  verified_at     TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenant_domains_tenant ON tenant_domains(tenant_id);

CREATE TABLE IF NOT EXISTS tenant_resources (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('d1','r2','kv','secret','domain','worker')),
  identifier TEXT NOT NULL,
  meta_json  TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenant_resources_tenant ON tenant_resources(tenant_id);

-- Secret HMAC transport per-tenant. secret CHỈ được đọc bởi module ký outbound —
-- KHÔNG BAO GIỜ trả ra API/response/log (RULE SẮT C + bất biến #5).
CREATE TABLE IF NOT EXISTS tenant_hmac_keys (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  app_instance_id TEXT NOT NULL,
  key_id          TEXT NOT NULL,
  secret          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'current' CHECK (status IN ('current','previous','retired')),
  rotated_at      TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (app_instance_id, key_id)
);
CREATE INDEX IF NOT EXISTS idx_tenant_hmac_keys_instance ON tenant_hmac_keys(app_instance_id, status);

-- ---------------------------------------------------------------------------
-- Nhóm 3 — Gói & bán hàng
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS plans (
  id          TEXT PRIMARY KEY,
  app_key     TEXT NOT NULL,
  key         TEXT NOT NULL,                             -- basic | pro | premium
  name        TEXT NOT NULL,
  price_month INTEGER NOT NULL,                          -- đồng VND / tháng (niêm yết)
  currency    TEXT NOT NULL DEFAULT 'VND',
  trial_days  INTEGER NOT NULL DEFAULT 14,
  is_active   INTEGER NOT NULL DEFAULT 1,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (app_key, key)
);

CREATE TABLE IF NOT EXISTS plan_features (
  id          TEXT PRIMARY KEY,
  plan_id     TEXT NOT NULL,
  feature_key TEXT NOT NULL,                             -- maxUsers | maxStorageMb | enabledModules...
  value_json  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (plan_id, feature_key)
);

CREATE TABLE IF NOT EXISTS pricing_rules (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('bundle_discount','annual_bonus')),
  params_json TEXT NOT NULL,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL,
  app_instance_id      TEXT NOT NULL,
  plan_id              TEXT NOT NULL,
  pending_plan_id      TEXT,                             -- downgrade áp đầu kỳ sau
  status               TEXT NOT NULL DEFAULT 'pending_payment' CHECK (status IN
    ('trialing','pending_payment','active','past_due','cancelled','expired')),
  billing_period       TEXT NOT NULL DEFAULT 'year' CHECK (billing_period IN ('month','year')),
  current_period_start TEXT,
  current_period_end   TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  trial_end            TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant ON subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_period_end ON subscriptions(status, current_period_end);

-- ---------------------------------------------------------------------------
-- Nhóm 4 — Tiền
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoices (
  id               TEXT PRIMARY KEY,
  tenant_id        TEXT NOT NULL,
  subscription_id  TEXT,
  number           TEXT NOT NULL UNIQUE,                 -- AW-INV-000001
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft','issued','paid','overdue','void','refunded')),
  amount           INTEGER NOT NULL,
  currency         TEXT NOT NULL DEFAULT 'VND',
  payment_ref_code TEXT NOT NULL UNIQUE,                 -- nội dung CK duy nhất (match webhook)
  pdf_file_key     TEXT,
  period_start     TEXT,                                 -- kỳ dịch vụ invoice này mua
  period_end       TEXT,
  issued_at        TEXT,
  due_at           TEXT,
  paid_at          TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoices_tenant ON invoices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_invoices_status_due ON invoices(status, due_at);

CREATE TABLE IF NOT EXISTS invoice_items (
  id          TEXT PRIMARY KEY,
  invoice_id  TEXT NOT NULL,
  description TEXT NOT NULL,
  qty         INTEGER NOT NULL DEFAULT 1,
  unit_amount INTEGER NOT NULL,
  amount      INTEGER NOT NULL,
  meta_json   TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

CREATE TABLE IF NOT EXISTS payments (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT,                                     -- NULL khi chưa match được
  invoice_id   TEXT,
  provider     TEXT NOT NULL CHECK (provider IN ('payos','sepay','manual')),
  method       TEXT NOT NULL CHECK (method IN ('gateway','bank_transfer')),
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed','refunded')),
  amount       INTEGER NOT NULL,
  currency     TEXT NOT NULL DEFAULT 'VND',
  gateway_ref  TEXT,
  needs_review INTEGER NOT NULL DEFAULT 0,
  review_note  TEXT,
  matched_by   TEXT,                                     -- 'auto' | platform_users.id
  paid_at      TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_review ON payments(needs_review, status);

-- INSERT bảng này là BƯỚC ĐẦU TIÊN của webhook handler — UNIQUE(provider,event_id)
-- chính là hàng rào idempotency (bất biến #2).
CREATE TABLE IF NOT EXISTS payment_webhooks (
  id           TEXT PRIMARY KEY,
  provider     TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received','processed','ignored','error')),
  error_msg    TEXT,
  processed_at TEXT,
  created_at   TEXT NOT NULL,
  UNIQUE (provider, event_id)
);

-- ---------------------------------------------------------------------------
-- Nhóm 5 — License & usage
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_licenses (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  app_instance_id TEXT NOT NULL,
  features_json   TEXT NOT NULL,                         -- payload đã ký (JSON)
  license_token   TEXT NOT NULL,                         -- base64url(payload).base64url(sig Ed25519)
  key_version     INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded')),
  issued_at       TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  delivered_at    TEXT,                                  -- apply-license thành công lúc nào
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenant_licenses_instance ON tenant_licenses(app_instance_id, status);

CREATE TABLE IF NOT EXISTS tenant_usage_snapshots (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  app_instance_id TEXT NOT NULL,
  captured_at     TEXT NOT NULL,
  users_count     INTEGER,
  storage_mb      INTEGER,
  records_count   INTEGER,
  extra_json      TEXT
);
CREATE INDEX IF NOT EXISTS idx_usage_snapshots_instance ON tenant_usage_snapshots(app_instance_id, captured_at);

-- ---------------------------------------------------------------------------
-- Nhóm 6 — Lifecycle & vận hành
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_lifecycle_events (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  from_status TEXT NOT NULL,
  to_status   TEXT NOT NULL,
  reason      TEXT,
  actor       TEXT NOT NULL,                             -- platform_users.id | 'cron' | 'webhook'
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lifecycle_events_tenant ON tenant_lifecycle_events(tenant_id, created_at);

CREATE TABLE IF NOT EXISTS deploy_jobs (
  id             TEXT PRIMARY KEY,
  tenant_id      TEXT NOT NULL,
  app_key        TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('provision','deploy','rollback','terminate_cleanup')),
  target_version TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','running','succeeded','failed','rolled_back')),
  current_step   TEXT,
  steps_json     TEXT,                                   -- [{step,status,at,error}] — resume/rollback theo đây
  started_at     TEXT,
  finished_at    TEXT,
  error_msg      TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_deploy_jobs_status ON deploy_jobs(status, created_at);

CREATE TABLE IF NOT EXISTS migration_runs (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  app_instance_id TEXT NOT NULL,
  migration_name  TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','failed','rolled_back')),
  applied_at      TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (app_instance_id, migration_name)
);

CREATE TABLE IF NOT EXISTS backup_jobs (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  app_instance_id TEXT,
  kind            TEXT NOT NULL CHECK (kind IN ('manual','scheduled','pre_migration','pre_terminate')),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','succeeded','failed')),
  file_key        TEXT,
  size_bytes      INTEGER,
  retained_until  TEXT,
  finished_at     TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backup_jobs_tenant ON backup_jobs(tenant_id, kind, status);

CREATE TABLE IF NOT EXISTS health_checks (
  id              TEXT PRIMARY KEY,
  app_instance_id TEXT NOT NULL,
  checked_at      TEXT NOT NULL,
  ok              INTEGER NOT NULL,
  http_status     INTEGER,
  latency_ms      INTEGER,
  version         TEXT,
  error           TEXT
);
CREATE INDEX IF NOT EXISTS idx_health_checks_instance ON health_checks(app_instance_id, checked_at);

-- ---------------------------------------------------------------------------
-- Nhóm 7 — Support & notify & audit
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS support_tickets (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  app_instance_id TEXT,
  subject         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','resolved','closed')),
  priority        TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  assignee        TEXT,
  created_by      TEXT NOT NULL,
  created_by_type TEXT NOT NULL DEFAULT 'staff' CHECK (created_by_type IN ('customer','staff','system')),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_tenant ON support_tickets(tenant_id, status);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id          TEXT PRIMARY KEY,
  ticket_id   TEXT NOT NULL,
  author      TEXT NOT NULL,
  author_type TEXT NOT NULL CHECK (author_type IN ('customer','staff')),
  body        TEXT NOT NULL,
  internal    INTEGER NOT NULL DEFAULT 0,                -- ghi chú nội bộ, ẩn với khách
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages(ticket_id);

-- Attachment = "dữ liệu khách" (bất biến #9): tải qua URL R2 ký ngắn hạn theo role, audit mọi lượt.
CREATE TABLE IF NOT EXISTS ticket_attachments (
  id           TEXT PRIMARY KEY,
  ticket_id    TEXT NOT NULL,
  message_id   TEXT,
  file_key     TEXT NOT NULL,
  name         TEXT NOT NULL,
  size         INTEGER NOT NULL DEFAULT 0,
  content_type TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticket_attachments_ticket ON ticket_attachments(ticket_id);

-- dedup_key UNIQUE = tenant:subscription:current_period_end:milestone (KÈM chu kỳ — RULE G).
CREATE TABLE IF NOT EXISTS notification_logs (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL,
  channel      TEXT NOT NULL CHECK (channel IN ('email','in_app')),
  event_key    TEXT NOT NULL,
  dedup_key    TEXT NOT NULL UNIQUE,
  payload_json TEXT,
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed')),
  sent_at      TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_logs_tenant ON notification_logs(tenant_id, created_at);

-- APPEND-ONLY: không có API sửa/xóa. meta_json CẤM chứa secret/token/mật khẩu tạm (bất biến #5).
CREATE TABLE IF NOT EXISTS platform_audit_logs (
  id         TEXT PRIMARY KEY,
  actor      TEXT NOT NULL,                              -- platform_users.id | 'cron' | 'webhook' | 'provisioner'
  actor_role TEXT,
  action     TEXT NOT NULL,                              -- vd 'tenant.suspend', 'invoice.refund'
  tenant_id  TEXT,
  target     TEXT,                                       -- id đối tượng tác động
  reason     TEXT,                                       -- BẮT BUỘC với action nguy hiểm (enforce ở route)
  ip         TEXT,
  user_agent TEXT,
  meta_json  TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_platform_audit_tenant ON platform_audit_logs(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_platform_audit_action ON platform_audit_logs(action, created_at);

-- Bộ đếm cấp số (invoice number, payment_ref_code) — CAS + UNIQUE làm hàng rào.
CREATE TABLE IF NOT EXISTS sequences (
  key        TEXT PRIMARY KEY,
  next_value INTEGER NOT NULL DEFAULT 1
);
