# AI Website Modifier

Fix any website's UI with **one prompt**. Describe the change in plain language —
*"hide Shorts, make it dark and compact"* — and the AI generates the fix, previews
it live, and remembers it: the same fix applies site-wide, on every visit.

Version 0.1.0 · Manifest V3 · Chrome + Firefox · local-first (works fully offline).

## What it does

- **1-prompt UI fix** — per-tab side panel (Chrome/Edge) with Home / Chat /
  Auto Browse / Find a look views (Firefox uses a popup), plus a
  click-any-element picker (whole-page or single-element mode). The Chat bar
  has a Mode selector (Auto default — the AI picks Modify website vs Auto
  Browse, or both) and a model selector pill. The AI reads your prompt, a
  cleaned DOM snapshot, and a screenshot, then generates CSS (any JS the model
  suggests is shown in the UI but never applied — CSS only, by design).
- **Live preview** — Before/After toggle, Undo, and a *Don't break the site*
  gate: if a fix hides a login, checkout, or video control, it warns and
  auto-repairs the CSS instead of applying it.
- **Remembers everything** — saved per domain (per path when needed), applied
  site-wide with generalized selectors (stable semantic hooks, never brittle
  XPaths or hashed classes). Full version history with 1-click restore.
- **Auto-heal** — detects when a site update breaks a saved mod (stale
  selectors, broken layout, or your "Report broken"), re-runs the AI with the
  original prompt + fresh DOM, verifies the result, and files the old version
  as backup. Settings: ON/OFF, every-visit/daily/weekly, auto re-apply vs ask
  first (ask-first proposals wait in Settings), notify on fix.
- **AI ad + clutter blocker** — OFF/Light/Aggressive modes: declarativeNetRequest
  blocklists (32 ad + 86 aggressive + 42 tracker rules) plus on-page AI
  detection of sponsored posts, popups, cookie walls, and clutter. Login,
  checkout, paywalls, and players are never touched. 1-click disable per site,
  per-site allowlist. Opt-in **AI visual ad detection** sends screenshot tiles
  of the whole page (look-ahead order) plus suspicious elements to the chosen
  model; cloud/API-key use needs screenshot consent ticked in Settings
  (expires after 30 days, and the home view shows an indicator while sending
  online); the on-device model never sends screenshots.
- **Every AI provider (BYOK)** — OpenAI, Anthropic, Gemini, Mistral, Groq,
  Together, OpenRouter, DeepSeek, xAI, Cohere, Fireworks, Perplexity, Azure
  OpenAI, any OpenAI-compatible endpoint, plus local Ollama / LM Studio.
  Keys stay in this browser and go straight to the provider — never to us.
- **Local models ($0, offline)** — Chrome built-in Gemini Nano, WebLLM, and
  Transformers.js with clear RAM tiers (2–4 / 4–8 / 8–16 / 16+ GB), download
  size/progress, and over-RAM warnings. Weak local output auto-falls back to
  your cloud keys when configured.
- **Accounts + sharing (optional)** — private by default; sign in (email code
  in the extension, Google or email on the dashboard) only for cross-device
  sync and publishing. Public gallery with site,
  prompt, before/after shots, author, installs, rating, still-works votes,
  and versions. In-extension Top-3 for the current site, plus **Ask AI to
  find a public mod** — describe what you want and the AI picks the best
  community mod for the site.
- **Companion dashboard webpage** — local-first gallery (My Designs, Discover,
  Files) that can also **drive the installed extension straight from the page**
  (apply/toggle styles, versions, sync) once you allowlist its origin.
- **Anonymous auto-browse (Chrome)** — an AI agent that browses in its own
  "AI Browse" tab group with human-indistinguishable input: debugger-level
  trusted mouse/keyboard (never synthetic events), curved paths with ≤5px
  cursor inaccuracy and no teleports, typing rhythm with corrected typos
  (or paste), ≤15px scroll inaccuracy, idle micro-drifts, human-like breaks
  up to a minute every 5–15 minutes, and zero artifacts or automation
  metadata in driven tabs. Driven tabs also masquerade as active and
  focused to the website (visibility, focus, idle state) while you keep
  working in other windows — OS focus never leaves what you are doing.
  Hard rails: never touches passwords, logins,
  payments, or captchas. Manage it in Settings → Auto Browse.

## Install (load unpacked)

Build first (see below), then:

**Chrome / Edge / Brave**

1. Open `chrome://extensions` (`edge://extensions` in Edge).
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select the `dist/` folder.
4. Pin *AI Website Modifier* and click it on any page (`Ctrl+Shift+E`).

**Firefox**

1. Run `npm run build:firefox`, then open `about:debugging`.
2. **This Firefox → Load Temporary Add-on** → pick any file in `dist-firefox/`.
3. Temporary add-ons unload on restart; repeat to reload.

## Development

Requires Node.js ≥ 18.

```sh
npm install          # install dependencies
npm run dev          # watch-mode rebuild into dist/
npm run build        # Chrome/production build into dist/
npm run build:firefox# Firefox build into dist-firefox/
npm run typecheck    # tsc --noEmit (must be clean)
npm test             # vitest unit suite (210+ tests)
npm run smoke        # validate build output (manifest, pages, rulesets)
npm run icons        # regenerate extension icons (dependency-free)
```

The dashboard is a separate Vite app in `dashboard/`:

```sh
cd dashboard && npm install && npm run dev     # serves on :5174
cd dashboard && npm run build                  # production build
```

## AI setup

### Online or on-device?

Chat/Modify + Auto-Heal can send page screenshots and content online when a
cloud model is picked — as do Auto Browse observations and AI ad-detection
tiles. Auto-Heal, AI ad detection, and Auto Browse each have their own model
picker in Settings (Chat/default, API provider, or on-device). The chat bar
says **Online model…** or **On-device model: nothing leaves this browser** at
point of use.

### Appearance

Light mode is the default; switch to dark or system in
Settings → Appearance.

### Bring your own key (any provider)

1. Open the panel → **Settings** → **AI Model**.
2. The providers list sits collapsed behind **Show all providers** — open it,
   toggle on any provider, paste its key, done. Type any model name to
   search a built-in database of dozens of models and pick it — or add
   **unlimited custom endpoints** (custom OpenAI-compatible, Azure, Ollama,
   LM Studio), each with its own keys, and reorder them by priority.
   Per-model keys and endpoint overrides are supported per provider.
3. With several keys saved, Auto mode tries them in your priority order until
   one succeeds. Keys live only in `chrome.storage.local` (`restyle_key_*`,
   `restyle_custom_key_*`, `restyle_model_*`).

### Local models (no key, offline)

Type to search **Settings → AI Model → Local model**: 21 models from
135M to 9B covering ~300 MB to ~5.5 GB downloads (plus
Chrome built-in Nano when available). The app recommends by your device's
RAM tier and warns when a model needs more RAM than you have. Each entry has
a **Download** button showing size and progress, plus a Cancel button; a
failed or cancelled download
leaves nothing behind — weights re-download from the source on demand.
Edge has no built-in Gemini Nano (Chrome-only), so Edge users download the
free offline model or add a key.
Tiny models (quality ≤ 2) go compact-first — a short prompt with a
ranked 6-selector menu (body/html excluded unless the prompt targets the
whole page) — capped at 256 tokens and browser-tuned sampling (0.2):
single-threaded WASM manages a few seconds per token, so the cap keeps
runs inside the 60-minute generation ceiling, and the menu plus
deterministic sampling keep 1B output on the rails.
With no keys and no local model, generation explains exactly what to set up.

How it works, all inside the extension (no programs to install on your PC):

- **Chrome built-in (Gemini Nano)** when the browser ships it — zero download.
- **Transformers.js (WASM)** otherwise: the inference runtime and the
  `ort/` WebAssembly binaries ship inside the extension, the engine runs in
  a hidden offscreen document (service workers lack the APIs and lifetime
  for multi-minute inference), and model weights download once from
  Hugging Face, then live in Cache Storage for fully offline reuse.
- Default WASM model: **Llama 3.2 1B Instruct (q4, ~800 MB)** — best for
  simple prompts; tiny models get a simplified "raw CSS is fine" instruction
  and the local parser accepts raw CSS when JSON fails. Weak output still
  falls back to your cloud keys when configured, else explains the BYOK
  switch. Larger WebLLM GPU models stay available where WebGPU exists.
- **Ollama / LM Studio** remain supported as keyless local endpoints for
  power users (set the URL, and the Ollama model tag by RAM tier, in
  AI settings) — but they are optional, never required.

Diagnostics: open
`chrome-extension://<id>/ai-offscreen.html?selftest=1&model=<id>&prompt=<text>`
to run one real in-extension generation (also used by the live E2E).

## Cloud setup (optional gallery + sync)

Skip this for offline use. To enable publishing, discovery, votes, and
cross-device sync:

1. Create a free project at [supabase.com](https://supabase.com).
2. In the SQL editor run `backend/supabase/schema.sql`, then
   `backend/supabase/migration_user_styles.sql` (private sync table).
3. Enable Auth providers (Google OAuth and/or email).
4. Extension: **Settings → Account** → paste the Supabase URL + anon key,
   then sign in with an email code.
5. Dashboard: set `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` in
   `dashboard/.env` (see `.env.example`) and restart. Without them the
   dashboard stays in offline mode.
6. To drive the extension from a hosted dashboard, add its origin in the
   extension's **Sharing → Dashboard webpage control** (local dev servers
   are allowed by default).

Security: only CSS is ever uploaded (publish path scans and refuses JS and
dangerous constructs); auth is entirely Supabase Auth; synced styles are
owner-only via RLS.

## Project structure

```text
src/
  manifest.chrome.json / .firefox.json  per-browser MV3 manifests (source)
  popup.html / options.html             React entry pages (built to dist root)
  background/        service worker: AWM_* protocol, generation, heal, DNR, badge
  content/           picker, snapshot, style/version appliers, heal probe,
                     clutter hider, safety checker wiring, dashboard bridge
  popup/             toolbar popup (React): generate, preview, versions, finder
  options/           settings page (React): heal, adblock, models, account…
  shared/            settings (canonical v1), domains, selectors, sync, modfinder
  ai/                universal providers, local models, prompts, safety gates, router
  heal/              breakage detection + heal runner (ask/auto)
  safety/            live breakage checker + minimal-repair autofix
  adblock/           DNR rulesets (light/aggressive/trackers), modes, bridge
  storage/           typed chrome.storage.local layer + rules + versions
backend/supabase/    schema.sql, user-styles migration, client, publish scanner
dashboard/           Vite + React webpage: gallery, publishing, extension control
tests/               vitest unit tests (210+)
scripts/             build.mjs, smoke.mjs, make-icons.mjs
docs/                manual QA checklist
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for message protocols, storage layout,
and the single-source-of-truth rules every module follows.

## Troubleshooting

- **Build fails** — `npm install` first, check `node --version` (≥ 18), then
  `npm run typecheck` for the real error.
- **"Manifest missing"** — you picked the wrong folder: `dist/` (Chrome) or
  `dist-firefox/` (Firefox), after building.
- **Styles don't apply** — check the per-site toggle in the popup and
  Settings → Per-Site. `chrome://`, `about:`, store, and `file://` pages
  can't be styled by design.
- **AI errors** — 401 means a wrong/revoked key; "no providers" means add a
  key or pick a local model in Settings → AI Model.
- **Local model won't load** — needs disk (~800 MB) + RAM for the weights;
  try a smaller model or Chrome built-in Nano. WebGPU is only needed for the
  WebLLM entries; the Transformers.js entry runs on WASM CPU.
- **Gallery empty / offline** — Supabase isn't configured; see Cloud setup.
- **Firefox lost the add-on** — temporary add-ons unload on restart; reload
  via `about:debugging`.
- **Auto Browse unavailable** — anonymous auto-browse is Chrome-only:
  Firefox has no debugger API for trusted input, so the section shows an
  unsupported notice there instead of driving detectably.
