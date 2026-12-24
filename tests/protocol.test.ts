import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Cross-layer message contract: every AWM_* command the popup or the
 * background worker sends to a content script must have a matching
 * `case` in src/content/content.ts. This test fails loudly on the
 * exact drift that once broke live preview (PREVIEW_SET vs PREVIEW_CSS).
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8');

function contentCases(): Set<string> {
  const src = read('src/content/content.ts');
  const out = new Set<string>();
  for (const m of src.matchAll(/case '(AWM_[A-Z_]+)'/g)) out.add(m[1]);
  return out;
}

/** AWM_* literals passed as message `type` in a file. */
function sentTypes(rel: string): Set<string> {
  const src = read(rel);
  const out = new Set<string>();
  for (const m of src.matchAll(/type: '(AWM_[A-Z_]+)'/g)) out.add(m[1]);
  return out;
}

// Background-received (popup/content -> worker) message types. Add new
// router cases here AND in service-worker.ts routeMessage.
const RUNTIME_RECEIVED = new Set([
  'AWM_GENERATE',
  'AWM_PREVIEW_SET',
  'AWM_PREVIEW_CLEAR',
  'AWM_SAVE',
  'AWM_UNDO',
  'AWM_VERSIONS_LIST',
  'AWM_VERSION_RESTORE',
  'AWM_SITE_GET',
  'AWM_SITE_SET',
  'AWM_SHARED_TOP',
  'AWM_SHARED_APPLY',
  'AWM_AUTH_STATUS',
  'AWM_ENGINE_INFO',
  'AWM_ENGINE_SET',
  'AWM_REPORT',
  'AWM_HEAL_PROPOSALS',
  'AWM_HEAL_APPROVE',
  'AWM_HEAL_DISMISS',
  'AWM_CAPTURE_SCREENSHOT',
  'AWM_PICKED',
  'AWM_HEAL_REPORT',
  'AWM_CONTENT_ERROR',
  'AWM_SYNC_NOW',
  'AWM_SYNC_STATE',
  'AWM_DASHBOARD_LIST',
  'AWM_AUTO_SUPPORTED',
  'AWM_AUTO_START',
  'AWM_AUTO_STOP',
  'AWM_AUTO_STATE',
  'AWM_AUTO_CLOSE_TABS',
  'AWM_AUTO_SCRIPT',
]);

describe('content-script message contract', () => {
  it('routes every popup -> tab command to a real content case', () => {
    const cases = contentCases();
    expect(cases.size).toBeGreaterThan(15);
    // api.ts sends to tabs directly (tabsSend) and to the worker (runtimeCall).
    const src = read('src/popup/api.ts');
    const direct = new Set<string>();
    for (const m of src.matchAll(/tabsSend\(tabId, \{ type: '(AWM_[A-Z_]+)'/g)) {
      direct.add(m[1]);
    }
    expect(direct.size).toBeGreaterThan(0);
    for (const type of direct) {
      expect(cases.has(type), `content.ts handles ${type}`).toBe(true);
    }
  });

  it('routes every background -> tab command to a real content case', () => {
    const cases = contentCases();
    const sent = sentTypes('src/background/service-worker.ts');
    // Everything the worker sends that is not a received type must be content-bound.
    const contentBound = [...sent].filter((t) => !RUNTIME_RECEIVED.has(t));
    expect(contentBound.length).toBeGreaterThan(5);
    for (const type of contentBound) {
      expect(cases.has(type), `content.ts handles ${type}`).toBe(true);
    }
  });

  it('keeps the runtime-received allowlist in sync with the router', () => {
    const router = read('src/background/service-worker.ts');
    for (const type of RUNTIME_RECEIVED) {
      expect(router.includes(`case '${type}'`), `router handles ${type}`).toBe(true);
    }
  });
});
