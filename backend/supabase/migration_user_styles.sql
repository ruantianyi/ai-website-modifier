-- AI Website Modifier — migration: private per-user style sync.
--
-- Run AFTER backend/supabase/schema.sql in the Supabase SQL editor.
-- The `user_styles` table holds each user's OWN browser styles for
-- cross-device sync. Unlike `designs` (public gallery), rows here are
-- strictly owner-only via RLS: nobody else can read or write them.
--
-- Payload shape (managed by the extension, mirrored by the dashboard):
--   rules    -> DomainRules JSON  { domain, rules: [...], updatedAt }
--   versions -> VersionEntry[] JSON (capped at 10, newest first)

create table if not exists public.user_styles (
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- Canonical site key, e.g. "github.com".
  domain text not null
    constraint user_styles_domain_format check (domain ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'),
  rules jsonb not null default '{"rules":[]}'::jsonb,
  versions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, domain)
);

create index if not exists user_styles_user_idx on public.user_styles (user_id);
create index if not exists user_styles_updated_idx on public.user_styles (updated_at desc);

drop trigger if exists user_styles_touch on public.user_styles;
create trigger user_styles_touch
  before update on public.user_styles
  for each row execute function public.touch_updated_at();

alter table public.user_styles enable row level security;

-- Owner-only: no public reads, no cross-user access.
drop policy if exists "users manage own styles" on public.user_styles;
create policy "users manage own styles"
  on public.user_styles for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- API role grants (RLS above still gates every row to its owner).
grant select, insert, update, delete on public.user_styles to authenticated, service_role;
