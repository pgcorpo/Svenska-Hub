-- ============================================================
-- "Got it" = mastered forever.
-- 1. A user who marks a word "Got it" never sees it again.
-- 2. Once EVERY user (both of you) has mastered a word, it is deleted
--    from the shared vocabulary (card_progress rows cascade away).
-- Idempotent: safe to replay.
-- ============================================================

alter table public.card_progress
  add column if not exists mastered_at timestamptz;

create index if not exists idx_card_progress_word_mastered
  on public.card_progress (word_id)
  where mastered_at is not null;

-- Runs as owner so it can see every user's progress (RLS only exposes your own)
create or replace function public.delete_word_if_mastered_by_all()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  total_users int;
  mastered_users int;
begin
  if new.mastered_at is null then
    return null;
  end if;

  select count(*) into total_users from public.profiles;

  select count(distinct user_id) into mastered_users
  from public.card_progress
  where word_id = new.word_id
    and mastered_at is not null;

  if total_users > 0 and mastered_users >= total_users then
    delete from public.vocabulary where id = new.word_id;
  end if;

  return null;
end;
$$;

drop trigger if exists on_card_mastered on public.card_progress;
create trigger on_card_mastered
  after insert or update of mastered_at on public.card_progress
  for each row
  when (new.mastered_at is not null)
  execute procedure public.delete_word_if_mastered_by_all();


-- ------------------------------------------------------------
-- OPTIONAL one-time backfill (left commented out on purpose).
-- With the old binary grading, a card in state 2 (Review) means its last
-- grade was "Got it". Uncommenting this marks those as mastered, and any word
-- BOTH users already "got" will be DELETED immediately by the trigger above.
-- ------------------------------------------------------------
-- update public.card_progress
-- set mastered_at = coalesce(last_review, now())
-- where state = 2
--   and mastered_at is null;
