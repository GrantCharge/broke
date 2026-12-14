-- The people in a household: you (self) and a partner. Tax residency per person, for country-aware advice.
-- Additive: a new table only. Owner-only row-level security.
-- Private: no /api/mcp tool and no AI tool reads this table.

create table if not exists public.people (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  role text not null check (role in ('self', 'partner')),
  name text not null default '' check (char_length(name) <= 60),
  au_residency text check (au_residency in ('resident', 'foreign_resident')),
  th_residency text check (th_residency in ('resident', 'non_resident')),
  birth_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, role)
);

alter table public.people enable row level security;

do $$ begin
  create policy "own" on public.people for all to authenticated
    using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
exception when duplicate_object then null; end $$;

-- Explicit grants, as 0002 and 0003: no access for anon. Update includes role because an upsert sets every column it sends.
revoke all on public.people from anon, authenticated;
grant select, insert, update (role, name, au_residency, th_residency, birth_date, updated_at), delete on public.people to authenticated;
grant all on public.people to service_role;
