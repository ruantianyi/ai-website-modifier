-- AI Website Modifier — migration: API-role GRANTs.
--
-- Backfills the grants block for databases created from an older
-- schema.sql that lacked it (RLS policies alone are not enough: without
-- table privileges every REST/RPC call fails with 401/403). Safe to run
-- multiple times — GRANT is idempotent.

grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete
  on public.profiles, public.designs, public.votes, public.reports
  to anon, authenticated, service_role;
grant select, insert, update, delete on public.install_events to service_role;
grant execute on function public.register_install(uuid, text)
  to anon, authenticated, service_role;
grant execute on function public.mark_freshness(uuid, boolean)
  to authenticated, service_role;
grant select, insert, update, delete on public.user_styles to authenticated, service_role;
