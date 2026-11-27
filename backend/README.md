# ReStyle AI backend (Supabase)

## Setup

1. Create a Supabase project (free tier is fine).
2. Run `supabase/schema.sql` in the SQL editor (tables + RLS + RPCs + screenshots bucket).
3. Enable Auth providers: Google + Email (magic link). No extra backend code needed.
4. Copy the project URL + anon key into `dashboard/.env`.

## Files

- `supabase/schema.sql` — `profiles`, `designs`, `votes`, `reports`,
  `install_events`, rating/report triggers, `register_install` + `mark_freshness`
  RPCs, RLS policies, `screenshots` storage bucket.
- `supabase/client.ts` — typed client: auth (Google/email, optional),
  list/search/discover-top-per-site, publish (CSS-only, scanned), vote,
  1-click install counting, reports, freshness. Offline-safe via
  `isCloudEnabled()`. Needs `npm i @supabase/supabase-js` in the consumer.
- `supabase/scan.ts` — publish-time stylesheet scan. Rejects JS, script tags,
  `javascript:` URLs, `expression()`, non-CSS `@import`, and friends.
  Shared by the dashboard and any other publisher.
