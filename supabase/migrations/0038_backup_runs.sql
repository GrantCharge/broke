-- One row per off-server backup attempt, so Settings can show the last good one.
-- Server only: no policies, the app reads it with the secret key.
create table public.backup_runs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  ok boolean not null,
  bytes bigint,
  row_count bigint,
  error text check (error is null or char_length(error) <= 300)
);
create index backup_runs_at on public.backup_runs (at desc);

alter table public.backup_runs enable row level security;
revoke all on public.backup_runs from anon, authenticated;
grant all on public.backup_runs to service_role;
