-- Keo Cloud, update 15: forms on published sites.
-- Run once in Supabase → SQL Editor → New query → paste → Run. Safe to run again.
--
-- A contact, booking or sign-up form on <name>.heykeo.com sends to /_keo/form. Keo Cloud keeps each
-- message here and emails it to the site's owner. Only Keo Cloud (its service key) reads or writes it.

create table if not exists public.site_messages (
  id bigint generated always as identity primary key,
  slug text not null references public.published_sites (slug) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  form text not null default 'Contact form',
  fields jsonb not null default '{}'::jsonb,
  -- A one-day code of the visitor (not their address), only for the "too many messages" limit.
  visitor text not null default '',
  emailed boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists site_messages_slug_time on public.site_messages (slug, created_at desc);
create index if not exists site_messages_visitor on public.site_messages (slug, visitor, created_at desc);

-- Only Keo Cloud's service key may touch it (no policies = nobody else).
alter table public.site_messages enable row level security;
revoke all on public.site_messages from anon, authenticated;

notify pgrst, 'reload schema';
