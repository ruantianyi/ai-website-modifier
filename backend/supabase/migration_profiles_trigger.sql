-- AI Website Modifier — migration: auto-create profiles on signup.
--
-- Backfills the handle_new_user trigger for databases created from an
-- older schema.sql that lacked it. Safe to run multiple times.
-- Run AFTER backend/supabase/schema.sql in the Supabase SQL editor.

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
