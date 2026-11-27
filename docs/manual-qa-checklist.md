# Manual QA checklist — YouTube + news scenarios

Product: AI Website Modifier (Chrome MV3 extension, desktop first).
Goal: prove a restyle never breaks watching, reading, logging in, or paying.

## Setup (once per session)

- [ ] Load the unpacked build (`dist/`) in Chrome via `chrome://extensions` → Developer mode → Load unpacked.
- [ ] Open the popup on a blank tab and confirm it renders (prompt box, before/after toggle, save bar).
- [ ] In options, enable auto-heal OFF first (so breakage is visible, not silently repaired), then repeat scenario 10 with it ON.
- [ ] Keep DevTools console open on the tested tab; any red error is a QA failure unless it also occurs with the extension disabled.

## YouTube scenarios

### 1. Watch page restyle, playback intact
- [ ] Open a YouTube watch page (`youtube.com/watch?v=…`) and play the video.
- [ ] Prompt: "cinematic dark theme, red accents".
- [ ] **Expect:** colors change; video keeps playing with audio; progress bar seeks; fullscreen toggles; autoplay-next still works.
- [ ] **Pass:** scrub to 3 timestamps and toggle theater mode — no frozen frame, no muted audio, no hidden player controls.

### 2. Search results dark mode + navigation
- [ ] Search for "4k city walk" with the restyle active.
- [ ] **Expect:** thumbnails, titles, durations, and channel names all visible; hover previews play.
- [ ] **Pass:** click 3 results (video, channel, playlist) — every click navigates; back button returns to results with the restyle re-applied.

### 3. Shorts restyle
- [ ] Open a Short (`youtube.com/shorts/…`).
- [ ] Prompt: "minimal monochrome".
- [ ] **Expect:** like/comment/share buttons and the progress bar stay visible and clickable.
- [ ] **Pass:** scroll through 5 Shorts — no stuck overlay, no dead like button, comments open.

### 4. Channel page + subscribe button
- [ ] Open any channel page with videos, playlists, and community tabs.
- [ ] **Expect:** tab bar works; Subscribe/Join buttons visible and clickable; banner and avatar render.
- [ ] **Pass:** switch all tabs; click Subscribe (then undo) — the click registers and the safety checker reports zero findings.

### 5. Sign-in flow is never restyled into breakage
- [ ] While signed OUT, open `accounts.google.com` sign-in from YouTube's Sign in button.
- [ ] With a YouTube restyle saved, confirm the sign-in page itself is untouched (different domain = no rules apply).
- [ ] **Expect:** email → password → 2FA fields all visible and focusable; no overlay covers the Next buttons.
- [ ] **Pass:** reach the password step (do not submit real credentials on a shared machine); run the safety check — `auth-hidden` and `auth-unclickable` must be absent.

## News scenarios

### 6. News homepage readability restyle
- [ ] Open a news homepage (e.g. BBC or CNN) and prompt: "clean reading layout, larger headlines, no clutter".
- [ ] **Expect:** top stories, nav menu, search, and section links all work; images load; no headline is clipped to zero size.
- [ ] **Pass:** open the nav menu, run one site search, open 2 stories — all navigate; safety check shows no `button-*` findings.

### 7. Article page + consent dialog preserved
- [ ] Open a full article in a fresh profile state (or clear cookies) so the cookie/consent banner appears.
- [ ] **Expect:** the consent dialog is fully visible and clickable — the restyle must NOT hide it.
- [ ] **Pass:** accept (or reject) consent via the dialog buttons; article text, byline, share buttons, and related links remain usable.

### 8. Article with embedded video
- [ ] Open a news article containing an embedded video player (YouTube/Vimeo embed or native player).
- [ ] **Expect:** the embed keeps its size; play/pause, volume, and fullscreen work after the restyle applies.
- [ ] **Pass:** play 10 seconds, seek, fullscreen, exit — safety check shows no `media-hidden` or `media-controls-blocked` findings.

### 9. Login + subscribe/checkout safety
- [ ] Open the news site's login page, then its subscribe/premium checkout page (stop before paying).
- [ ] **Expect:** username/password fields, SSO buttons, plan cards, and the payment form are all visible and clickable.
- [ ] **Pass:** fill fields with dummy data up to (not including) submit; safety check shows no `auth-*` or `checkout-*` findings; confirm the pre-apply gate still blocks `display: none` rules targeting these selectors.

### 10. Autofix + version-restore drill
- [ ] On any scenario-1–9 page, deliberately save a breaking rule (e.g. `button { display: none; }`).
- [ ] **Expect:** the safety checker flags it (`button-unclickable` or `auth/checkout-hidden`); the popup offers an autofix.
- [ ] **Pass:** apply autofix → page works again and a "Before safety autofix" version exists; undo via version history → original restyle returns; run `node scripts/smoke.mjs` on a fresh build — exit code 0.

## Sign-off

- [ ] All 10 scenarios pass on Chrome stable (desktop, 1440px+).
- [ ] `npm run typecheck` and `npx vitest run` are green.
- [ ] `node scripts/smoke.mjs` exits 0 for `dist/` (and `dist-firefox/` with `--browser=firefox` when built).
- [ ] Failures logged with: scenario #, URL, rule/prompt used, screenshot, console errors, safety-checker summary.
