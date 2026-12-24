/**
 * AI Website Modifier — popup API client.
 *
 * Typed bridge from the popup UI to the background worker (generation,
 * storage, versions, sharing, auth) and to the page content script
 * (element picker, live preview). MV3-safe: structured messages only,
 * no eval, no remote code. Works with `chrome.*` (Chrome) and
 * `browser.*` (Firefox) and degrades gracefully outside the extension.
 *
 * Background protocol (message `type` -> response):
 *   AWM_GENERATE        {prompt, mode, site?, selector?, tabId} -> GenerateResult
 *   AWM_PREVIEW_SET     {tabId, css, js} -> void (relay fallback)
 *   AWM_PREVIEW_CLEAR   {tabId} -> void (relay fallback)
 *   AWM_SAVE            {site, tabId, prompt, mode, selector?, css, js} -> VersionEntry | {version}
 *   AWM_UNDO            {site, tabId} -> {restored} | boolean
 *   AWM_VERSIONS_LIST   {site} -> VersionEntry[] | {versions}
 *   AWM_VERSION_RESTORE {site, tabId, versionId} -> void
 *   AWM_SITE_GET        {site} -> {enabled, hasActiveStyle}
 *   AWM_SITE_SET        {site, tabId, enabled} -> {enabled, hasActiveStyle}
 *   AWM_SHARED_TOP      {site, limit} -> SharedDesign[] | {designs}
 *   AWM_SHARED_APPLY    {site, tabId, designId} -> void
 *   AWM_AUTH_STATUS     {} -> {signedIn, email?}
 *   AWM_ENGINE_INFO     {} -> EngineInfo {mode, localModelId, localBackend, providers, localDownloaded}
 *   AWM_ENGINE_SET      {mode?, providerId?, localModelId?} -> EngineInfo
 *   AWM_AUTO_START      {goal, startUrl, maxSteps, closeOnDone} -> void
 *   AWM_REPORT          {site, url, description} -> HealOutcome {status, ...}
 * Responses may use the {ok:true,data} / {ok:false,error,code} envelope
 * or return the payload raw; both are accepted.
 *
 * Content-script protocol (via tabs.sendMessage, must match src/content/content.ts):
 *   AWM_PICK_START    {} -> void (pick is delivered via storage key awm_pending_target)
 *   AWM_PREVIEW_CSS   {css} -> void (CSS-only: generated JS is never executed)
 *   AWM_CLEAR_PREVIEW {} -> void
 */

import type {
  ActiveTabInfo,
  AuthStatus,
  GenerateRequest,
  GenerateResult,
  PickedTarget,
  RiskSummary,
  SafetyWarning,
  ScopeMode,
  SharedDesign,
  SiteState,
  VersionEntry,
} from './types';

export class ApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* Extension API access (chrome.* with browser.* fallback, no deps)      */
/* ------------------------------------------------------------------ */

// Minimal structural view of the WebExtension APIs we use. Explicit `any`
// keeps this file dependency-free (no @types/chrome) and every access is
// guarded at runtime.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyApi = any;

function extApis(): { chromeApi: AnyApi; browserApi: AnyApi } {
  const g = globalThis as unknown as { chrome?: AnyApi; browser?: AnyApi };
  return { chromeApi: g.chrome, browserApi: g.browser };
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ApiError('TIMEOUT', message)), ms);
  });
  return Promise.race([promise, timeout]).then(
    (value) => {
      if (timer !== undefined) clearTimeout(timer);
      return value;
    },
    (err: unknown) => {
      if (timer !== undefined) clearTimeout(timer);
      throw err;
    },
  );
}

interface EnvelopeOk {
  ok: true;
  data: unknown;
}

interface EnvelopeErr {
  ok: false;
  error?: unknown;
  code?: unknown;
}

async function runtimeCall<T>(
  type: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 20000,
): Promise<T> {
  const { chromeApi, browserApi } = extApis();
  const message: Record<string, unknown> = { type, source: 'awm-popup', ...payload };

  const fire = async (): Promise<unknown> => {
    if (browserApi?.runtime?.sendMessage) {
      return await browserApi.runtime.sendMessage(message);
    }
    const send = chromeApi?.runtime?.sendMessage;
    if (typeof send !== 'function') {
      throw new ApiError(
        'NO_RUNTIME',
        'Extension runtime is unavailable. Open this popup from the toolbar on a web page.',
      );
    }
    return await new Promise((resolve, reject) => {
      try {
        send.call(chromeApi.runtime, message, (response: unknown) => {
          const lastError = chromeApi?.runtime?.lastError as { message?: string } | undefined;
          if (lastError) {
            reject(new ApiError('RUNTIME_ERROR', lastError.message ?? 'Extension runtime error.'));
          } else {
            resolve(response);
          }
        });
      } catch (err) {
        reject(new ApiError('RUNTIME_ERROR', err instanceof Error ? err.message : String(err)));
      }
    });
  };

  const response = (await withTimeout(
    fire(),
    timeoutMs,
    `The background worker did not answer "${type}" in time. Try again.`,
  )) as EnvelopeOk | EnvelopeErr | T | null | undefined;

  if (response !== null && typeof response === 'object' && 'ok' in (response as object)) {
    const envelope = response as EnvelopeOk | EnvelopeErr;
    if (envelope.ok === false) {
      throw new ApiError(
        typeof envelope.code === 'string' ? envelope.code : 'BACKGROUND_ERROR',
        typeof envelope.error === 'string' && envelope.error
          ? envelope.error
          : 'Background request failed.',
      );
    }
    return (envelope as EnvelopeOk).data as T;
  }
  // Lenient: accept raw (non-envelope) payloads too.
  return response as T;
}

async function tabsSend<T>(
  tabId: number,
  message: Record<string, unknown>,
  timeoutMs = 8000,
): Promise<T> {
  const { chromeApi, browserApi } = extApis();
  const fire = async (): Promise<unknown> => {
    if (browserApi?.tabs?.sendMessage) {
      return await browserApi.tabs.sendMessage(tabId, message);
    }
    const send = chromeApi?.tabs?.sendMessage;
    if (typeof send !== 'function') throw new ApiError('NO_TABS', 'Tab messaging is unavailable.');
    return await new Promise((resolve, reject) => {
      try {
        send.call(chromeApi.tabs, tabId, message, (response: unknown) => {
          const lastError = chromeApi?.runtime?.lastError as { message?: string } | undefined;
          if (lastError) {
            reject(new ApiError('NO_CONTENT', lastError.message ?? 'Cannot reach the page.'));
          } else {
            resolve(response);
          }
        });
      } catch (err) {
        reject(new ApiError('NO_CONTENT', err instanceof Error ? err.message : String(err)));
      }
    });
  };
  try {
    return (await withTimeout(
      fire(),
      timeoutMs,
      'The page did not answer in time. Reload the page and retry.',
    )) as T;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'NO_CONTENT') {
      throw new ApiError(
        'NO_CONTENT',
        'Cannot reach this page. Reload the tab and try again (the content script may not be injected yet).',
      );
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Tabs + site keys                                                     */
/* ------------------------------------------------------------------ */

export async function getActiveTab(): Promise<ActiveTabInfo | null> {
  const { chromeApi, browserApi } = extApis();
  let tabs: Array<{ id?: unknown; url?: unknown; title?: unknown }> = [];
  try {
    if (browserApi?.tabs?.query) {
      tabs = (await browserApi.tabs.query({
        active: true,
        currentWindow: true,
      })) as typeof tabs;
    } else if (typeof chromeApi?.tabs?.query === 'function') {
      tabs = await new Promise((resolve) => {
        try {
          chromeApi.tabs.query({ active: true, currentWindow: true }, (result: unknown) => {
            resolve(Array.isArray(result) ? result : []);
          });
        } catch {
          resolve([]);
        }
      });
    }
  } catch {
    return null;
  }
  const tab = tabs[0];
  if (!tab || typeof tab.id !== 'number') return null;
  return {
    id: tab.id,
    url: typeof tab.url === 'string' ? tab.url : '',
    title: typeof tab.title === 'string' ? tab.title : '',
  };
}

const SITE_KEY_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/** Canonical site key for an http(s) page URL, or undefined for chrome://, about:, etc. */
export function siteKeyForUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    const host = parsed.hostname.trim().toLowerCase().replace(/\.$/, '');
    return SITE_KEY_RE.test(host) ? host : undefined;
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ */
/* Storage (chrome.storage.local with safe fallbacks)                   */
/* ------------------------------------------------------------------ */

const memoryStore = new Map<string, unknown>();

async function storageGet<T>(key: string): Promise<T | undefined> {
  const { chromeApi, browserApi } = extApis();
  try {
    if (browserApi?.storage?.local?.get) {
      const out = (await browserApi.storage.local.get(key)) as Record<string, unknown>;
      return out?.[key] as T | undefined;
    }
    const get = chromeApi?.storage?.local?.get;
    if (typeof get === 'function') {
      const out = await new Promise<Record<string, unknown>>((resolve) => {
        try {
          get.call(chromeApi.storage.local, key, (result: unknown) => {
            resolve((result as Record<string, unknown>) ?? {});
          });
        } catch {
          resolve({});
        }
      });
      return out[key] as T | undefined;
    }
  } catch {
    /* fall through to localStorage / memory */
  }
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw != null) return JSON.parse(raw) as T;
  } catch {
    /* ignore */
  }
  return memoryStore.get(key) as T | undefined;
}

async function storageSet(key: string, value: unknown): Promise<void> {
  const { chromeApi, browserApi } = extApis();
  try {
    if (browserApi?.storage?.local?.set) {
      await browserApi.storage.local.set({ [key]: value });
      return;
    }
    const set = chromeApi?.storage?.local?.set;
    if (typeof set === 'function') {
      await new Promise<void>((resolve) => {
        try {
          set.call(chromeApi.storage.local, { [key]: value }, () => resolve());
        } catch {
          resolve();
        }
      });
      return;
    }
  } catch {
    /* fall through */
  }
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
  memoryStore.set(key, value);
}

async function storageRemove(key: string): Promise<void> {
  const { chromeApi, browserApi } = extApis();
  try {
    if (browserApi?.storage?.local?.remove) {
      await browserApi.storage.local.remove(key);
      return;
    }
    const remove = chromeApi?.storage?.local?.remove;
    if (typeof remove === 'function') {
      await new Promise<void>((resolve) => {
        try {
          remove.call(chromeApi.storage.local, key, () => resolve());
        } catch {
          resolve();
        }
      });
      return;
    }
  } catch {
    /* fall through */
  }
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    /* ignore */
  }
  memoryStore.delete(key);
}

/* ------------------------------------------------------------------ */
/* Element picker (delivered via storage: the popup closes on click)     */
/* ------------------------------------------------------------------ */

const PENDING_TARGET_KEY = 'awm_pending_target';

function isPickedTarget(value: unknown): value is PickedTarget {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.selector === 'string' &&
    v.selector.length > 0 &&
    typeof v.label === 'string' &&
    typeof v.pickedAt === 'number'
  );
}

export async function getPendingTarget(): Promise<PickedTarget | null> {
  const stored = await storageGet<PickedTarget>(PENDING_TARGET_KEY);
  return stored && isPickedTarget(stored) ? stored : null;
}

export async function clearPendingTarget(): Promise<void> {
  await storageRemove(PENDING_TARGET_KEY);
}

/**
 * Ask the content script to start its click-to-pick overlay, then close the
 * popup: clicking into the page would close it anyway, and the pick is read
 * back from storage when the popup reopens.
 */
export async function startElementPicker(tabId: number): Promise<void> {
  // A new pick supersedes any stored target: if the user cancels this pick,
  // reopening the popup must not resurrect the previous target.
  await clearPendingTarget().catch(() => undefined);
  await tabsSend(tabId, { type: 'AWM_PICK_START', source: 'awm-popup' });
  globalThis.close();
}

/* ------------------------------------------------------------------ */
/* Prompt drafts (per site)                                             */
/* ------------------------------------------------------------------ */

export function draftKeyFor(site: string): string {
  return `awm_draft_${site}`;
}

export async function loadDraft(site: string): Promise<string> {
  const value = await storageGet<string>(draftKeyFor(site));
  return typeof value === 'string' ? value : '';
}

export async function saveDraft(site: string, prompt: string): Promise<void> {
  if (!prompt) {
    await storageRemove(draftKeyFor(site));
  } else {
    await storageSet(draftKeyFor(site), prompt.slice(0, 2000));
  }
}

/* ------------------------------------------------------------------ */
/* Generation + preview + save                                          */
/* ------------------------------------------------------------------ */

function isSafetyWarning(value: unknown): value is SafetyWarning {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.reason === 'string' &&
    (v.severity === 'info' || v.severity === 'warn' || v.severity === 'blocked')
  );
}

function isRiskSummary(value: unknown): value is RiskSummary {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.level === 'safe' || v.level === 'caution' || v.level === 'dangerous') &&
    typeof v.summary === 'string' &&
    Array.isArray(v.warnings) &&
    typeof v.autofixApplied === 'boolean'
  );
}

const DEFAULT_RISK: RiskSummary = {
  level: 'safe',
  summary: 'No safety issues reported.',
  warnings: [],
  autofixApplied: false,
};

interface GeneratePayload {
  css?: unknown;
  js?: unknown;
  warnings?: unknown;
  risk?: unknown;
  explanation?: unknown;
  model?: unknown;
  blocked?: unknown;
}

function normalizeGenerateResult(data: GeneratePayload): GenerateResult {
  return {
    css: typeof data.css === 'string' ? data.css : '',
    js: typeof data.js === 'string' ? data.js : '',
    warnings: Array.isArray(data.warnings) ? data.warnings.filter(isSafetyWarning) : [],
    risk: isRiskSummary(data.risk) ? data.risk : { ...DEFAULT_RISK },
    explanation: typeof data.explanation === 'string' ? data.explanation : '',
    model: typeof data.model === 'string' && data.model ? data.model : 'AI model',
    blocked: data.blocked === true,
  };
}

export async function generateDesign(request: GenerateRequest): Promise<GenerateResult> {
  // No short timeout: first-run local generation downloads ~800 MB of
  // weights plus single-threaded CPU inference (a few seconds per token
  // with no cross-origin isolation for MV3 pages — 256 tokens can take
  // ~25 min on a slow CPU). The progress-bearing offscreen 'alive' ticker
  // keeps the worker alive; the 60-min cap only bounds true hangs.
  const data = await runtimeCall<GeneratePayload>(
    'AWM_GENERATE',
    {
      prompt: request.prompt,
      mode: request.mode,
      ...(request.site ? { site: request.site } : {}),
      ...(request.selector ? { selector: request.selector } : {}),
      tabId: request.tabId,
    },
    3600000,
  );
  return normalizeGenerateResult(data ?? {});
}

export interface GenerateProgress {
  active: boolean;
  progress?: { percent?: unknown; status?: unknown; modelId?: unknown };
}

/** Latest engine progress for an in-flight generation (null when idle). */
export async function getGenerateProgress(tabId: number): Promise<GenerateProgress | null> {
  const data = await runtimeCall<GenerateProgress>('AWM_GENERATE_PROGRESS', { tabId }, 8000);
  return data ?? null;
}

/** Abort an in-flight generation. Best-effort: late completions are dropped. */
export async function cancelGenerate(tabId: number): Promise<boolean> {
  try {
    const data = await runtimeCall<{ cancelled?: unknown }>('AWM_GENERATE_CANCEL', { tabId }, 8000);
    return (data as { cancelled?: unknown } | null)?.cancelled === true;
  } catch {
    return false;
  }
}

export async function setPreview(tabId: number, css: string, js: string): Promise<void> {
  void js; // CSS-only execution: generated JS is disclosed in the UI, never injected.
  try {
    await tabsSend(tabId, { type: 'AWM_PREVIEW_CSS', source: 'awm-popup', css });
  } catch {
    // Fall back to a background relay (some pages only accept relayed previews).
    await runtimeCall('AWM_PREVIEW_SET', { tabId, css, js }, 10000);
  }
}

export async function clearPreview(tabId: number): Promise<void> {
  try {
    await tabsSend(tabId, { type: 'AWM_CLEAR_PREVIEW', source: 'awm-popup' });
  } catch {
    await runtimeCall('AWM_PREVIEW_CLEAR', { tabId }, 10000);
  }
}

export interface SaveRequest {
  site: string;
  tabId: number;
  prompt: string;
  mode: ScopeMode;
  selector?: string;
  css: string;
  js: string;
}

function isVersionEntry(value: unknown): value is VersionEntry {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.createdAt === 'number' &&
    typeof v.label === 'string' &&
    (v.scope === 'page' || v.scope === 'element') &&
    typeof v.cssLength === 'number'
  );
}

export async function saveDesign(request: SaveRequest): Promise<VersionEntry> {
  const data = await runtimeCall<unknown>('AWM_SAVE', { ...request }, 20000);
  const candidate =
    data !== null && typeof data === 'object' && 'version' in (data as object)
      ? (data as { version?: unknown }).version
      : data;
  if (!isVersionEntry(candidate)) {
    throw new ApiError('BAD_RESPONSE', 'Save succeeded but returned an invalid version.');
  }
  return candidate;
}

export async function undoLastChange(site: string, tabId: number): Promise<{ restored: boolean }> {
  const data = await runtimeCall<unknown>('AWM_UNDO', { site, tabId }, 15000);
  if (typeof data === 'boolean') return { restored: data };
  if (data !== null && typeof data === 'object' && 'restored' in (data as object)) {
    return { restored: (data as { restored?: unknown }).restored !== false };
  }
  return { restored: false };
}

export async function listVersions(site: string): Promise<VersionEntry[]> {
  const data = await runtimeCall<unknown>('AWM_VERSIONS_LIST', { site }, 15000);
  const list =
    Array.isArray(data) || data === null || typeof data !== 'object'
      ? data
      : (data as { versions?: unknown }).versions;
  return Array.isArray(list) ? list.filter(isVersionEntry) : [];
}

export async function restoreVersion(
  site: string,
  tabId: number,
  versionId: string,
): Promise<void> {
  await runtimeCall('AWM_VERSION_RESTORE', { site, tabId, versionId }, 15000);
}

/* ------------------------------------------------------------------ */
/* Site state                                                           */
/* ------------------------------------------------------------------ */

interface SitePayload {
  enabled?: unknown;
  hasActiveStyle?: unknown;
}

export async function getSiteState(site: string): Promise<SiteState> {
  try {
    const data = await runtimeCall<SitePayload>('AWM_SITE_GET', { site }, 10000);
    return {
      site,
      enabled: data?.enabled !== false,
      hasActiveStyle: data?.hasActiveStyle === true,
    };
  } catch {
    return { site, enabled: true, hasActiveStyle: false };
  }
}

export async function setSiteEnabled(
  site: string,
  tabId: number,
  enabled: boolean,
): Promise<SiteState> {
  const data = await runtimeCall<SitePayload | boolean>(
    'AWM_SITE_SET',
    { site, tabId, enabled },
    15000,
  );
  if (typeof data === 'boolean') return { site, enabled: data, hasActiveStyle: false };
  const payload = (data ?? {}) as SitePayload;
  return {
    site,
    enabled: typeof payload.enabled === 'boolean' ? payload.enabled : enabled,
    hasActiveStyle: payload.hasActiveStyle === true,
  };
}

/* ------------------------------------------------------------------ */
/* Shared designs                                                       */
/* ------------------------------------------------------------------ */

function isSharedDesign(value: unknown): value is SharedDesign {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.title === 'string' &&
    typeof v.author === 'string' &&
    typeof v.installs === 'number' &&
    typeof v.description === 'string' &&
    typeof v.css === 'string'
  );
}

export async function getSharedDesigns(site: string): Promise<SharedDesign[]> {
  const data = await runtimeCall<unknown>('AWM_SHARED_TOP', { site, limit: 3 }, 15000);
  const list =
    Array.isArray(data) || data === null || typeof data !== 'object'
      ? data
      : (data as { designs?: unknown }).designs;
  return (Array.isArray(list) ? list : []).filter(isSharedDesign).slice(0, 3);
}

export async function applySharedDesign(
  site: string,
  tabId: number,
  designId: string,
): Promise<void> {
  await runtimeCall('AWM_SHARED_APPLY', { site, tabId, designId }, 20000);
}

/* ------------------------------------------------------------------ */
/* Auth + reports + navigation                                          */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Engine info (model picker)                                             */
/* ------------------------------------------------------------------ */

export interface EngineProviderInfo {
  id: string;
  label: string;
  model: string;
}

export type EngineMode = 'auto' | 'cloud' | 'local';

export interface FeatureCloudInfo {
  adVisionActive: boolean;
  autoBrowseLabel: string;
  autoBrowseCloud: boolean;
}

export interface EngineInfo {
  mode: EngineMode;
  localModelId: string;
  localBackend: string;
  providers: EngineProviderInfo[];
  localDownloaded: string[];
  featureCloud?: FeatureCloudInfo;
}

export interface EnginePatch {
  mode?: EngineMode;
  providerId?: string;
  localModelId?: string;
}

function isEngineInfo(value: unknown): value is EngineInfo {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.mode === 'auto' || v.mode === 'cloud' || v.mode === 'local') &&
    typeof v.localModelId === 'string' &&
    typeof v.localBackend === 'string' &&
    Array.isArray(v.providers) &&
    Array.isArray(v.localDownloaded)
  );
}

/** Engine snapshot for the model picker (never contains API key values). */
export async function getEngineInfo(): Promise<EngineInfo> {
  const data = await runtimeCall<unknown>('AWM_ENGINE_INFO', {}, 10000);
  if (!isEngineInfo(data)) throw new ApiError('BAD_RESPONSE', 'Engine info unavailable.');
  return data;
}

/** Apply an engine patch; resolves with the updated snapshot. */
export async function setEngine(patch: EnginePatch): Promise<EngineInfo> {
  const data = await runtimeCall<unknown>('AWM_ENGINE_SET', { ...patch }, 15000);
  if (!isEngineInfo(data)) throw new ApiError('BAD_RESPONSE', 'Engine update failed.');
  return data;
}

/** Start Auto Browse in its own tab group from the popup chat bar. */
export async function startAutoBrowse(input: { goal: string; startUrl: string }): Promise<void> {
  await runtimeCall('AWM_AUTO_START', {
    goal: input.goal,
    startUrl: input.startUrl,
    maxSteps: 40,
    closeOnDone: false,
  }, 15000);
}

export async function getAuthStatus(): Promise<AuthStatus> {
  const data = await runtimeCall<{ signedIn?: unknown; email?: unknown }>(
    'AWM_AUTH_STATUS',
    {},
    10000,
  );
  return {
    signedIn: data?.signedIn === true,
    ...(typeof data?.email === 'string' && data.email ? { email: data.email } : {}),
  };
}

/** Heal outcome returned by the background for a breakage report. */
export type ReportOutcomeStatus = 'skipped' | 'healthy' | 'proposed' | 'healed' | 'failed';

export interface ReportOutcome {
  status: ReportOutcomeStatus;
}

export async function reportBroken(input: {
  site: string;
  url: string;
  description: string;
}): Promise<ReportOutcome> {
  const data = await runtimeCall<ReportOutcome>('AWM_REPORT', { ...input }, 15000);
  if (data && typeof data === 'object' && typeof data.status === 'string') return data;
  return { status: 'healed' };
}

/** Open the options page scrolled to a section (e.g. '#ai-model'). */
export function openOptionsAt(hash: string): void {
  const { chromeApi, browserApi } = extApis();
  try {
    const getURL =
      typeof chromeApi?.runtime?.getURL === 'function'
        ? (p: string) => chromeApi.runtime.getURL(p) as string
        : typeof browserApi?.runtime?.getURL === 'function'
          ? (p: string) => browserApi.runtime.getURL(p) as string
          : null;
    if (getURL) {
      const url = getURL(`options.html${hash}`);
      if (browserApi?.tabs?.create) {
        void browserApi.tabs.create({ url });
        return;
      }
      if (typeof chromeApi?.tabs?.create === 'function') {
        chromeApi.tabs.create({ url });
        return;
      }
    }
  } catch {
    /* fall through to openOptionsPage */
  }
  openOptionsPage();
}

export function openOptionsPage(): void {
  const { chromeApi, browserApi } = extApis();
  try {
    if (typeof browserApi?.runtime?.openOptionsPage === 'function') {
      void browserApi.runtime.openOptionsPage();
      return;
    }
    if (typeof chromeApi?.runtime?.openOptionsPage === 'function') {
      chromeApi.runtime.openOptionsPage();
      return;
    }
  } catch {
    /* fall through to a best-effort tab open below */
  }
  try {
    const url =
      typeof chromeApi?.runtime?.getURL === 'function'
        ? chromeApi.runtime.getURL('src/options/options.html')
        : 'src/options/options.html';
    if (browserApi?.tabs?.create) {
      void browserApi.tabs.create({ url });
    } else if (typeof chromeApi?.tabs?.create === 'function') {
      chromeApi.tabs.create({ url });
    } else {
      globalThis.open(url, '_blank', 'noopener');
    }
  } catch {
    /* no navigation surface available */
  }
}
