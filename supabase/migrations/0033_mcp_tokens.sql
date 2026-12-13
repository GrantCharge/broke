-- Personal access tokens for a remote read-only MCP client (Settings, Outside assistant).
-- The secret is shown once and never stored. Lookup is by SHA-256 (token_hash).
-- No policies and no grants for signed-in users, same as ai_keys: only the server's secret key reads these.
-- The access log is token id, tool name, and time. It has no room for amounts, names, or arguments.

create table public.personal_access_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  token_hash text not null unique,
  token_prefix text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index personal_access_tokens_user on public.personal_access_tokens (user_id) where revoked_at is null;

alter table public.personal_access_tokens enable row level security;
revoke all on public.personal_access_tokens from anon, authenticated;
grant all on public.personal_access_tokens to service_role;

create table public.mcp_access_log (
  id bigint generated always as identity primary key,
  token_id uuid not null references public.personal_access_tokens on delete cascade,
  tool text not null check (char_length(tool) between 1 and 80),
  created_at timestamptz not null default now()
);
create index mcp_access_log_token on public.mcp_access_log (token_id, created_at desc);

alter table public.mcp_access_log enable row level security;
revoke all on public.mcp_access_log from anon, authenticated;
grant all on public.mcp_access_log to service_role;
