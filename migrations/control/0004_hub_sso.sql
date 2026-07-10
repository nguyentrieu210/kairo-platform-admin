-- 0004_hub_sso.sql — Hub cổng ứng dụng + SSO (BRD_HUB_SSO.md, duyệt Cổng 2 2026-07-10).
-- Idempotent với hub_app_grants (IF NOT EXISTS); ALTER portal_users chạy đúng 1 lần.

-- Nhân viên hub: vết ai mời + lần đăng nhập cuối.
ALTER TABLE portal_users ADD COLUMN invited_by TEXT;
ALTER TABLE portal_users ADD COLUMN last_login_at TEXT;

-- Nhân viên nào được cấp app nào (owner mặc nhiên mọi app — KHÔNG cần grant).
-- Soft-revoke (revoked_at + reason) — không xóa cứng, giữ vết audit.
CREATE TABLE IF NOT EXISTS hub_app_grants (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL REFERENCES tenants(id),
  portal_user_id  TEXT NOT NULL REFERENCES portal_users(id),
  app_instance_id TEXT NOT NULL REFERENCES app_instances(id),
  access_level    TEXT NOT NULL CHECK (access_level IN ('admin','member')),
  granted_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  revoked_at      TEXT,
  revoke_reason   TEXT
);
-- Chống cấp trùng khi grant còn sống (partial unique — thu hồi xong có thể cấp lại).
CREATE UNIQUE INDEX IF NOT EXISTS uq_hub_grants_live
  ON hub_app_grants (portal_user_id, app_instance_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_hub_grants_tenant ON hub_app_grants (tenant_id);
CREATE INDEX IF NOT EXISTS idx_hub_grants_user ON hub_app_grants (portal_user_id);
