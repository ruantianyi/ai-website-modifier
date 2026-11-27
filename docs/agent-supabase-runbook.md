# RUNBOOK: Provision the live Supabase backend for AI Website Modifier E2E

Target reader: an AI coding agent with shell + Node.js + CDP browser
automation (same shape as this repo's `awm-e2e` harness). Follow EXACTLY.
No improvisation outside the named fallbacks. When in doubt: screenshot,
STOP, and report.

Goal: end with a tested `supabase` project plus API keys, returned as JSON
(see §8). The user is ALREADY signed in to Supabase in their main Chrome
window. You will drive THAT window (read-only except where stated).

---

## 0. Non-negotiable rules (read first, obey always)

1. **Attach, never launch.** Connect to the user's running Chrome over CDP
   (see §1). NEVER start your own Chrome for Supabase work, NEVER use a
   fresh profile — the signed-in session lives in the user's window only.
2. **Supabase URLs only.** You may navigate to `https://supabase.com/*` and
   `https://*.supabase.co/*`. No other sites, no searches, no exceptions.
3. **User tabs are sacred.** You may LIST tabs (to find Supabase). You may
   create NEW tabs for this task. You must NEVER navigate, reload, or close
   a tab you did not create. Close only tabs you created, at the very end
   (leave them open if closing risks touching anything else).
4. **Never enter credentials.** The session is already signed in. If ANY
   page asks for a password, OTP, OAuth approval, or 2FA → STOP (§9).
5. **Never pay for anything.** If ANY flow mentions trial, upgrade, credit
   card, billing, or coupon → STOP immediately (§9). Free tier only.
6. **Verify every step with a screenshot you actually READ.** After each
   navigation or click, capture a screenshot, open it with your image
   reader, and confirm the expected markers in §4–§6 BEFORE continuing.
   DOM text alone is not verification for clicks that change state.
7. **One resource, exact names.** Create exactly ONE project named per §4.
   Create ZERO other resources. Delete nothing except your own probe user
   in §7 (exact endpoint given).
8. **Secrets handling.** The anon key + service_role key go ONLY into the
   final JSON (§8) and ONE local file (`$env:TEMP\awm-supabase-live.json`).
   Never paste them anywhere else, never commit them, never print them in
   logs beyond the final handoff.
9. **Work directory.** Put YOUR scripts under `$env:TEMP\awm-sup-fresh\`
   (create it). Do NOT modify the repo at
   `C:\Users\ruant\OneDrive\Documents\Projects\AI_Website_Modifier`.

## 1. User prerequisite (THE USER DOES THIS, not you)

The user must relaunch THEIR Chrome with remote debugging so you can attach.
Give them EXACTLY these steps and WAIT for confirmation before touching CDP:

> 1. Close ALL Chrome windows completely (check the system tray — quit
>    Chrome so no `chrome.exe` remains; your tabs will restore).
> 2. Press Win+R, paste EXACTLY this, press Enter:
>    `"C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222`
>    (If that path fails, use
>    `"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222`.)
> 3. Chrome reopens with your session intact. Open a new tab to
>    `http://127.0.0.1:9222/json/version` — you should see JSON text
>    mentioning your Chrome version. Tell the agent "ready".
> 4. SECURITY: when all testing is done, fully quit Chrome and relaunch it
>    NORMALLY (without the flag). Never browse with the debug port open
>    longer than needed.

If `http://127.0.0.1:9222/json/version` is unreachable from YOUR shell →
STOP and tell the user step 1 is incomplete. Do not proceed.

## 2. Agent bootstrap (exact)

1. `mkdir $env:TEMP\awm-sup-fresh` (create if missing).
2. `GET http://127.0.0.1:9222/json/version` → expect HTTP 200 JSON with a
   `Browser` field. If not → STOP (§9, "debug port unreachable").
3. `GET http://127.0.0.1:9222/json/list` → expect a JSON array with ≥1 entry
   of `"type": "page"`. Do NOT attach yet.
4. Use the CDP helper skeleton in §10 for ALL browser work (WebSocket via
   the `ws` npm package; `npm init -y && npm i ws` inside
   `$env:TEMP\awm-sup-fresh` if `ws` is unavailable — that is the ONLY
   install allowed).

## 3. Verify the signed-in session (exact)

1. Create a NEW tab to `https://supabase.com/dashboard` (Target.createTarget).
2. Wait 5s. Screenshot. READ it. PASS markers (ALL required):
   - No login/signup/password form anywhere on screen.
   - Visible: either the projects list ("New project" button) or an
     organization view with the Supabase sidebar.
3. If you see a login wall, an SSO button as the only path, or a blank
   page after 15s → STOP (§9, "NEEDS SIGN-IN"). Do NOT attempt login.

## 4. Create exactly ONE project (exact)

Precondition: §3 passed.

1. On the dashboard tab, click the **“New project”** button. Screenshot.
2. Fill the form EXACTLY:
   - **Organization**: if exactly one organization exists, use it. If ZERO
     or MORE THAN ONE → STOP (§9, "org ambiguous") — do not guess.
   - **Name** (exact): `awm-e2e`
     - If the form rejects it as taken, use `awm-e2e-2`, then `awm-e2e-3`
       (first accepted). Record the final name.
   - **Database Password**: click the form's **Generate** (dice) button if
     present and COPY the generated value from the field. If no generate
     button exists, use a 20-char alphanumeric you invent (record it).
     Record the final password for §8 (it is not used by tests, but the
     owner must have it).
   - **Region**: select the region geographically closest to the user. If
     you cannot tell, select **East US (North Virginia)**. Record it.
   - **Plan**: **Free** must be selected. If Free is unavailable or the
     form demands payment details → STOP immediately (§9, "payment wall").
   - Postgres version / extras: leave ALL defaults untouched.
3. Click **“Create new project”** (exact button text may be “Create
   project” — click the primary create button on this form ONLY).
4. Provisioning: the project opens to a setup/progress view. Poll every
   30s for up to 10 minutes for project readiness, defined as: the left
   sidebar shows **“SQL Editor”** AND clicking the project home shows no
   “setting up / provisioning / restoring” banner. Screenshot at
   ready-state.
5. If after 10 minutes it is still provisioning → STOP (§9, "provisioning
   stuck"; include the last screenshot description).
6. Record: `projectRef` = the 20-char subdomain in the project URL
   (`https://supabase.com/dashboard/project/<ref>`).

FORBIDDEN here: inviting members, adding credit cards, enabling add-ons,
changing plan, touching any OTHER project or organization settings.

## 5. Run the SQL files (exact, in order)

File paths (read bytes verbatim with your file reader — do not retype):
1. `C:\Users\ruant\OneDrive\Documents\Projects\AI_Website_Modifier\backend\supabase\schema.sql`
2. `C:\Users\ruant\OneDrive\Documents\Projects\AI_Website_Modifier\backend\supabase\migration_user_styles.sql`

For EACH file, in order (schema.sql FIRST, migration SECOND):

1. Left sidebar → **“SQL Editor”** → **“New query”** (exact button).
2. Paste the ENTIRE file content into the editor. Verify paste: the
   editor's first line must start with `-- AI Website Modifier` (read it
   back via DOM, do not trust the keystroke).
3. Click **“Run”** (or press Ctrl+Enter with the editor focused — button
   preferred).
4. Wait up to 60s. Screenshot. READ it. PASS markers:
   - A green **“Success. No rows returned”** result banner (exact wording
     may be “Success” + “No rows returned”).
   - NO red error banner, NO red text, NO “error”/“failed”/“syntax”
     anywhere in the result panel.
5. If error text appears: screenshot, copy the FULL error text, STOP
   (§9, "sql failed: <file>"), do NOT edit the SQL, do NOT retry with
   modifications. (One clean retry with identical content is allowed if
   the error is clearly transient, e.g. “connection reset” — then STOP.)

Both files MUST pass before continuing.

## 6. Extract URL + keys (exact)

1. Left sidebar bottom → **“Project Settings”** (gear icon) → **“API”** tab.
2. Screenshot. READ it. Locate, in order:
   - **“Project URL”** → value looks like `https://<ref>.supabase.co`.
     Copy EXACTLY (no trailing slash). This is `projectUrl`.
   - **“Project API keys”** section → **`anon` / `public`** key → click
     its **Reveal** button if masked → copy the FULL `eyJ…` value. This
     is `anonKey`.
   - **`service_role`** key → click **Reveal** → copy the FULL `eyJ…`
     value. This is `serviceRoleKey`. (It bypasses RLS: handle per §0.8.)
3. Verification of copies (mandatory, no wiggle room):
   - `projectUrl` matches `^https://[a-z]{20}\.supabase\.co$` AND its
     `<ref>` equals the §4 `projectRef`.
   - `anonKey` and `serviceRoleKey` both start with `eyJ` and are
     > 100 chars, and DIFFER from each other.
   - If any check fails → re-copy once; if still failing → STOP (§9).
4. Do NOT click Regenerate/Rotate/Revoke on any key, ever.

## 7. Mandatory live verification (exact, via shell — no browser)

Run these with Node `fetch` (or curl). Base = `projectUrl`, `A` = anonKey,
`S` = serviceRoleKey. ALL must pass:

1. `GET {base}/rest/v1/designs?select=id&limit=1`
   headers `apikey: A`, `Authorization: Bearer A` → expect HTTP 200 + `[]`.
2. `POST {base}/auth/v1/admin/users` headers `apikey: S`,
   `Authorization: Bearer S`, JSON body
   `{"email":"probe+<unixseconds>@example.com","email_confirm":true,"password":"Probe-12345-abcdef"}`
   → expect HTTP 200 with JSON containing an `id` field. Record `probeId`.
3. `DELETE {base}/auth/v1/admin/users/{probeId}` with the same service
   headers → expect HTTP 200. (Leaves the project clean.)
4. If ANY returns non-2xx → STOP (§9, "api verification failed") with
   status + body. Do NOT proceed to §8.

## 8. Output contract (exact)

Write this EXACT JSON (values substituted, no extra keys, no markdown
inside values) to `$env:TEMP\awm-supabase-live.json` (UTF-8, no BOM) AND
paste the identical JSON as your final message:

```json
{
  "projectUrl": "https://<ref>.supabase.co",
  "projectRef": "<ref>",
  "anonKey": "eyJ…",
  "serviceRoleKey": "eyJ…",
  "dbPassword": "<from §4>",
  "projectName": "awm-e2e",
  "region": "<from §4>",
  "org": "<org name or slug shown during creation>",
  "verified": { "designsRead": true, "adminCreateDelete": true },
  "notes": "<one line: anything unusual, or 'clean run'>"
}
```

Then close ONLY the tabs you created (dashboard tab you opened; leave the
user's original tabs untouched) and end.

## 9. STOP protocol (exact)

On ANY stop condition above: (1) take a final screenshot and READ it;
(2) do NOTHING else in the browser (no more clicks, no navigation);
(3) reply with EXACTLY this shape and nothing else:

```text
STOPPED: <REASON CODE>
Seen: <2-4 sentences describing precisely what is on screen / what happened>
Need: <the single concrete thing that unblocks, e.g. "user signs in at supabase.com/dashboard" or "pick organization X vs Y">
```

Reason codes: `debug port unreachable` | `NEEDS SIGN-IN` | `payment wall`
| `org ambiguous` | `provisioning stuck` | `sql failed: <file>`
| `api verification failed` | `other: <10 words max>`.

## 10. CDP helper skeleton (use, do not reinvent)

Node 18+, `ws` package, all calls against `http://127.0.0.1:9222`:

```js
import WebSocket from 'ws';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cdp() {
  const info = await (await fetch('http://127.0.0.1:9222/json/version')).json();
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  let id = 0; const pending = new Map();
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id); pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
      }
    } catch { /* ignore protocol noise */ }
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const mid = ++id; pending.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  return { send, close: () => ws.close() };
}
async function newTab(cdp, url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  return { targetId, sessionId };
}
async function evaluate(cdp, sessionId, expression) {
  const out = await cdp.send('Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (out?.result && 'value' in out.result) return out.result.value;
  throw new Error('evaluate failed: ' + JSON.stringify(out).slice(0, 300));
}
async function shot(cdp, sessionId, path) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  const fs = await import('node:fs');
  fs.writeFileSync(path, Buffer.from(data, 'base64'));
}
// Click helper (buttons by exact visible text within an optional root):
// const CLICK = `(rootSel, text) => { const root = rootSel ? document.querySelector(rootSel) : document;
//   if (!root) return 'missing-root'; const b = [...root.querySelectorAll('button')]
//   .find((x) => (x.textContent || '').trim() === text);
//   if (!b || b.disabled) return 'missing-or-disabled:' + text; b.click(); return 'clicked'; }`;
// Text input helper (React-safe):
// const FILL = `(sel, v) => { const el = document.querySelector(sel); if (!el) return 'missing';
//   const p = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
//   Object.getOwnPropertyDescriptor(p, 'value').set.call(el, v);
//   el.dispatchEvent(new Event('input', { bubbles: true }));
//   el.dispatchEvent(new Event('change', { bubbles: true })); return 'filled'; }`;
// List tabs (READ-ONLY): cdp.send('Target.getTargets', {}) → targetInfos[] (type/url).
// Close ONLY your own tabs: cdp.send('Target.closeTarget', { targetId }).
```

Settle rule: after every navigation or state-changing click, `await
sleep(2500)` minimum (5s after project creation steps), then screenshot +
read before the next action. Never chain two state changes without an
intermediate read.
