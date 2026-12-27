-- broke: the accounts page asked for each bank connection's first transaction date with one query per connection
-- (an N+1: one HTTP round trip per Plaid item). This returns the same dates for every account in one query.
-- Per account, then the page takes the earliest date of each connection's accounts, as before.
create or replace function public.account_first_dates()
returns table (account_id uuid, first_date date)
language sql stable security invoker set search_path = '' as $$
  select a.id as account_id, min(t.date) as first_date
  from public.accounts a
  join public.transactions t on t.account_id = a.id and t.user_id = (select auth.uid())
  where a.user_id = (select auth.uid())
  group by a.id
$$;
grant execute on function public.account_first_dates() to authenticated;
