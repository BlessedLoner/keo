-- Keo Cloud, update 17: free credits are given once per person, and invite codes work.
-- Run once in Supabase → SQL Editor → New query → paste → Run. Safe to run again.
--
--   * Deleting an account and making it again gave the free trial (and an invite's credits) again.
--     Now a scrambled code (SHA-256) of the email is remembered when free credits are given. It
--     outlives the account, says nothing else, and only Keo Cloud can read it.
--   * redeem_referral failed for every valid code ("column reference rewarded is ambiguous").

create table if not exists public.free_credits_given (
  email_code text not null,
  kind text not null check (kind in ('trial', 'invite')),
  created_at timestamptz not null default now(),
  primary key (email_code, kind)
);
alter table public.free_credits_given enable row level security;
revoke all on public.free_credits_given from anon, authenticated;

-- The scrambled code of an email. ana+1@… is ana@…, and Gmail ignores dots: the same inbox is the same person.
create or replace function public.email_code(p_email text)
returns text language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(
    case when host in ('gmail.com', 'googlemail.com') then replace(name, '.', '') || '@gmail.com' else name || '@' || host end, 'UTF8')), 'hex')
  from (select split_part(split_part(lower(trim(p_email)), '@', 1), '+', 1) as name, split_part(lower(trim(p_email)), '@', 2) as host) e
  where name <> '' and host <> ''
$$;

-- Those who already had them.
insert into public.free_credits_given (email_code, kind)
select distinct public.email_code(u.email), 'trial' from auth.users u join public.studio_credits s on s.user_id = u.id
where s.trial_given and public.email_code(u.email) is not null
on conflict do nothing;
insert into public.free_credits_given (email_code, kind)
select distinct public.email_code(u.email), 'invite' from auth.users u join public.referrals r on r.user_id = u.id
where public.email_code(u.email) is not null
on conflict do nothing;

-- Notes that this person gets free credits of this kind now; false when they already had them.
create or replace function public.first_free_credits(p_user uuid, p_kind text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_code text;
begin
  select public.email_code(u.email) into v_code from auth.users u where u.id = p_user;
  if v_code is null then return true; end if;
  insert into public.free_credits_given (email_code, kind) values (v_code, p_kind) on conflict do nothing;
  return found;
end $$;

-- Gives the trial once (true when given now).
create or replace function public.give_trial(p_user uuid, p_amount integer)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_amount <= 0 then return false; end if;
  insert into public.studio_credits (user_id) values (p_user) on conflict (user_id) do nothing;
  update public.studio_credits set trial_given = true, updated_at = now() where user_id = p_user and not trial_given;
  if not found then return false; end if;
  if not public.first_free_credits(p_user, 'trial') then return false; end if;
  update public.studio_credits set bought = bought + p_amount where user_id = p_user;
  return true;
end $$;

-- Redeems a code for a new account: both get the credits (the referrer within the month's limit).
-- Fails with: no_such_code, own_code, already_referred, too_old.
create or replace function public.redeem_referral(p_user uuid, p_code text, p_amount integer, p_max_age_days integer, p_monthly_limit integer)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_ref uuid;
  v_created timestamptz;
  v_month integer;
  v_rewarded boolean;
begin
  select c.user_id into v_ref from public.referral_codes c where c.code = upper(p_code);
  if v_ref is null then raise exception 'no_such_code'; end if;
  if v_ref = p_user then raise exception 'own_code'; end if;
  if exists (select 1 from public.referrals r where r.user_id = p_user) then raise exception 'already_referred'; end if;
  select u.created_at into v_created from auth.users u where u.id = p_user;
  if v_created < now() - make_interval(days => p_max_age_days) then raise exception 'too_old'; end if;
  -- An error undoes the whole call, the note included.
  if not public.first_free_credits(p_user, 'invite') then raise exception 'already_referred'; end if;
  select count(*) into v_month from public.referrals r where r.referrer_id = v_ref and r.rewarded and r.created_at >= date_trunc('month', now());
  v_rewarded := v_month < p_monthly_limit;
  insert into public.referrals (user_id, referrer_id, credits, rewarded) values (p_user, v_ref, p_amount, v_rewarded);
  perform public.add_credits(p_user, p_amount);
  if v_rewarded then perform public.add_credits(v_ref, p_amount); end if;
  return json_build_object('credits', p_amount, 'referrer_rewarded', v_rewarded);
end $$;

revoke all on function public.email_code(text) from public, anon, authenticated;
revoke all on function public.first_free_credits(uuid, text) from public, anon, authenticated;
revoke all on function public.give_trial(uuid, integer) from public, anon, authenticated;
revoke all on function public.redeem_referral(uuid, text, integer, integer, integer) from public, anon, authenticated;

notify pgrst, 'reload schema';
