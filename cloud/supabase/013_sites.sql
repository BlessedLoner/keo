-- Keo Cloud, update 13: published sites (a build put online at <name>.heykeo.com).
-- Run once in Supabase → SQL Editor → New query → paste → Run. Safe to run again.
--
-- The files live in a PRIVATE storage bucket "sites"; only Keo Cloud (with its service key) reads and
-- writes them, and serves each site on its own address. To take a site down: Table Editor →
-- published_sites → set taken_down to true for its row.

create table if not exists public.published_sites (
  slug text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null default '',
  version integer not null default 1,
  files text[] not null default '{}',
  bytes bigint not null default 0,
  taken_down boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists published_sites_user on public.published_sites (user_id);

-- Only Keo Cloud's service key may touch it (no policies = nobody else).
alter table public.published_sites enable row level security;

-- The private bucket for the sites' files.
insert into storage.buckets (id, name, public)
values ('sites', 'sites', false)
on conflict (id) do nothing;

notify pgrst, 'reload schema';
