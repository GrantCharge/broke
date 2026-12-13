-- A picture on its way to the person's own AI app. It is cleared as soon as the helper picks the question up,
-- and the row itself is deleted when the answer is done. Nothing here is a saved receipt.

alter table public.ai_helpers
  add column pictures boolean not null default false;

alter table public.ai_jobs
  add column images jsonb;
