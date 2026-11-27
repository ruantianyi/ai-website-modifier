# ARCHITECTURE — AI Website Modifier

How the pieces fit, and the invariants every change must preserve.

## Runtime map

```text
popup (React) ──AWM_* runtime──▶ background service worker ◀──AWM_*── content script(s)
     │                                    │  ▲                         │  ▲
     │ tabs.sendMessage (picker/preview)  │  │ (relay fallback)         │  │ window.postMessage relay
     ▼                                    ▼  │                         ▼  │
content script                     chrome.storage                  dashboard webpage
```

- **Popup** (`src/popup/App.tsx` + `api.ts`) is a thin client. All AI,
  storage, heal, and DNR work happens in the background worker so the
  popup can close mid-flow without losing anything.
- **Content scripts** own the DOM: element picker, cleaned snapshots,
  style-tag cascade (global < site < path + preview), heal probes,
  clutter hiding, live safety checks, and the dashboard bridge.
- **Background** (`src/background/service-worker.ts`) is stateless: every
  handler re-reads storage. It owns the AWM_* protocol, generation
  pipeline calls, version writes, heal orchestration, DNR sync,
  badges, menus, and notifications.

## Protocols

- **AWM_*** (`type`-tagged JSON) is the primary protocol in both
  directions. Content responses use the `{ ok, value }` / `{ ok: false,
  error }` envelope; background responses return raw payloads (the
  popup client also accepts the envelope form).
- **adblock:*** routes to `src/adblock/bridge.ts handleAdblockMessage`.
- **RESTYLE_*** is a compatibility shim for the options pages only
  (`LIST/STYLES`, `SAVE/DELETE`, `GET_ADBLOCK_STATS`); the old popup is gone.
- Legacy `restyle:*` (`kind`-tagged) messages from stale pre-update tabs
  are ignored.

## Single sources of truth

1. **User preferences**: the v1 blob (`restyle_settings_v1`, sync area,
   `src/shared/settings.ts`). `src/heal/settings.ts` and
   `src/adblock/modes.ts` are thin bridges that map v1 onto runtime
   shapes (legacy local keys are read-fallbacks, written as mirrors).
   Never add a second preference store.
2. **Styles**: `restyle:rules:<domain>` (`DomainRules`, `src/storage/rules.ts`).
   One fixed rule id per cascade layer (`awm-layer-*`); saves replace the
   layer. Domain `*` holds the global layer. There is no other style store.
3. **History**: `restyle:versions:<domain>` (`src/storage/versions.ts`).
   Saves, heals, imports, and restores all push snapshots; restore pushes
   a safety snapshot first, so everything is undoable.
4. **Runtime layer state** is derived: content re-reads the canonical
   stores on `AWM_REFRESH`; the background broadcasts refreshes after
   every mutation instead of tracking tab state.
5. **AI routing**: `generateFix()` (`src/ai/router.ts`) is the only
   generation entry point. Cloud keys come from `restyle_key_*` (local
   area, BYOK); custom endpoints from `restyle_*_baseurl` (mirrored from
   v1 settings). Every output passes JSON repair → CSS sanitize →
   don't-break-the-site check with autofix. JS is never executed by the
   extension — only CSS applies; withheld JS is disclosed in warnings.

## Safety layers (in order)

1. Strict system prompt (CSS-first, scoped selectors, no critical targets).
2. `sanitizeCSS` — breakouts/script vectors rejected wholesale, tracker
   hosts and unknown `@import`s stripped.
3. `checkAndFix` (static, pre-apply) — critical-selector analysis with
   hiding-declaration autofix; dangerous JS blocked.
4. `checkForBreakage` (live, post-apply) — computed-style breakage
   detection on auth/commerce/media/controls/overlays.
5. `planAutofix`/`applyAutofixPlan` — minimal repair (strip declarations
   → disable rule → restore version), always versioned first.

## Settings precedence

Per-site entries (`perSite.sites`) AND with globals: restyle enabled =
`defaultEnabled` (or entry), auto-heal = global AND entry, adblock =
global mode AND entry AND allowlist AND protected-URL rules. The content
script enforces the restyle switch on every refresh; the background
enforces the rest on navigation.

## Cloud (optional)

- Public gallery: `designs` + `votes` + `reports` + `install_events`
  (`schema.sql`), CSS-only uploads, RLS public-read/auth-write.
- Private sync: `user_styles` (`migration_user_styles.sql`), owner-only
  RLS, last-writer-wins per domain (`src/shared/sync.ts`, plain REST).
- The extension signs in via Supabase email OTP in Settings → Account;
  the dashboard uses the JS SDK (Google OAuth + magic link). No account
  is ever required for local features.
- Dashboard → extension control uses a content-script postMessage relay
  gated by an origin allowlist (`awm_dashboard_origins`, Sharing
  settings) plus a manage-only message allowlist. No generation or
  picking is exposed over the relay.
