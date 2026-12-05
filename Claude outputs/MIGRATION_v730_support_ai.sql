-- MIGRATION v730 · AI Support cho Customer Emails (idempotent — chạy lại không sao)
-- Bảng nháp trả lời do AI soạn: pending (chờ duyệt qua Telegram/FUSION) | sent | auto_sent | dismissed.

create table if not exists support_ai_drafts (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references support_email_threads(id) on delete cascade,
  intent text not null,
  confidence numeric(4,2),
  draft text not null,
  order_ref text,
  status text not null default 'pending',
  tg_chat_id text,
  tg_msg_id text,
  decided_via text,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_support_ai_drafts_thread on support_ai_drafts(thread_id);
create index if not exists idx_support_ai_drafts_status on support_ai_drafts(status);
