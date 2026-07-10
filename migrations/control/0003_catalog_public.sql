-- 0003_catalog_public.sql — cờ bán công khai cho app_catalog (goal: vô hạn ngành nghề).
-- is_public=1 → app hiện trên landing kairo.vn + form đăng ký. MẶC ĐỊNH 0 (an toàn):
-- app nội bộ/công an (luutru, hkv, binhdoan...) KHÔNG BAO GIỜ lộ ra trang bán hàng.
-- App ngành mới: thêm vào catalog + bật is_public=1 là tự xuất hiện trên landing.
ALTER TABLE app_catalog ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0;

UPDATE app_catalog SET is_public = 1 WHERE key IN ('ketoan','kho','gym','spago','phongkham','3b','ngocanh','tuily');

-- Phân hệ Sản xuất nhựa (đang build) — có mặt trên landing dạng "sắp ra mắt" (chưa is_active).
INSERT OR IGNORE INTO app_catalog (id, key, name, repo, template_ref, is_active, is_public, created_at, updated_at)
VALUES ('app_sxnhua_seed', 'san-xuat-nhua', 'Sản xuất nhựa', 'C:\AppWeb\SanXuatNhua', 'san-xuat-nhua-prod', 0, 1, datetime('now'), datetime('now'));
