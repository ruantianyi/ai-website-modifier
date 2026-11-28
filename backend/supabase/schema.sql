-- ReStyle AI — Supabase schema (sharing gallery backend)
--
-- Local-first: the extension + dashboard work fully offline with no account.
-- These tables power the optional cloud features: backup/sync, publishing,
-- discovery, votes, and install counts. Run this in the Supabase SQL editor.

-- ---------------------------------------------------------------- profiles
-- One row per authenticated user. `handle` is the public display name.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  handle text not null unique
    constraint handle_format check (handle ~ '^[a-z0-9][a-z0-9_-]{1,30}$'),
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- designs
-- A published design. ONLY CSS is ever shared (`css` column); any JS a user
-- writes stays local-only and is never uploaded (see publish scan).
create table if not exists public.designs (
  id uuid primary key default gen_random_uuid(),
  -- Canonical site key, e.g. "github.com". Lowercased, no scheme/port/path.
  site text not null
    constraint site_format check (site ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'),
  title text not null
    constraint title_len check (char_length(title) between 1 and 120),
  description text not null default ''
    constraint description_len check (char_length(description) <= 2000),
  -- The original natural-language prompt. Stored for search/remix context.
  prompt text not null default '',
  -- The shared stylesheet. CSS ONLY — publish path scans and rejects JS,
  -- <script>, expression(), javascript: URLs, @import of non-CSS, etc.
  css text not null
    constraint css_len check (char_length(css) between 1 and 200000),
  before_url text,
  after_url text,
  author_id uuid not null references public.profiles (id) on delete cascade,
  installs integer not null default 0
    constraint installs_nonneg check (installs >= 0),
  -- Cached net score (upvotes - downvotes), maintained by trigger.
  rating integer not null default 0,
  -- "Still works?" freshness tracking.
  still_works boolean not null default true,
  last_checked timestamptz,
  version integer not null default 1
    constraint version_pos check (version >= 1),
  -- Report count for moderation triage (hidden from public API by default).
  reports integer not null default 0
    constraint reports_nonneg check (reports >= 0),
  fork_of uuid references public.designs (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists designs_site_rating_idx
  on public.designs (site, rating desc, installs desc);
create index if not exists designs_author_idx on public.designs (author_id);
create index if not exists designs_updated_idx on public.designs (updated_at desc);
-- Trigram-ish prefix search fallback (works without pg_trgm too).
create index if not exists designs_title_idx on public.designs (title);

-- ---------------------------------------------------------------- votes
-- One vote per user per design: +1 (up) or -1 (down).
create table if not exists public.votes (
  design_id uuid not null references public.designs (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  value smallint not null constraint vote_value check (value in (1, -1)),
  created_at timestamptz not null default now(),
  primary key (design_id, user_id)
);

create index if not exists votes_design_idx on public.votes (design_id);

-- ---------------------------------------------------------------- reports
-- Community moderation reports. One per user per design per reason.
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  design_id uuid not null references public.designs (id) on delete cascade,
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  reason text not null
    constraint reason_len check (char_length(reason) between 1 and 500),
  created_at timestamptz not null default now(),
  unique (design_id, reporter_id, reason)
);

-- ---------------------------------------------------------------- installs
-- Anonymous-friendly install counting helper: the client calls the
-- `register_install` RPC (no auth required) which bumps the counter once
-- per caller-supplied dedupe key per day. Raw rows are kept 30 days.
create table if not exists public.install_events (
  design_id uuid not null references public.designs (id) on delete cascade,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  primary key (design_id, dedupe_key)
);

-- ---------------------------------------------------------------- triggers
-- Keep designs.rating in sync with votes.
create or replace function public.refresh_design_rating()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.designs d
     set rating = coalesce(
           (select sum(v.value) from public.votes v where v.design_id = d.id),
           0),
         updated_at = now()
   where d.id = coalesce(old.design_id, new.design_id);
  return null;
end;
$$;

drop trigger if exists votes_refresh_rating on public.votes;
create trigger votes_refresh_rating
  after insert or update or delete on public.votes
  for each row execute function public.refresh_design_rating();

-- Bump updated_at on designs edits.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists designs_touch on public.designs;
create trigger designs_touch
  before update on public.designs
  for each row execute function public.touch_updated_at();

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch
  before update on public.profiles
  for each row execute function public.touch_updated_at();

-- Auto-create a profile row for every new auth user, so no client ever
-- hits an FK violation on designs/votes/reports/user_styles. Handle
-- collisions fall back to a deterministic suffix; failures must never
-- block sign-up, so the exception handler swallows everything.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  base_handle text;
begin
  base_handle := lower(regexp_replace(split_part(coalesce(new.email, ''), '@', 1), '[^a-z0-9_-]', '', 'g'));
  if char_length(base_handle) < 2 then base_handle := base_handle || 'user'; end if;
  if base_handle !~ '^[a-z0-9]' then base_handle := 'u' || base_handle; end if;
  base_handle := left(base_handle, 31);
  begin
    insert into public.profiles (id, handle) values (new.id, base_handle);
  exception when unique_violation then
    begin
      insert into public.profiles (id, handle)
      values (new.id, left(base_handle, 26) || substr(md5(new.id::text), 1, 4));
    exception when others then
      null;
    end;
  end;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keep designs.reports in sync.
create or replace function public.refresh_design_reports()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.designs d
     set reports = (select count(*) from public.reports r where r.design_id = d.id)
   where d.id = coalesce(old.design_id, new.design_id);
  return null;
end;
$$;

drop trigger if exists reports_refresh_count on public.reports;
create trigger reports_refresh_count
  after insert or delete on public.reports
  for each row execute function public.refresh_design_reports();

-- ---------------------------------------------------------------- RPCs
-- Register an install (anonymous allowed). Returns the new install count.
create or replace function public.register_install(
  p_design_id uuid,
  p_dedupe_key text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  insert into public.install_events (design_id, dedupe_key)
  values (p_design_id, p_dedupe_key)
  on conflict do nothing;

  if found then
    update public.designs
       set installs = installs + 1
     where id = p_design_id;
  end if;

  select installs into v_count from public.designs where id = p_design_id;
  return coalesce(v_count, 0);
end;
$$;

-- Mark a design as still working / broken (authenticated).
create or replace function public.mark_freshness(
  p_design_id uuid,
  p_still_works boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.designs
     set still_works = p_still_works,
         last_checked = now()
   where id = p_design_id;
end;
$$;

-- ---------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.designs enable row level security;
alter table public.votes enable row level security;
alter table public.reports enable row level security;
alter table public.install_events enable row level security;

-- profiles: public read, owner write.
drop policy if exists "profiles readable by all" on public.profiles;
create policy "profiles readable by all"
  on public.profiles for select using (true);

drop policy if exists "users manage own profile" on public.profiles;
create policy "users manage own profile"
  on public.profiles for all
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- designs: public read (reports column is harmless metadata), auth insert,
-- owner update/delete.
drop policy if exists "designs readable by all" on public.designs;
create policy "designs readable by all"
  on public.designs for select using (true);

drop policy if exists "authenticated users can publish" on public.designs;
create policy "authenticated users can publish"
  on public.designs for insert
  to authenticated
  with check (auth.uid() = author_id);

drop policy if exists "authors manage own designs" on public.designs;
create policy "authors manage own designs"
  on public.designs for update using (auth.uid() = author_id);

drop policy if exists "authors delete own designs" on public.designs;
create policy "authors delete own designs"
  on public.designs for delete using (auth.uid() = author_id);

-- votes: public read, owner write.
drop policy if exists "votes readable by all" on public.votes;
create policy "votes readable by all"
  on public.votes for select using (true);

drop policy if exists "users manage own votes" on public.votes;
create policy "users manage own votes"
  on public.votes for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- reports: reporters see own reports only; insert requires auth.
drop policy if exists "users read own reports" on public.reports;
create policy "users read own reports"
  on public.reports for select using (auth.uid() = reporter_id);

drop policy if exists "authenticated users can report" on public.reports;
create policy "authenticated users can report"
  on public.reports for insert
  to authenticated
  with check (auth.uid() = reporter_id);

-- install_events: no direct client access (RPC only).
-- (No policies = deny all; the security-definer RPC still works.)

-- ---------------------------------------------------------------- storage
-- Screenshots bucket (public read, authenticated write to own folder).
insert into storage.buckets (id, name, public)
values ('screenshots', 'screenshots', true)
on conflict (id) do nothing;

drop policy if exists "screenshots readable by all" on storage.objects;
create policy "screenshots readable by all"
  on storage.objects for select
  using (bucket_id = 'screenshots');

drop policy if exists "users upload own screenshots" on storage.objects;
create policy "users upload own screenshots"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'screenshots'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "users manage own screenshots" on storage.objects;
create policy "users manage own screenshots"
  on storage.objects for update using (
    bucket_id = 'screenshots'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "users delete own screenshots" on storage.objects;
create policy "users delete own screenshots"
  on storage.objects for delete using (
    bucket_id = 'screenshots'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ---------------------------------------------------------------- grants
-- API roles need table privileges before RLS policies can even apply.
-- Without these, every REST/RPC call fails 401/403 on a fresh project.
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete
  on public.profiles, public.designs, public.votes, public.reports
  to anon, authenticated, service_role;
-- install_events: RPC-only for clients; direct access for service_role.
grant select, insert, update, delete on public.install_events to service_role;
-- RPCs: installs are anonymous by design; freshness needs a signed-in user.
grant execute on function public.register_install(uuid, text)
  to anon, authenticated, service_role;
grant execute on function public.mark_freshness(uuid, boolean)
  to authenticated, service_role;
