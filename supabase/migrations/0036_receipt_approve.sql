-- A later bank charge that matches spending already filed from an approved receipt.
-- The row stays in the list and is left out of totals, so the same money is not counted twice.
alter table public.transactions
  add column if not exists duplicate_of uuid references public.transactions (id) on delete set null;

create index if not exists transactions_duplicate_of on public.transactions (duplicate_of) where duplicate_of is not null;
