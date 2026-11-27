/**
 * Dashboard <-> extension bridge client.
 *
 * Lets the standalone webpage control the local extension install:
 * connection probe, styled-site listing, enable toggles, version
 * history (list/restore/undo), saving designs straight into the
 * extension, and cloud sync. Two transports, best first:
 *
 *   1. Direct chrome.runtime (only when this page itself runs as an
 *      extension page — same code, zero config).
 *   2. window.postMessage relay through the extension's content script
 *      (works on origins allowlisted in the extension's Sharing
 *      settings; defaults to local dev servers).
 *
 * Every function throws a friendly Error when no extension answers.
 * The dashboard stays fully usable offline without it.
 */

export interface ExtSiteRow {
  domain: string;
  ruleCount: number;
  versionCount: number;
  enabled: boolean;
  updatedAt: number;
}

export interface ExtVersion {
  id: string;
  createdAt: number;
  label: string;
  scope: string;
  cssLength: number;
}

export interface ExtSyncState {
  configured: boolean;
  signedIn: boolean;
  email?: string;
}

export interface ExtSyncSummary {
  pushed: string[];
  pulled: string[];
  upToDate: number;
  at: number;
}

export class ExtBridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExtBridgeError';
  }
}

const NO_EXTENSION =
  'No extension detected. Install AI Website Modifier in this browser and allowlist this page origin in the extension’s Sharing settings.';

function directRuntime(): {
  sendMessage?: (...args: unknown[]) => unknown;
} | null {
  try {
    const g = globalThis as unknown as {
      chrome?: { runtime?: { sendMessage?: (...args: unknown[]) => unknown } };
    };
    return g.chrome?.runtime ?? null;
  } catch {
    return null;
  }
}

async function directCall<T>(type: string, payload: Record<string, unknown>): Promise<T | null> {
  const runtime = directRuntime();
  const send = runtime?.sendMessage;
  if (typeof send !== 'function') return null;
  try {
    const res = (await send({ type, ...payload })) as unknown;
    if (res === undefined || res === null) return null;
    return res as T;
  } catch {
    return null;
  }
}

let requestCounter = 0;

function relayCall<T>(
  type: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = `dash-${Date.now().toString(36)}-${(requestCounter += 1)}`;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      reject(new ExtBridgeError(NO_EXTENSION));
    }, timeoutMs);
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as {
        source?: unknown;
        id?: unknown;
        ok?: unknown;
        payload?: unknown;
        error?: unknown;
      } | null;
      if (!data || typeof data !== 'object') return;
      if (data.source !== 'awm-extension' || data.id !== id) return;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      if (data.ok === true) resolve(data.payload as T);
      else {
        reject(
          new ExtBridgeError(
            typeof data.error === 'string' && data.error ? data.error : 'Extension request failed.',
          ),
        );
      }
    };
    window.addEventListener('message', onMessage);
    try {
      window.postMessage({ source: 'awm-dashboard', id, type, payload }, window.location.origin);
    } catch (err) {
      settled = true;
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      reject(err instanceof Error ? err : new ExtBridgeError(String(err)));
    }
  });
}

async function call<T>(
  type: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 20000,
): Promise<T> {
  const direct = await directCall<T>(type, payload);
  if (direct !== null) return direct;
  return relayCall<T>(type, payload, timeoutMs);
}

/** Probe for a listening extension. Null when absent (never throws). */
export async function pingExtension(timeoutMs = 1500): Promise<{ version: string } | null> {
  try {
    if (typeof window === 'undefined') return null;
    return await relayCall<{ version: string }>('AWM_DASHBOARD_HELLO', {}, timeoutMs);
  } catch {
    try {
      const direct = await directCall<{ version: string }>('AWM_DASHBOARD_HELLO', {});
      return direct;
    } catch {
      return null;
    }
  }
}

export function listExtensionSites(): Promise<ExtSiteRow[]> {
  return call<ExtSiteRow[]>('AWM_DASHBOARD_LIST');
}

export function getExtensionSiteState(site: string): Promise<{ enabled: boolean; hasActiveStyle: boolean }> {
  return call('AWM_SITE_GET', { site });
}

export function setExtensionSiteEnabled(
  site: string,
  enabled: boolean,
): Promise<{ enabled: boolean; hasActiveStyle: boolean }> {
  return call('AWM_SITE_SET', { site, enabled });
}

export function listExtensionVersions(site: string): Promise<ExtVersion[]> {
  return call('AWM_VERSIONS_LIST', { site });
}

export function restoreExtensionVersion(site: string, versionId: string): Promise<void> {
  return call('AWM_VERSION_RESTORE', { site, versionId }).then(() => undefined);
}

export function undoExtensionChange(site: string): Promise<{ restored: boolean }> {
  return call('AWM_UNDO', { site });
}

export function saveToExtension(input: {
  site: string;
  prompt: string;
  css: string;
  name?: string;
}): Promise<ExtVersion> {
  return call('AWM_SAVE', {
    site: input.site,
    prompt: input.prompt || input.name || 'Dashboard style',
    mode: 'page',
    css: input.css,
    js: '',
  });
}

export function extensionSyncNow(): Promise<ExtSyncSummary> {
  return call('AWM_SYNC_NOW', {}, 60000);
}

export function extensionSyncState(): Promise<{
  state: ExtSyncState;
  last: { at: number; pushed: number; pulled: number } | null;
}> {
  return call('AWM_SYNC_STATE');
}
