-- MIGRATION v734 · nhiều phương án trả lời cho mỗi nháp AI (idempotent)
alter table support_ai_drafts add column if not exists variants jsonb;
