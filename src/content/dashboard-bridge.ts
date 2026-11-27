/**
 * AI Website Modifier — dashboard bridge (content-script side).
 *
 * Lets the standalone dashboard webpage control the local extension
 * (list/apply/save styles, versions, sync) via window.postMessage relay:
 *
 *   dashboard page  --postMessage-->  content script  --runtime-->  background
 *
 * SECURITY: only pages whose origin is allowlisted answer. The allowlist
 * lives in chrome.storage.local (`awm_dashboard_origins`, editable in the
 * extension's Sharing settings) and defaults to local dashboard dev
 * servers. Unknown origins are silently ignored. Only an explicit
 * allowlist of read/manage message types is relayed — generation and
 * picker control stay popup-only.
 */

import { RESTYLE_VERSION } from '../shared/types.js';
import { sendToBackground } from './messages.js';
import { awmStorage } from './storage.js';

const ORIGINS_KEY = 'awm_dashboard_origins';

const DEFAULT_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
];

/** Dashboard-relayable background requests (manage-only, no generation). */
const ALLOWED_TYPES = new Set([
  'AWM_SITE_GET',
  'AWM_SITE_SET',
  'AWM_VERSIONS_LIST',
  'AWM_VERSION_RESTORE',
  'AWM_UNDO',
  'AWM_SAVE',
  'AWM_SYNC_NOW',
  'AWM_SYNC_STATE',
  'AWM_DASHBOARD_LIST',
]);

async function allowedOrigins(): Promise<string[]> {
  try {
    const stored = await awmStorage.get<unknown>(ORIGINS_KEY);
    if (Array.isArray(stored)) {
      const list = stored.filter((o): o is string => typeof o === 'string' && !!o.trim());
      if (list.length > 0) return list;
    }
  } catch {
    /* fall through to defaults */
  }
  return [...DEFAULT_ORIGINS];
}

interface DashboardRequest {
  source?: unknown;
  id?: unknown;
  type?: unknown;
  payload?: unknown;
}

async function handleEvent(event: MessageEvent): Promise<void> {
  const data = event.data as DashboardRequest | null;
  if (!data || typeof data !== 'object') return;
  if (data.source !== 'awm-dashboard') return;
  if (typeof data.id !== 'string' || !data.id) return;
  if (typeof data.type !== 'string' || !data.type) return;
  // Untrusted pages get no answer at all (no oracle for probing).
  if (!allowedOriginsCache || !allowedOriginsCache.includes(event.origin)) {
    const origins = await allowedOrigins();
    allowedOriginsCache = origins;
    setTimeout(() => {
      allowedOriginsCache = null;
    }, 60_000);
    if (!origins.includes(event.origin)) return;
  }

  const respond = (ok: boolean, payload?: unknown, error?: string): void => {
    try {
      window.postMessage(
        { source: 'awm-extension', id: data.id, ok, ...(ok ? { payload } : { error }) },
        event.origin,
      );
    } catch {
      /* page gone — ignore */
    }
  };

  if (data.type === 'AWM_DASHBOARD_HELLO') {
    respond(true, { version: RESTYLE_VERSION });
    return;
  }
  if (!ALLOWED_TYPES.has(data.type)) {
    respond(false, undefined, `Unsupported dashboard request: ${data.type}`);
    return;
  }
  try {
    const payload =
      data.payload && typeof data.payload === 'object'
        ? (data.payload as Record<string, unknown>)
        : {};
    const result = await sendToBackground<unknown>({ type: data.type, ...payload }, 25000);
    respond(true, result);
  } catch (err) {
    respond(false, undefined, err instanceof Error ? err.message : String(err));
  }
}

let allowedOriginsCache: string[] | null = null;
let started = false;

/** Start relaying dashboard requests. Idempotent. */
export function startDashboardBridge(): void {
  if (started) return;
  started = true;
  try {
    window.addEventListener('message', (event) => {
      void handleEvent(event).catch(() => undefined);
    });
  } catch {
    /* no window (tests) — bridge stays off */
  }
}
