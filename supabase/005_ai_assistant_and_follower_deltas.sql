-- =====================================================================
-- MA Social CRM — migration 005: AI Assistant audit log, negative follower
-- deltas (decreases), and follower snapshot lookup index.
--
-- Run AFTER schema.sql, 002, 003, and 004 in Supabase -> SQL Editor -> Run.
-- Safe to re-run. Preserves all existing tables, client records, and reports.
-- =====================================================================

-- 1) Allow negative values in performance_metrics.new_followers so follower
--    decreases (e.g. 100 -> 95 = -5) are stored accurately instead of failing.
do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.performance_metrics'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%new_followers%'
  loop
    execute format('alter table public.performance_metrics drop constraint %I', c.conname);
  end loop;
end $$;

-- 2) Fast lookup for latest/historical follower snapshots per client & platform
create index if not exists performance_metrics_follower_history
  on public.performance_metrics (client_id, platform, period_to desc)
  where followers_total is not null;

-- 3) AI Assistant operation audit log (admin read + insert only; immutable)
create table if not exists public.ai_action_logs (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid references auth.users(id) on delete set null,
  action       text not null check (length(trim(action)) between 1 and 80),
  client_id    text references public.clients(id) on delete set null,
  status       text not null check (status in ('ok', 'error', 'blocked', 'pending_confirmation')),
  input_json   jsonb,
  output_json  jsonb,
  error_text   text,
  created_at   timestamptz not null default now()
);
create index if not exists ai_action_logs_created on public.ai_action_logs (created_at desc);
create index if not exists ai_action_logs_client on public.ai_action_logs (client_id, created_at desc);

alter table public.ai_action_logs enable row level security;

drop policy if exists ai_logs_admin_read on public.ai_action_logs;
create policy ai_logs_admin_read on public.ai_action_logs
  for select to authenticated
  using (public.is_admin());

drop policy if exists ai_logs_admin_insert on public.ai_action_logs;
create policy ai_logs_admin_insert on public.ai_action_logs
  for insert to authenticated
  with check (public.is_admin());

-- Reload PostgREST schema cache so new table/constraints take effect immediately
notify pgrst, 'reload schema';
