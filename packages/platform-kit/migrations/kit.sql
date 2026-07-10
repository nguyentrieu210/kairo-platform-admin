-- kit.sql — DDL tenant-side của @appweb/platform-kit.
-- Chạy vào D1 nội bộ của app (DB mà getDb() trả về — thường là PLATFORM_DB auth của app).
-- Idempotent: IF NOT EXISTS — chạy lại không phá dữ liệu.

-- Chống replay HMAC (spec §6 bước 3): nonce là PRIMARY KEY → INSERT trùng ném lỗi ngay
-- trong D1 (NGUYÊN TỬ — "nhận nonce" và "từ chối trùng" là cùng 1 câu lệnh).
-- D1 không tự TTL → cron app gọi cleanupSeenNonces() dọn dòng expires_at đã qua.
CREATE TABLE IF NOT EXISTS seen_nonces (
  nonce      TEXT PRIMARY KEY,
  tenant     TEXT,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_seen_nonces_expires ON seen_nonces (expires_at);

-- License hiện hành của instance — đúng 1 dòng (id=1).
-- token       : chuỗi license Ed25519 nguyên vẹn (đã verify chữ ký trước khi lưu).
-- payload_json: payload đã parse (đọc nhanh, hiện banner license mà không verify lại).
-- maintenance : cờ bảo trì do control plane bật/tắt qua POST /api/platform/maintenance-mode.
CREATE TABLE IF NOT EXISTS platform_license (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  token        TEXT,
  payload_json TEXT,
  maintenance  INTEGER NOT NULL DEFAULT 0,
  applied_at   TEXT
);

-- Reset-token 1 lần (RULE L / §7): CHỈ lưu HASH (SHA-256 hex) — token thô sống duy nhất
-- trong email owner. UNIQUE(token_hash) + consume nguyên tử UPDATE ... WHERE used=0.
CREATE TABLE IF NOT EXISTS reset_tokens (
  id         TEXT PRIMARY KEY,
  email      TEXT,
  token_hash TEXT UNIQUE,
  expires_at TEXT,
  used       INTEGER DEFAULT 0,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_reset_tokens_email ON reset_tokens (email, used);

-- SSO Hub (TECHNICAL_DESIGN_HUB_SSO.md §4): jti của ticket đã dùng — PRIMARY KEY nên
-- INSERT trùng ném lỗi ngay (NGUYÊN TỬ, cùng pattern seen_nonces). TTL ticket 120s
-- → bảng luôn nhỏ; handler tự DELETE dòng hết hạn trước mỗi INSERT.
CREATE TABLE IF NOT EXISTS sso_consumed_jti (
  jti_hash   TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL
);
