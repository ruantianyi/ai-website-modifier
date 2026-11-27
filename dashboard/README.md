# ReStyle AI dashboard

Local-first gallery: **My Designs** (offline) · **Discover** (top-3 per site) · **Files**.

## Run

```sh
cd dashboard
npm install
npm run dev     # http://localhost:5174
```

Works fully offline with no account: designs and files live in `localStorage`.

## Cloud (optional)

```sh
cp .env.example .env
# fill VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY, restart dev server
```

Then sign in (Google or email magic link) to publish, vote, report, and sync.
Publishing shares **CSS only** — private JS never leaves the device (scan in
`../backend/supabase/scan.ts` runs before every publish).
