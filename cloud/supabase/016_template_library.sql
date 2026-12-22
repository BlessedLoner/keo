-- Keo Cloud, update 16: templates in the shared library, and its review list.
-- Run once in Supabase → SQL Editor → New query → paste → Run. Safe to run again.
-- Needs update 9 (the shared Edit DNA library) first.
--
-- Keo users share their learned templates (shots, rhythm, captions style, look, end card — never the
-- template video, its file name or Keo's notes) like Edit DNA. Only the gateway (service role) reads
-- or writes these tables. Entries three different users report are hidden (hidden = true); the view
-- library_review lists every reported entry, most reports first, for Keo's team to look at in
-- Table Editor (set hidden back to false to restore one, or delete it).

create table if not exists public.recipes_shared (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{6,40}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  category text not null default 'Experimental',
  tags text not null default '',
  description text not null default '' check (char_length(description) <= 400),
  rights text not null check (rights in ('own', 'licensed', 'technique-only')),
  seconds real not null default 0,
  shots integer not null default 0,
  aspect text not null default 'vertical' check (aspect in ('vertical', 'square', 'landscape')),
  recipe jsonb not null,
  saves integer not null default 0,
  hidden boolean not null default false,
  published_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists recipes_shared_listing on public.recipes_shared (saves desc, published_at desc) where not hidden;
create index if not exists recipes_shared_user_day on public.recipes_shared (user_id, published_at desc);

create table if not exists public.recipe_reports (
  shared_id text not null references public.recipes_shared (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  reason text not null default '' check (char_length(reason) <= 500),
  created_at timestamptz not null default now(),
  primary key (shared_id, user_id)
);

create or replace function public.recipe_saved(p_id text) returns void
language sql security definer set search_path = public as $$
  update public.recipes_shared set saves = saves + 1 where id = p_id;
$$;

-- Every reported entry of the library, for Keo's team.
create or replace view public.library_review with (security_invoker = true) as
  select 'edit-dna'::text as kind, s.id, s.name, s.rights, s.hidden, count(r.user_id)::int as reports,
         string_agg(left(r.reason, 120), ' | ' order by r.created_at) as reasons, max(r.created_at) as last_report
    from public.dna_shared s join public.dna_reports r on r.shared_id = s.id
   group by s.id
  union all
  select 'template'::text, s.id, s.name, s.rights, s.hidden, count(r.user_id)::int,
         string_agg(left(r.reason, 120), ' | ' order by r.created_at), max(r.created_at)
    from public.recipes_shared s join public.recipe_reports r on r.shared_id = s.id
   group by s.id;

alter table public.recipes_shared enable row level security;
alter table public.recipe_reports enable row level security;
revoke all on public.recipes_shared from anon, authenticated;
revoke all on public.recipe_reports from anon, authenticated;
revoke all on public.library_review from anon, authenticated;
revoke all on function public.recipe_saved(text) from anon, authenticated, public;
