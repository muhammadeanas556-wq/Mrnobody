-- =====================================================================
-- MA Social CRM — migration 006: Platform account credentials (encrypted at rest)
-- and checkpointed JARVIS background jobs.
--
-- Run AFTER schema.sql and 002..005 in Supabase -> SQL Editor -> Run.
-- Safe to re-run. Preserves all existing records.
-- =====================================================================

-- 1) Extend public.social_accounts with encrypted credential & management fields
alter table public.social_accounts add column if not exists login_email text check (login_email is null or length(login_email) <= 200);
alter table public.social_accounts add column if not exists username text check (username is null or length(username) <= 160);
alter table public.social_accounts add column if not exists password_enc text;
alter table public.social_accounts add column if not exists recovery_email text check (recovery_email is null or length(recovery_email) <= 200);
alter table public.social_accounts add column if not exists notes text check (notes is null or length(notes) <= 2000);
alter table public.social_accounts add column if not exists created_by uuid references auth.users(id) on delete set null;

-- 2) Persistent checkpointed JARVIS jobs for long-running / multi-step operations
create table if not exists public.jarvis_jobs (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  status          text not null check (status in ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED')),
  stage           text not null default 'Understanding the request',
  request_text    text not null,
  context_json    jsonb not null default '{}'::jsonb,
  state_json      jsonb not null default '{}'::jsonb,
  result_json     jsonb,
  error_text      text,
  idempotency_key text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists jarvis_jobs_user_created on public.jarvis_jobs (user_id, created_at desc);
create index if not exists jarvis_jobs_idem on public.jarvis_jobs (user_id, idempotency_key) where idempotency_key is not null;

alter table public.jarvis_jobs enable row level security;

drop policy if exists jarvis_jobs_admin_all on public.jarvis_jobs;
create policy jarvis_jobs_admin_all on public.jarvis_jobs
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

notify pgrst, 'reload schema';
