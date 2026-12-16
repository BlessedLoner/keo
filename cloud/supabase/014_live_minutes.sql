-- Keo Cloud, update 14: Live mode's own daily minutes (approved 16 December 2026).
-- Run once in Supabase → SQL Editor → New query → paste → Run. Safe to run again.
--
-- Live mode keeps the microphone open while the user works, so it gets its own daily allowance instead
-- of using "Keo's voice" minutes: Free 5, Pro 60, Creator 60, Max 120 minutes a day. Its cost still comes
-- out of the plan's monthly AI allowance, which protects the margins.
-- Change them any time in Table Editor → plans → features → live_minutes.

alter table public.usage_daily add column if not exists live_seconds integer not null default 0;

create or replace function public.add_live_seconds(p_user uuid, p_day date, p_seconds integer)
returns void language sql security definer set search_path = public as $$
  insert into public.usage_daily (user_id, day, live_seconds)
  values (p_user, p_day, greatest(0, p_seconds))
  on conflict (user_id, day) do update set live_seconds = usage_daily.live_seconds + excluded.live_seconds;
$$;
revoke all on function public.add_live_seconds(uuid, date, integer) from public, anon, authenticated;

update public.plans set features = features || '{"live_minutes": 5}'::jsonb where id = 'free' and not (features ? 'live_minutes');
update public.plans set features = features || '{"live_minutes": 60}'::jsonb where id = 'pro' and not (features ? 'live_minutes');
update public.plans set features = features || '{"live_minutes": 60}'::jsonb where id = 'creator' and not (features ? 'live_minutes');
update public.plans set features = features || '{"live_minutes": 120}'::jsonb where id = 'max' and not (features ? 'live_minutes');

notify pgrst, 'reload schema';
