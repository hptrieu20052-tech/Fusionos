-- MIGRATION v731 · Telegram chat duyệt AI theo TỪNG hộp thư (idempotent)
-- Giao store cho bạn support nào thì điền group của bạn đó (nút "Tele ID" trong ⚙ Mailboxes).
-- Trống = dùng group chung (env SUPPORT_TG_CHAT_ID / TELEGRAM_DEFAULT_CHAT_ID).
alter table support_email_accounts add column if not exists tg_chat_id text;
