-- Outside assistant writes. Existing tokens stay read-only: scopes defaults to empty, and only "write" may be stored.
-- Read is the baseline and is not a scope. A token adds data only when the person ticks Can add data.
-- Writes add rows. They do not change bank or synced rows. external_id plus mcp_writes stops a repeat, including after a removal.
-- The access log is unchanged: token id, tool name, and time. These tables have no room for a request body.

alter table public.personal_access_tokens
  add column scopes text[] not null default '{}';
alter table public.personal_access_tokens
  add constraint personal_access_tokens_scopes check (scopes <@ array['write']::text[]);

alter table public.transactions
  add column assistant_name text,
  add column external_id text,
  add column token_id uuid references public.personal_access_tokens on delete set null;
alter table public.transactions
  add constraint transactions_assistant_name check (assistant_name is null or char_length(assistant_name) between 1 and 60);
alter table public.transactions
  add constraint transactions_external_id check (external_id is null or char_length(external_id) between 1 and 200);
create unique index transactions_user_external on public.transactions (user_id, external_id) where external_id is not null;

alter table public.recurring
  add column assistant_name text,
  add column external_id text,
  add column token_id uuid references public.personal_access_tokens on delete set null;
alter table public.recurring
  add constraint recurring_assistant_name check (assistant_name is null or char_length(assistant_name) between 1 and 60);
alter table public.recurring
  add constraint recurring_external_id check (external_id is null or char_length(external_id) between 1 and 200);
create unique index recurring_user_external on public.recurring (user_id, external_id) where external_id is not null;

-- Receipts the assistant files. A transaction_id attaches one to a charge and does not change that charge.
-- file_bytes stays off the browser grant. The download route reads it with the server key after checking the owner.
create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  transaction_id uuid references public.transactions on delete cascade,
  external_id text not null check (char_length(external_id) between 1 and 200),
  merchant text not null check (char_length(merchant) between 1 and 120),
  amount numeric not null check (amount > 0 and amount <= 1000000000 and amount = round(amount, 2)),
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  date date not null check (date >= '2000-01-01'),
  note text check (note is null or char_length(note) <= 500),
  category_id uuid references public.categories on delete set null,
  file_name text check (file_name is null or char_length(file_name) between 1 and 80),
  media_type text check (media_type is null or media_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  file_bytes bytea check (file_bytes is null or octet_length(file_bytes) between 12 and 1500000),
  assistant_name text not null check (char_length(assistant_name) between 1 and 60),
  token_id uuid references public.personal_access_tokens on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, external_id),
  check ((file_bytes is null) = (media_type is null)),
  check (file_name is null or file_bytes is not null)
);
create index receipts_user_txn on public.receipts (user_id, transaction_id);

alter table public.receipts enable row level security;
create policy "read own receipts" on public.receipts for select to authenticated
  using (user_id = (select auth.uid()));
create policy "delete own receipts" on public.receipts for delete to authenticated
  using (user_id = (select auth.uid()));
grant select (id, user_id, transaction_id, external_id, merchant, amount, currency, date, note, category_id, file_name, assistant_name, created_at)
  on public.receipts to authenticated;
grant delete on public.receipts to authenticated;
grant all on public.receipts to service_role;

-- One row per filing. removed_at is set when the person deletes the row, so the same external id is not filed again.
create table public.mcp_writes (
  user_id uuid not null references auth.users on delete cascade,
  tool text not null check (tool in ('add_transaction', 'add_receipt', 'add_subscription')),
  external_id text not null check (char_length(external_id) between 1 and 200),
  token_id uuid references public.personal_access_tokens on delete set null,
  target_id uuid,
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (user_id, tool, external_id)
);
alter table public.mcp_writes enable row level security;
revoke all on public.mcp_writes from anon, authenticated;
grant all on public.mcp_writes to service_role;

-- The person deletes from the app (the existing delete on a manual transaction, or Remove on a receipt or subscription).
-- This records that, as the table owner, so the browser never writes the ledger itself.
create or replace function public.mcp_write_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.external_id is null or char_length(old.external_id) < 1 then
    return old;
  end if;
  if tg_argv[0] not in ('add_transaction', 'add_receipt', 'add_subscription') then
    return old;
  end if;
  insert into public.mcp_writes (user_id, tool, external_id, target_id, removed_at)
  values (old.user_id, tg_argv[0], old.external_id, old.id, now())
  on conflict (user_id, tool, external_id)
  do update set removed_at = now(), target_id = excluded.target_id;
  return old;
end $$;
revoke all on function public.mcp_write_removed() from public, anon, authenticated;
grant execute on function public.mcp_write_removed() to authenticated, service_role;

drop trigger if exists transactions_mcp_undo on public.transactions;
create trigger transactions_mcp_undo before delete on public.transactions
  for each row execute function public.mcp_write_removed('add_transaction');
drop trigger if exists receipts_mcp_undo on public.receipts;
create trigger receipts_mcp_undo before delete on public.receipts
  for each row execute function public.mcp_write_removed('add_receipt');
drop trigger if exists recurring_mcp_undo on public.recurring;
create trigger recurring_mcp_undo before delete on public.recurring
  for each row execute function public.mcp_write_removed('add_subscription');

-- Hide and the category stay as they are. Delete is only for a subscription this assistant added.
grant delete on public.recurring to authenticated;
create policy "delete assistant recurring only" on public.recurring as restrictive for delete to authenticated
  using (assistant_name is not null and user_id = (select auth.uid()));
