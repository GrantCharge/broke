-- broke: totals about 10x faster, same results. money_rows (0032) and txn_totals (0032) had two per-row costs:
-- 1. Postgres pulled the one-row "b"/"h" CTE up into the main query, so home_currency() (a security definer lookup
--    of auth.users) ran on every transaction, twice. "as materialized" makes it run once.
-- 2. fx() ran on every transaction, four rate lookups each for a foreign row. Now it runs once per currency and day,
--    and rows already in the target currency skip it.
-- Same signatures, so the grants from 0032 stay.

create or replace function public.money_rows(start_date date, end_date date default null, cur text default null)
returns table (date date, category_id uuid, spend numeric, income numeric)
language sql stable set search_path = '' as $$
  with b as materialized (
    select (select id from public.categories where user_id is null and key = 'OTHER') as other,
           (select id from public.categories where user_id is null and key = 'INCOME') as income,
           public.home_currency() as home,
           coalesce(upper(cur), public.home_currency()) as target
  ), t0 as (
    select t.date, t.amount, coalesce(t.currency, a.currency, b.home) as src, b.target,
      coalesce(t.category_id, case when t.amount > 0 then b.other else b.income end) as category_id,
      not t.ignored and a.included as counted,
      coalesce(c.kind, case when t.amount > 0 then 'spend' else 'income' end) as kind
    from public.transactions t
    join public.accounts a on a.id = t.account_id
    left join public.categories c on c.id = t.category_id
    cross join b
    where t.user_id = (select auth.uid()) and t.date >= start_date and (end_date is null or t.date <= end_date)
  ), rates as materialized (
    select d.src, d.target, d.date, public.fx(d.src, d.target, d.date) as rate
    from (select distinct src, target, date from t0 where src <> target) d
  ), r as (
    select t0.date, t0.amount * case when t0.src = t0.target then 1 else rates.rate end as amount, t0.category_id, t0.counted, t0.kind
    from t0 left join rates on rates.src = t0.src and rates.target = t0.target and rates.date = t0.date
  )
  select date, category_id,
    case when counted and kind = 'spend' and amount > 0 then amount else 0 end,
    case when counted and kind = 'income' and amount is not null then -amount else 0 end
  from r
$$;

create or replace function public.txn_totals(q text default null, cat uuid default null, acct uuid default null, tag text default null,
  start_date date default null, end_date date default null, cur text default null)
returns table (money_out numeric, money_in numeric)
language sql stable set search_path = '' as $$
  with h as materialized (select public.home_currency() as home, coalesce(upper(cur), public.home_currency()) as target), t0 as (
    select t.date, t.amount, coalesce(t.currency, a.currency, h.home) as src, h.target
    from public.transactions t
    join public.accounts a on a.id = t.account_id
    left join public.categories c on c.id = t.category_id
    cross join h
    where t.user_id = (select auth.uid()) and not t.ignored and c.kind is distinct from 'transfer'
      and (q is null or t.name ilike '%' || q || '%' or t.merchant_name ilike '%' || q || '%' or t.custom_name ilike '%' || q || '%')
      and (cat is null or t.category_id = cat)
      and (acct is null or t.account_id = acct)
      and (tag is null or t.tags @> array[tag])
      and (start_date is null or t.date >= start_date)
      and (end_date is null or t.date <= end_date)
  ), rates as materialized (
    select d.src, d.target, d.date, public.fx(d.src, d.target, d.date) as rate
    from (select distinct src, target, date from t0 where src <> target) d
  ), r as (
    select t0.amount * case when t0.src = t0.target then 1 else rates.rate end as amount
    from t0 left join rates on rates.src = t0.src and rates.target = t0.target and rates.date = t0.date
  )
  select coalesce(sum(amount) filter (where amount > 0), 0), coalesce(-sum(amount) filter (where amount < 0), 0) from r
$$;
