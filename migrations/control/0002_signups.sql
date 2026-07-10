-- 0002_signups.sql — đăng ký từ landing page công khai (lead bán hàng).
-- KHÔNG phải tenant: lead chỉ thành tenant khi admin chuyển đổi (bán hàng có trợ giúp — RULE,
-- không auto-provision từ input công khai chưa xác minh).
CREATE TABLE IF NOT EXISTS signups (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  phone        TEXT NOT NULL,
  email        TEXT,
  company      TEXT,
  interest_app TEXT,              -- app key quan tâm (ketoan|kho|san-xuat-nhua|...) hoặc 'chua-ro'
  note         TEXT,
  source       TEXT DEFAULT 'landing',
  status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','converted','spam')),
  ip           TEXT,
  user_agent   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signups_status ON signups(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_signups_ip ON signups(ip, created_at);
