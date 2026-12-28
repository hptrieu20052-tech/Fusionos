-- MIGRATION_v748_store_kit.sql
-- FUSION v748 · Store template + launch checklist cho store Shopify.
-- Chạy 1 lần trong Supabase → SQL Editor. Chạy lại nhiều lần vẫn an toàn (IF NOT EXISTS).
-- Không sửa, không xoá dữ liệu nào đang có.

-- 1) Các bộ template (câu chữ policy / trang). Bộ "Sorawix" có sẵn trong code;
--    bảng này chỉ lưu phần admin sửa và các bộ admin tự thêm.
CREATE TABLE IF NOT EXISTS store_kits (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  items       jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);

-- 2) Thông tin riêng của từng store (thương hiệu, pháp nhân, địa chỉ, email…),
--    các bước checklist đã tick tay và lần publish gần nhất.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS kit_profile jsonb;

-- Kiểm tra: phải ra 2 dòng, cả hai value = 1.
SELECT 'table store_kits' AS item, count(*)::text AS value
  FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'store_kits'
UNION ALL
SELECT 'column stores.kit_profile', count(*)::text
  FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'stores' AND column_name = 'kit_profile';
