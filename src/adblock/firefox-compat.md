# Ad/Clutter Blocker — Firefox DNR Compatibility Notes

Target: Chrome MV3 first, Firefox MV3 with minimal changes (desktop).
Firefox floor is already pinned by `src/manifest.firefox.json`
(`strict_min_version: 128.0`), which is the first release with usable
`declarativeNetRequest` MV3 support.

## What is shared (no per-browser fork)

- Static rulesets `rules-light.json` (32 ad rules),
  `rules-aggressive.json` (86 rules: the light 32 plus 54 more ad-only
  rules, so modes switch XOR), and `rules-trackers.json` (42
  analytics/identity rules, layered on top when "Block trackers" is on)
  use **only** `urlFilter` matching (`||host^` domain anchors + plain
  substring path filters), `action.block`, and `priority 1|2`. No
  `regexFilter`, so no regex quota or regex-performance differences
  between engines.
- `resourceTypes` used: `script`, `image`, `xmlhttprequest`, `sub_frame`,
  `media`, `ping` — all members of the shared MV3 `ResourceType` enum on
  both browsers. `main_frame` is never targeted, so first-party pages
  always load.
- Rule counts (32/86/42) sit far below static-rule limits on either
  engine, and dynamic rules stay in single digits per allowlisted domain.
- Content-side layers (`detector.ts`, `clutter.ts`) are pure DOM + storage
  code with no browser-namespace calls; they run unchanged on Firefox.

## Handled in code (`bridge.ts`)

1. **Namespace**: DNR is resolved as
   `globalThis.chrome?.declarativeNetRequest ?? globalThis.browser?.declarativeNetRequest`.
   Firefox MV3 exposes extension APIs under `browser.*` (promise style);
   Chrome exposes `chrome.*`. Content-script messaging helpers in the same
   file apply the same `chrome ?? browser` fallback for `tabs`.
2. **`allowAllRequests` fallback**: per-site exemptions prefer the primary
   `exemptDomain()` (`allowAllRequests`, priority 1000). If that call
   rejects on an engine, `setSiteBlocking()`/`syncAdblockFromSettings()`
   fall back to `exemptDomainGranular()`: eight per-resourceType `allow`
   rules at the same priority. Removal paths clear both forms.
3. **Unknown ruleset ids**: enabling the light/aggressive rulesets retries
   without the legacy `restyle_blocklist` id when the first call rejects
   (migrated manifests), and throws a descriptive error naming the missing
   `rule_resources` entry when the target ruleset itself is undeclared.
4. **Dynamic rules persist** via `updateDynamicRules` on both engines, so
   exemptions survive restarts without background keep-alive.

## Manifest (identical block, both browsers)

Merge `manifest-dnr.snippet.json`: add the `declarativeNetRequest`
permission and the `declarative_net_request.rule_resources` block declaring
`restyle_blocklist_light` (enabled) and `restyle_blocklist_aggressive`
(disabled). Existing `host_permissions` (`http://*/*`, `https://*/*`) are
required for DNR matching and already present. The Vite build must copy
both JSON files to `<dist>/rules/` (see the snippet's `_build_note`).

Firefox needs **no** extra manifest keys for DNR. Background stays
`background.scripts` on Firefox vs `service_worker` on Chrome (already
split per manifest); DNR rules evaluate without the background page
running on either engine.

## Deliberate non-blocks (both engines)

- `googletagmanager.com` and consent-manager hosts (OneTrust, TrustArc,
  Cookiebot, Quantcast Choice) are **not** network-blocked: blocking them
  breaks site wiring or strands banners on screen. They are handled by the
  conservative cosmetic detector instead (`cookie-banner` category, which
  requires cookie copy + an accept affordance).
- Video-player hosts (`youtube.com`, `jwplayer.com`, …) are never blocked;
  only player *analytics* pixels (`jwpltx.com`) are in the aggressive set.
- Path rules (`/ads/`, `ad-banner`, `/popunder`, `tracking-pixel`) apply to
  sub-resources only (`script`/`image`/`sub_frame`/…), never `main_frame`,
  so first-party pages whose path merely contains those strings still load.

## Verify on Firefox (manual checklist)

1. `npm run build:firefox`, then load `dist-firefox/` via
   `about:debugging → This Firefox → Load Temporary Add-on`.
2. Open `about:debugging`, inspect the extension, run in its console:
   `await browser.declarativeNetRequest.getEnabledRulesets()`
   → expect `["restyle_blocklist_light"]` on a fresh profile.
3. Toggle Aggressive in options → expect
   `["restyle_blocklist_aggressive"]` (exactly one ruleset enabled).
4. Allowlist a site in the popup → expect one new dynamic rule from
   `getDynamicRules()` (primary `allowAllRequests`, else 8 granular
   `allow` rules) and the site loading unblocked.
5. 1-click disable (site) → cosmetic `<style id="restyle-cosmetic">` gone
   from the page; 1-click disable (global) → both rulesets disabled.
6. Repeat steps 2–5 in Chrome via `chrome://extensions` for parity.

## Known limitations (documented, not bugs)

- Popup/popdown *windows* opened via `window.open` from first-party script
  cannot be reliably stopped by DNR sub-resource rules; the pop-network
  hosts feeding them (popads, popcash, propeller, adcash, exoclick,
  adsterra) are blocked instead, which neuters the payload.
- Same-domain video ads (e.g. YouTube in-stream) cannot be network-blocked
  without breaking playback and are out of scope by design.
- Safari / Firefox Android: structure is forward-compatible (static
  rulesets + content cosmetics), but neither target is wired or tested in
  this task; Safari content-blocker conversion and Android UI are separate
  work.
