/**
 * AI Website Modifier — MV3 background service worker (Chrome) /
 * background script (Firefox).
 *
 * Stateless by design (workers are killed when idle): every handler reads
 * fresh state from storage. Responsibilities:
 *   - AWM_* protocol for popup + content (generate, preview relay, save,
 *     undo, versions, site state, shared designs, auth, reports, heal)
 *   - screenshots (captureVisibleTab), picker picks, heal reports
 *   - RESTYLE_* compatibility shim for the options pages
 *   - adblock:* dispatch, DNR sync, per-navigation clutter + heal + stats
 *   - toolbar badge, context menus, notifications, install migration
 *
 * No @types/chrome: all extension APIs are structural (browser.* first,
 * chrome.* fallback, promise-or-callback tolerant).
 */

import {
  handleAdblockMessage,
  mergeAiCosmeticRules,
  RULESET_IDS,
  syncAdblockFromSettings,
  validateAiSelectors,
  type AdblockMessage,
} from '../adblock/bridge.js';
import { effectiveBlockingFor } from '../adblock/modes.js';
import { sanitizeCSS } from '../ai/cssSafety.js';
import {
  detectRamTier,
  getModelInfo,
  recommendModels,
} from '../ai/localModels.js';
import {
  DEFAULT_MODELS,
  PROVIDER_IDS,
  PROVIDER_LABELS,
  getApiKey,
  getProviderModelOverride,
  setOllamaModel,
  setProviderBaseUrl,
  type ProviderId,
} from '../ai/providers.js';
import { FixError, generateFix } from '../ai/router.js';
import { runAdVision } from '../ai/adVision.js';
import {
  consentValid,
  featureModelLabel,
  featureUsesCloud,
  resolveFeatureModel,
} from '../shared/featureModels.js';
import { BUILD_MARK } from '../buildMark.js';

// E2E freshness signal: harnesses compare this against the staged bundle
// and fail fast on mismatch (loadUnpacked does not refresh installed code).
(globalThis as Record<string, unknown>).__awmBuildMark = BUILD_MARK;
import type { AiProviderId, FixMode } from '../ai/types.js';
import {
  BROKEN_MIN_SELECTORS,
  BROKEN_RATIO_THRESHOLD,
  extractSelectors,
  type HealCheckResult,
} from '../heal/detect.js';
import {
  approveProposal,
  dismissProposal,
  healFromReport,
  listProposals,
  maybeHeal,
  setRegenerateHandler,
} from '../heal/runner.js';
import { getEffectiveHealSettings, shouldCheckNow } from '../heal/settings.js';
import { applyAutofixPlan, planAutofix } from '../safety/autofix.js';
import type { BreakageFinding } from '../safety/checker.js';
import {
  effectiveRestyleEnabled,
  loadSettings,
  saveSettings,
  SETTINGS_KEY,
  type AiMode,
  type ReStyleSettings,
} from '../shared/settings.js';
import {
  getPublicModById,
  registerInstall,
  searchPublicMods,
} from '../shared/modfinder.js';
import { AutoRunner, coerceAction, getAutoState, requestAutoStop } from '../auto/agent.js';
import { isAutoBrowseSupported, isDrivenTab } from '../auto/driver.js';
import { closeAllOwnedTabs, forgetTab } from '../auto/group.js';
import { unsuspendTab } from '../shared/suspendedTabs.js';
import {
  getLastSync,
  getSyncState,
  pushDomainBestEffort,
  syncNow,
} from '../shared/sync.js';
import { siteKeyForUrl, tryCanonicalSiteKey } from '../shared/domains.js';
import { store } from '../storage/store.js';
import { domainOf } from '../storage/keys.js';
import {
  deleteRule,
  listRules,
  loadDomainRules,
  resolveCss,
  upsertRule,
} from '../storage/rules.js';
import { listVersions, pushVersion, restoreVersion } from '../storage/versions.js';

/* ------------------------------------------------------------------ */
/* Extension API access (browser.* first, chrome.* fallback)            */
/* ------------------------------------------------------------------ */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyApi = any;

function extNs(): { browserApi: AnyApi; chromeApi: AnyApi } {
  const g = globalThis as unknown as { browser?: AnyApi; chrome?: AnyApi };
  return { browserApi: g.browser, chromeApi: g.chrome };
}

/** Call a promise-or-callback extension function uniformly. */
async function extCall<T>(primary: unknown, fallback: unknown, ...args: unknown[]): Promise<T> {
  if (typeof primary === 'function') {
    return (await (primary as (...a: unknown[]) => Promise<T>)(...args)) as T;
  }
  if (typeof fallback === 'function') {
    return await new Promise<T>((resolve, reject) => {
      try {
        (fallback as (...a: unknown[]) => void)(...args, (response: unknown) => {
          const { chromeApi } = extNs();
          const lastError = chromeApi?.runtime?.lastError as { message?: string } | undefined;
          if (lastError) reject(new Error(lastError.message ?? 'Extension API error.'));
          else resolve(response as T);
        });
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
  throw new Error('Extension API unavailable.');
}

interface TabInfo {
  id?: number;
  url?: string;
  title?: string;
  windowId?: number;
  active?: boolean;
}

async function tabsQuery(query: Record<string, unknown>): Promise<TabInfo[]> {
  const { browserApi, chromeApi } = extNs();
  try {
    return await extCall<TabInfo[]>(
      browserApi?.tabs?.query && ((q: unknown) => browserApi.tabs.query(q)),
      chromeApi?.tabs?.query && ((q: unknown, cb: unknown) => chromeApi.tabs.query(q, cb)),
      query,
    );
  } catch {
    return [];
  }
}

async function tabsGet(tabId: number): Promise<TabInfo | null> {
  const { browserApi, chromeApi } = extNs();
  try {
    return await extCall<TabInfo | null>(
      browserApi?.tabs?.get && ((id: unknown) => browserApi.tabs.get(id)),
      chromeApi?.tabs?.get && ((id: unknown, cb: unknown) => chromeApi.tabs.get(id, cb)),
      tabId,
    );
  } catch {
    return null;
  }
}

async function tabsSend(tabId: number, message: unknown): Promise<unknown> {
  const { browserApi, chromeApi } = extNs();
  return extCall<unknown>(
    browserApi?.tabs?.sendMessage && ((id: unknown, m: unknown) => browserApi.tabs.sendMessage(id, m)),
    chromeApi?.tabs?.sendMessage &&
      ((id: unknown, m: unknown, cb: unknown) => chromeApi.tabs.sendMessage(id, m, cb)),
    tabId,
    message,
  );
}

function isHttpUrl(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const p = new URL(url).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Content-script helpers                                              */
/* ------------------------------------------------------------------ */

const CONTENT_JS = 'content.js';
const CONTENT_CSS = 'content.css';

/** Unwrap the content script's {ok,value} envelope (tolerates raw payloads). */
function unwrapContent(response: unknown, what: string): unknown {
  if (response !== null && typeof response === 'object' && 'ok' in (response as object)) {
    const env = response as { ok?: unknown; value?: unknown; error?: unknown };
    if (env.ok === false) {
      throw new Error(typeof env.error === 'string' && env.error ? env.error : `${what} failed.`);
    }
    return env.value;
  }
  return response;
}

async function contentCall(tabId: number, message: Record<string, unknown>): Promise<unknown> {
  let response: unknown;
  try {
    response = await tabsSend(tabId, message);
  } catch {
    throw new Error('Cannot reach this page. Reload the tab and try again.');
  }
  if (response === undefined || response === null) {
    throw new Error('The page did not answer. Reload the tab and try again.');
  }
  return unwrapContent(response, String(message.type ?? 'content request'));
}

async function ensureContentScript(tabId: number): Promise<TabInfo> {
  const tab = await tabsGet(tabId);
  if (!tab) throw new Error(`Tab ${tabId} no longer exists.`);
  if (!isHttpUrl(tab.url)) {
    throw new Error('AI Website Modifier only runs on http(s) pages — not on browser or new-tab pages.');
  }
  try {
    await contentCall(tabId, { type: 'AWM_PING' });
    return tab;
  } catch {
    /* not injected yet — fall through */
  }
  const { browserApi, chromeApi } = extNs();
  const scripting = browserApi?.scripting ?? chromeApi?.scripting;
  if (!scripting) throw new Error('Cannot inject into this page (scripting API unavailable).');
  try {
    if (typeof scripting.executeScript === 'function') {
      await scripting.executeScript({ target: { tabId }, files: [CONTENT_JS] });
    }
    if (typeof scripting.insertCSS === 'function') {
      await scripting.insertCSS({ target: { tabId }, files: [CONTENT_CSS] });
    }
  } catch {
    throw new Error('Cannot access this page. Some pages (web stores, other extensions) block content scripts.');
  }
  try {
    await contentCall(tabId, { type: 'AWM_PING' });
  } catch {
    throw new Error('Content script did not respond after injection. Reload the tab and try again.');
  }
  return tab;
}

/** Ask every http(s) tab to re-read its own rules (no "tabs" permission needed). */
async function broadcastRefresh(): Promise<void> {
  const tabs = await tabsQuery({});
  await Promise.all(
    tabs.map(async (tab) => {
      if (tab.id === undefined || !isHttpUrl(tab.url)) return;
      try {
        await tabsSend(tab.id, { type: 'AWM_REFRESH' });
      } catch {
        /* tab without content script — skip */
      }
    }),
  );
}

/* ------------------------------------------------------------------ */
/* Settings + endpoint sync                                            */
/* ------------------------------------------------------------------ */

/** Mirror the v1 endpoint URLs into the provider layer's endpoint store. */
async function syncProviderEndpoints(s?: ReStyleSettings): Promise<void> {
  try {
    const v1 = s ?? (await loadSettings());
    const a = v1.aiModel;
    await Promise.all([
      setProviderBaseUrl('custom-openai', a.customBaseUrl || ''),
      setProviderBaseUrl('azure-openai', a.azureBaseUrl || ''),
      setProviderBaseUrl('ollama', a.ollamaBaseUrl || ''),
      setProviderBaseUrl('lmstudio', a.lmStudioBaseUrl || ''),
      setOllamaModel(a.ollamaModel || ''),
    ]);
  } catch {
    /* settings unreachable — provider defaults still apply */
  }
}

function fixModeFor(mode: AiMode): FixMode {
  return mode === 'cloud' ? 'cloud' : mode === 'local' ? 'local' : 'auto';
}

function preferredProviders(order: string[]): ProviderId[] {
  const valid = new Set<string>(PROVIDER_IDS);
  // User-defined `custom:<id>` endpoints ride alongside ProviderIds; the
  // provider layer (generateWithProvider) resolves them at runtime.
  return order.filter((p) => valid.has(p) || p.startsWith('custom:')) as ProviderId[];
}

/** Resolve which local model id to request, honoring the built-in AI pref. */
function resolveLocalModelId(v1: ReStyleSettings): string | undefined {
  const builtin = v1.aiModel.builtinAI;
  if (builtin === 'nano') return 'chrome-nano';
  const current = v1.aiModel.localModelId;
  if (builtin === 'off' && current === 'chrome-nano') {
    const tier = detectRamTier();
    const fallback = recommendModels(tier).find((m) => m.backend !== 'chrome-nano');
    return fallback?.id;
  }
  return getModelInfo(current) ? current : undefined;
}

/* ------------------------------------------------------------------ */
/* Engine info (popup model picker)                                      */
/* ------------------------------------------------------------------ */

/**
 * Canonical local-model download cache key (owned by src/options/storage.ts
 * as DOWNLOADS_KEY = 'restyle:models:downloads'; repeated here literally so
 * the worker never imports the React-bound options module).
 */
const DOWNLOADS_KEY = 'restyle:models:downloads';

export interface EngineProviderInfo {
  id: string;
  label: string;
  model: string;
}

export interface FeatureCloudInfo {
  adVisionActive: boolean;
  autoBrowseLabel: string;
  autoBrowseCloud: boolean;
}

export interface EngineInfo {
  mode: AiMode;
  localModelId: string;
  localBackend: string;
  providers: EngineProviderInfo[];
  localDownloaded: string[];
  featureCloud: FeatureCloudInfo;
}

/** Engine snapshot for the popup picker: settings + keyed providers only. */
async function getEngineInfo(): Promise<EngineInfo> {
  const v1 = await loadSettings();
  const providers: EngineProviderInfo[] = [];
  for (const id of PROVIDER_IDS) {
    let key: string | undefined;
    try {
      key = await getApiKey(id);
    } catch {
      key = undefined;
    }
    if (!key) continue;
    const label = (PROVIDER_LABELS as Record<string, string>)[id] ?? id;
    let override: string | undefined;
    try {
      override = await getProviderModelOverride(id);
    } catch {
      override = undefined;
    }
    providers.push({ id, label, model: override || DEFAULT_MODELS[id] });
  }
  let localDownloaded: string[] = [];
  try {
    const cache = await store.get<Record<string, unknown>>(DOWNLOADS_KEY, {});
    if (cache && typeof cache === 'object') localDownloaded = Object.keys(cache);
  } catch {
    localDownloaded = [];
  }
  const local = getModelInfo(v1.aiModel.localModelId);
  const autoBrowseResolved = resolveFeatureModel(v1, 'autoBrowse');
  // Rule: cloud when the feature resolves to cloud mode, or to auto mode
  // while at least one key provider is configured (auto can reach cloud).
  const autoBrowseCloud =
    autoBrowseResolved.mode === 'cloud' ||
    (autoBrowseResolved.mode === 'auto' && providers.length > 0);
  return {
    mode: v1.aiModel.mode,
    localModelId: v1.aiModel.localModelId,
    localBackend: local?.backend ?? 'none',
    providers,
    localDownloaded,
    featureCloud: {
      adVisionActive:
        v1.adBlocker.aiVision.enabled &&
        featureUsesCloud(v1, 'adVision') &&
        consentValid(v1.adBlocker.aiVision),
      autoBrowseLabel: featureModelLabel(v1, 'autoBrowse'),
      autoBrowseCloud,
    },
  };
}

/**
 * Apply a popup engine patch through the same v1 settings blob the options
 * page uses (loadSettings/saveSettings), then report the updated snapshot.
 */
async function setEngine(patch: {
  mode?: unknown;
  providerId?: unknown;
  localModelId?: unknown;
}): Promise<EngineInfo> {
  const v1 = await loadSettings();
  const next: ReStyleSettings = { ...v1, aiModel: { ...v1.aiModel } };
  if (patch.mode === 'auto' || patch.mode === 'cloud' || patch.mode === 'local') {
    next.aiModel.mode = patch.mode;
  }
  if (typeof patch.localModelId === 'string' && patch.localModelId.trim()) {
    next.aiModel.localModelId = patch.localModelId.trim();
  }
  if (typeof patch.providerId === 'string' && patch.providerId.trim()) {
    const pid = patch.providerId.trim();
    if (PROVIDER_IDS.includes(pid as ProviderId) || pid.startsWith('custom:')) {
      next.aiModel.preferredOrder = [pid, ...next.aiModel.preferredOrder.filter((p) => p !== pid)];
      if (patch.mode === undefined) next.aiModel.mode = 'cloud';
    }
  }
  await saveSettings(next);
  await syncProviderEndpoints(next);
  return getEngineInfo();
}

function sourceLabel(source: AiProviderId, model: string): string {
  if (source === 'local') return `On-device model · ${model}`;
  if (source === 'chrome-ai') return `Chrome built-in AI · ${model}`;
  const label = (PROVIDER_LABELS as Record<string, string>)[source] ?? source;
  return `${label} · ${model}`;
}
/* ------------------------------------------------------------------ */
/* Adblock stats                                                       */
/* ------------------------------------------------------------------ */

interface BlockerStats {
  blockedRequests: number;
  blockedTrackers: number;
  cosmeticHides: number;
  since: number;
}

const STATS_KEY = 'restyle:adblock:stats';

function emptyStats(): BlockerStats {
  return { blockedRequests: 0, blockedTrackers: 0, cosmeticHides: 0, since: Date.now() };
}

async function readStats(): Promise<BlockerStats> {
  try {
    const s = await store.get<BlockerStats>(STATS_KEY, emptyStats());
    if (typeof s.blockedRequests !== 'number') return emptyStats();
    return s;
  } catch {
    return emptyStats();
  }
}

async function bumpStats(patch: Partial<BlockerStats>): Promise<BlockerStats> {
  try {
    return await store.update<BlockerStats>(STATS_KEY, emptyStats(), (prev) => ({
      blockedRequests: prev.blockedRequests + (patch.blockedRequests ?? 0),
      blockedTrackers: prev.blockedTrackers + (patch.blockedTrackers ?? 0),
      cosmeticHides: prev.cosmeticHides + (patch.cosmeticHides ?? 0),
      since: prev.since || Date.now(),
    }));
  } catch {
    return emptyStats();
  }
}

/* ------------------------------------------------------------------ */
/* Generation                                                          */
/* ------------------------------------------------------------------ */

/** Critical selectors probed live so the safety gate knows what exists. */
const CRITICAL_PROBE_SELECTORS = [
  'input[type="password"]',
  'form[action*="login" i]',
  'form[action*="signin" i]',
  'form[action*="register" i]',
  'a[href*="login" i]',
  'button[name*="login" i]',
  'form[action*="checkout" i]',
  'a[href*="checkout" i]',
  'a[href*="cart" i]',
  'button[name*="checkout" i]',
  'input[name*="card_number" i]',
  '[class*="add-to-cart" i]',
  'video',
  'audio',
  '.video-player',
  '.html5-video-player',
  '[class*="player-controls" i]',
  'form[action*="consent" i]',
  '[id*="cookie-consent" i]',
  '[class*="cookie-banner" i]',
];

type PopupSeverity = 'info' | 'warn' | 'blocked';

interface PopupWarning {
  reason: string;
  severity: PopupSeverity;
}

function severityForFlag(flag: string): PopupSeverity {
  if (flag.startsWith('[BLOCKED]')) return 'blocked';
  if (flag.startsWith('[REPAIR]') || flag.startsWith('[AUTOFIX]') || flag.startsWith('[EMPTY]')) {
    return 'info';
  }
  return 'warn';
}

async function captureTabScreenshot(
  windowId: number | undefined,
  format: 'png' | 'jpeg',
  quality: number,
): Promise<string | null> {
  const { browserApi, chromeApi } = extNs();
  const capture = browserApi?.tabs?.captureVisibleTab ?? chromeApi?.tabs?.captureVisibleTab;
  if (typeof capture !== 'function') return null;
  const options: Record<string, unknown> =
    format === 'jpeg' ? { format, quality: Math.max(1, Math.min(100, Math.round(quality))) } : { format };
  try {
    if (browserApi?.tabs?.captureVisibleTab) {
      const url = (await browserApi.tabs.captureVisibleTab(windowId, options)) as unknown;
      return typeof url === 'string' && url.startsWith('data:image/') ? url : null;
    }
    const url = await new Promise<unknown>((resolve) => {
      try {
        chromeApi.tabs.captureVisibleTab(windowId, options, (result: unknown) => resolve(result));
      } catch {
        resolve(null);
      }
    });
    return typeof url === 'string' && url.startsWith('data:image/') ? url : null;
  } catch {
    return null;
  }
}

interface GenerateArgs {
  prompt: string;
  mode: 'page' | 'element';
  site?: string;
  selector?: string;
  tabId: number;
}

interface GenerateProgress {
  /** 0–100 */
  percent: number;
  status: string;
  modelId?: string;
}

interface GenerateJob {
  controller: AbortController;
  progress: GenerateProgress | null;
  startedAt: number;
}

/** In-flight generations keyed by tab. Lets the popup poll progress and cancel. */
const generateJobs = new Map<number, GenerateJob>();

async function handleGenerate(args: GenerateArgs): Promise<Record<string, unknown>> {
  const prompt = (args.prompt ?? '').trim();
  if (!prompt) throw new Error('Describe the change first.');
  if (typeof args.tabId !== 'number') throw new Error('No target tab.');
  const tab = await ensureContentScript(args.tabId);
  const pageUrl = tab.url as string;
  const site = siteKeyForUrl(pageUrl) ?? args.site?.trim() ?? '';
  if (!site) throw new Error('Cannot determine the site for this tab.');

  const snapshot = (await contentCall(args.tabId, {
    type: 'AWM_SNAPSHOT',
    maxChars: 60000,
  })) as { html?: unknown } | null;
  const html = typeof snapshot?.html === 'string' ? snapshot.html : '';
  if (!html) throw new Error('Could not read this page. Reload the tab and try again.');

  const screenshot = await captureTabScreenshot(tab.windowId, 'jpeg', 70);

  let presentSelectors: string[] = [];
  try {
    const outcomes = (await contentCall(args.tabId, {
      type: 'AWM_PROBE',
      selectors: CRITICAL_PROBE_SELECTORS,
    })) as Array<{ selector?: unknown; status?: unknown }> | null;
    if (Array.isArray(outcomes)) {
      presentSelectors = outcomes
        .filter((o) => o.status === 'ok' && typeof o.selector === 'string')
        .map((o) => o.selector as string)
        .slice(0, 60);
    }
  } catch {
    /* probe failed — the static gate still runs on snapshot selectors */
  }

  const v1 = await loadSettings();
  await syncProviderEndpoints(v1);
  const targetSelector =
    args.mode === 'element' && args.selector?.trim() ? args.selector.trim() : undefined;
  const controller = new AbortController();
  const job: GenerateJob = {
    controller,
    progress: { percent: 0, status: 'starting' },
    startedAt: Date.now(),
  };
  // A second generate for the same tab aborts the first: otherwise the old
  // run keeps consuming GPU/CPU with its progress and result going nowhere.
  const previous = generateJobs.get(args.tabId);
  if (previous && previous !== job) {
    try {
      previous.controller.abort();
    } catch {
      /* already settled */
    }
  }
  generateJobs.set(args.tabId, job);
  let fix;
  try {
    fix = await generateFix(
      {
        prompt,
        domSnapshot: html,
        ...(screenshot ? { screenshotBase64: screenshot } : {}),
        ...(targetSelector ? { targetSelector } : {}),
        site,
        ...(presentSelectors.length > 0 ? { presentSelectors } : {}),
      },
      {
        mode: fixModeFor(v1.aiModel.mode),
        preferredOrder: preferredProviders(v1.aiModel.preferredOrder),
        ...(resolveLocalModelId(v1) ? { localModelId: resolveLocalModelId(v1) as string } : {}),
        cloudFallback: v1.aiModel.cloudFallback,
        temperature: v1.aiModel.temperature,
        maxTokens: v1.aiModel.maxTokens,
        signal: controller.signal,
        onProgress: (report) => {
          job.progress = {
            percent: Math.max(0, Math.min(100, Math.round(report.percent))),
            status: report.status,
            ...(report.modelId ? { modelId: report.modelId } : {}),
          };
        },
      },
    );
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Generation cancelled.');
    if (err instanceof FixError) throw new Error(err.message);
    throw new Error(err instanceof Error ? err.message : String(err));
  } finally {
    if (generateJobs.get(args.tabId) === job) generateJobs.delete(args.tabId);
  }

  // JS is NEVER auto-applied: CSS-only execution keeps every fix safe.
  // Withheld JS is disclosed, never silently dropped.
  const warnings: PopupWarning[] = [
    ...fix.riskFlags.map((reason) => ({ reason, severity: severityForFlag(reason) })),
    ...fix.warnings.map((reason) => ({ reason, severity: 'info' as PopupSeverity })),
  ];
  if (fix.js && fix.js.trim()) {
    warnings.push({
      reason:
        'The AI also suggested JavaScript, which was withheld: this extension applies CSS only, so pages cannot break or leak data.',
      severity: 'info',
    });
  }
  if (fix.fallbackOffer && fix.weakLocal) {
    const names = fix.fallbackOffer.providersReady.join(', ');
    warnings.push({
      reason:
        names.length > 0
          ? `The on-device model struggled with this prompt — cloud (${names}) is ready as fallback.`
          : 'The on-device model struggled with this prompt — add a cloud API key in settings for harder prompts.',
      severity: 'info',
    });
  }
  return {
    css: fix.css,
    js: '',
    warnings,
    risk: {
      level: fix.report.level,
      summary: fix.report.summary,
      warnings: fix.report.warnings,
      autofixApplied: fix.report.autofixApplied,
    },
    explanation: fix.explanation,
    model: sourceLabel(fix.source, fix.model),
    blocked: fix.blocked,
  };
}

/* ------------------------------------------------------------------ */
/* Save / undo / versions / site state                                 */
/* ------------------------------------------------------------------ */

const SITE_LAYER_ID = 'awm-layer-site';

function saveLabel(prompt: string, mode: string, selector?: string): string {
  const base = prompt.trim().slice(0, 60) || 'AI style';
  if (mode === 'element' && selector?.trim()) {
    return `${base} — ${selector.trim().slice(0, 40)}`;
  }
  return base;
}

async function postSaveSafetyCheck(site: string, tabId: number, tabUrl: string): Promise<void> {
  try {
    const result = (await contentCall(tabId, { type: 'AWM_SAFETY_CHECK' })) as {
      broken?: unknown;
      findings?: unknown;
    } | null;
    if (!result || result.broken !== true || !Array.isArray(result.findings)) return;
    const broken = (result.findings as BreakageFinding[]).filter((f) => f.severity === 'broken');
    if (broken.length === 0) return;
    const domain = await loadDomainRules(site);
    const plan = planAutofix(broken, domain, tabUrl);
    const mutating = plan.actions.filter((a) => a.type !== 'report-only');
    if (mutating.length === 0) return;
    await applyAutofixPlan(site, plan);
    await broadcastRefresh();
  } catch {
    /* safety re-check is best-effort — the save itself already succeeded */
  }
}

interface SaveArgs {
  site: string;
  tabId: number;
  prompt: string;
  mode: 'page' | 'element';
  selector?: string;
  css: string;
  js: string;
}

async function handleSave(args: SaveArgs): Promise<Record<string, unknown>> {
  const site = tryCanonicalSiteKey(args.site ?? '');
  if (!site) throw new Error(`Invalid site: "${args.site ?? ''}"`);
  const css = (args.css ?? '').trim();
  if (!css) throw new Error('Nothing to save — generate a style first.');
  const clean = sanitizeCSS(css);
  if (!clean.ok) {
    throw new Error(`This CSS failed the safety scan (${clean.blocked.join(', ') || 'rejected'}).`);
  }
  const label = saveLabel(args.prompt ?? '', args.mode, args.selector);
  await upsertRule(site, { id: SITE_LAYER_ID, name: label, pathPattern: '*', css: clean.css });
  const version = await pushVersion(site, label, 'ai-apply');
  void pushDomainBestEffort(site);
  await broadcastRefresh();
  if (typeof args.tabId === 'number') {
    const tab = await tabsGet(args.tabId);
    if (tab && isHttpUrl(tab.url) && siteKeyForUrl(tab.url) === site) {
      await postSaveSafetyCheck(site, args.tabId, tab.url);
    }
  }
  return {
    id: version.id,
    createdAt: version.createdAt,
    label: version.label,
    scope: args.mode,
    ...(args.selector ? { selector: args.selector } : {}),
    cssLength: clean.css.length,
  };
}

async function handleUndo(site: string): Promise<{ restored: boolean }> {
  const key = tryCanonicalSiteKey(site ?? '');
  if (!key) throw new Error(`Invalid site: "${site ?? ''}"`);
  const entries = await listVersions(key);
  if (entries.length >= 2 && entries[1]) {
    await restoreVersion(key, entries[1].id);
    await broadcastRefresh();
    return { restored: true };
  }
  const rules = await listRules(key);
  for (const rule of rules) {
    if (rule.id.startsWith('awm-layer-')) {
      try {
        const { deleteRule: drop } = await import('../storage/rules.js');
        await drop(key, rule.id);
      } catch {
        /* keep clearing the rest */
      }
    }
  }
  await broadcastRefresh();
  return { restored: false };
}

async function handleVersionsList(site: string): Promise<Record<string, unknown>[]> {
  const key = tryCanonicalSiteKey(site ?? '');
  if (!key) throw new Error(`Invalid site: "${site ?? ''}"`);
  const entries = await listVersions(key);
  return entries.map((e) => ({
    id: e.id,
    createdAt: e.createdAt,
    label: e.label,
    scope: 'page',
    cssLength: e.cssBytes,
  }));
}

async function handleVersionRestore(site: string, versionId: string): Promise<void> {
  const key = tryCanonicalSiteKey(site ?? '');
  if (!key) throw new Error(`Invalid site: "${site ?? ''}"`);
  if (!versionId) throw new Error('No version selected.');
  await restoreVersion(key, versionId);
  await broadcastRefresh();
}

async function getSiteState(site: string): Promise<{ enabled: boolean; hasActiveStyle: boolean }> {
  const key = tryCanonicalSiteKey(site ?? '');
  if (!key) throw new Error(`Invalid site: "${site ?? ''}"`);
  const v1 = await loadSettings();
  const enabled = effectiveRestyleEnabled(v1, key);
  let hasActiveStyle = false;
  try {
    const rules = await loadDomainRules(key);
    hasActiveStyle = resolveCss(rules, `https://${key}/`).trim().length > 0;
  } catch {
    hasActiveStyle = false;
  }
  return { enabled, hasActiveStyle };
}

async function setSiteState(
  site: string,
  enabled: boolean,
): Promise<{ enabled: boolean; hasActiveStyle: boolean }> {
  const key = tryCanonicalSiteKey(site ?? '');
  if (!key) throw new Error(`Invalid site: "${site ?? ''}"`);
  const v1 = await loadSettings();
  const found = v1.perSite.sites.find((e) => e.host.toLowerCase() === key.toLowerCase());
  if (found) {
    found.restyleEnabled = enabled;
  } else {
    v1.perSite.sites.push({ host: key, restyleEnabled: enabled, autoHeal: true, adBlock: true, note: '' });
  }
  await saveSettings(v1);
  await broadcastRefresh();
  return getSiteState(key);
}

/* ------------------------------------------------------------------ */
/* Shared designs + auth + reports                                     */
/* ------------------------------------------------------------------ */

async function handleSharedTop(site: string, limit: number): Promise<Record<string, unknown>[]> {
  const key = tryCanonicalSiteKey(site ?? '') ?? '';
  const found = await searchPublicMods('', key);
  if (!found.ok) return [];
  return found.mods.slice(0, Math.max(1, Math.min(10, limit || 3))).map((m) => ({
    id: m.id,
    title: m.title,
    author: m.author,
    installs: m.installs,
    description: m.prompt ? m.prompt.slice(0, 200) : m.title,
    css: m.css,
  }));
}

async function handleSharedApply(site: string, designId: string): Promise<void> {
  const key = tryCanonicalSiteKey(site ?? '');
  if (!key) throw new Error(`Invalid site: "${site ?? ''}"`);
  const mod = await getPublicModById(designId ?? '');
  if (!mod) throw new Error('That shared design is no longer available.');
  const clean = sanitizeCSS(mod.css, { externalUrls: 'block' });
  if (!clean.ok) {
    throw new Error(
      `This shared design failed the safety scan (${clean.blocked.join(', ') || 'rejected'}) and was not applied.`,
    );
  }
  const label = `Shared: ${mod.title.slice(0, 50)}`;
  await upsertRule(key, { id: SITE_LAYER_ID, name: label, pathPattern: '*', css: clean.css });
  await pushVersion(key, label, 'import');
  await broadcastRefresh();
  await registerInstall(mod.id).catch(() => null);
}

/** Mirrors options/storage.ts CLOUD_SESSION_KEY (options/storage pulls React, so no import). */
const CLOUD_SESSION_KEY = 'restyle:account:session';

async function handleAuthStatus(): Promise<{ signedIn: boolean; email?: string }> {
  try {
    const session = await store.get<{
      accessToken?: unknown;
      userEmail?: unknown;
    } | null>(CLOUD_SESSION_KEY, null);
    if (session && typeof session.accessToken === 'string' && session.accessToken) {
      return {
        signedIn: true,
        ...(typeof session.userEmail === 'string' && session.userEmail
          ? { email: session.userEmail }
          : {}),
      };
    }
  } catch {
    /* fall through to signed-out */
  }
  return { signedIn: false };
}

/* ------------------------------------------------------------------ */
/* Heal wiring                                                         */
/* ------------------------------------------------------------------ */

interface ProbeOutcomeMsg {
  selector?: unknown;
  status?: unknown;
  matchCount?: unknown;
}

function healCheckFromOutcomes(
  url: string,
  outcomes: ProbeOutcomeMsg[],
): HealCheckResult | null {
  const domain = domainOf(url);
  if (!domain) return null;
  const totalSelectors = outcomes.length;
  const mismatched = outcomes
    .filter((o) => o.status === 'missing' && typeof o.selector === 'string')
    .map((o) => o.selector as string);
  const matchedSelectors = totalSelectors - mismatched.length;
  const ratio = totalSelectors === 0 ? 0 : mismatched.length / totalSelectors;
  return {
    url,
    domain,
    totalSelectors,
    matchedSelectors,
    mismatchedSelectors: mismatched.slice(0, 50),
    mismatchRatio: ratio,
    broken: totalSelectors >= BROKEN_MIN_SELECTORS && ratio >= BROKEN_RATIO_THRESHOLD,
    checkedAt: Date.now(),
  };
}

async function findTabByUrl(url: string): Promise<TabInfo | null> {
  const tabs = await tabsQuery({});
  return tabs.find((t) => t.url === url) ?? null;
}

/** AI regeneration for the heal runner: fresh snapshot + original CSS context. */
async function healRegenerate(args: {
  url: string;
  domain: string;
  oldCss: string;
  mismatchedSelectors: string[];
  note?: string;
}): Promise<{ css: string; label: string }> {
  const tab = await findTabByUrl(args.url);
  if (!tab || tab.id === undefined) {
    throw new Error('The broken page is no longer open.');
  }
  await ensureContentScript(tab.id);
  const snapshot = (await contentCall(tab.id, {
    type: 'AWM_SNAPSHOT',
    maxChars: 30000,
  })) as { html?: unknown } | null;
  const html = typeof snapshot?.html === 'string' ? snapshot.html : '';
  if (!html) throw new Error('Could not re-read the page for healing.');
  const screenshot = await captureTabScreenshot(tab.windowId, 'jpeg', 70);
  const v1 = await loadSettings();
  await syncProviderEndpoints(v1);
  const stale = args.mismatchedSelectors.slice(0, 20).join(', ');
  const prompt =
    `Regenerate broken site styles. The CSS below stopped matching after a site update.` +
    (stale ? ` Stale selectors: ${stale}.` : '') +
    (args.note?.trim() ? ` User note: ${args.note.trim()}.` : '') +
    ` Rewrite the CSS to achieve the same look on the CURRENT page (selectors verified via the snapshot).` +
    `\n\nORIGINAL CSS:\n${args.oldCss.slice(0, 8000)}`;
  const healEngine = resolveFeatureModel(v1, 'heal');
  const healPinned = (v1.featureModels?.heal ?? { kind: 'inherit' }).kind !== 'inherit';
  let fix;
  try {
    fix = await generateFix(
      {
        prompt,
        domSnapshot: html,
        ...(screenshot ? { screenshotBase64: screenshot } : {}),
        site: args.domain,
      },
      {
        mode: healPinned ? healEngine.mode : fixModeFor(v1.aiModel.mode),
        preferredOrder:
          healPinned && healEngine.mode === 'cloud' && healEngine.providerId
            ? [healEngine.providerId as ProviderId]
            : preferredProviders(v1.aiModel.preferredOrder),
        ...(healPinned && healEngine.mode === 'local' && healEngine.localModelId
          ? { localModelId: healEngine.localModelId }
          : resolveLocalModelId(v1)
            ? { localModelId: resolveLocalModelId(v1) as string }
            : {}),
        cloudFallback: v1.aiModel.cloudFallback,
        temperature: v1.aiModel.temperature,
        maxTokens: v1.aiModel.maxTokens,
      },
    );
  } catch (err) {
    if (err instanceof FixError) throw new Error(err.message);
    throw new Error(err instanceof Error ? err.message : String(err));
  }
  if (!fix.css.trim()) throw new Error('The AI could not regenerate working styles for this page.');
  return { css: fix.css, label: 'Auto-healed style' };
}

async function handleHealReport(url: string, outcomes: unknown): Promise<void> {
  if (!isHttpUrl(url) || !Array.isArray(outcomes)) return;
  const check = healCheckFromOutcomes(url, outcomes as ProbeOutcomeMsg[]);
  if (!check) return;
  const outcome = await maybeHeal(check);
  if (outcome.status === 'healed') {
    await broadcastRefresh();
    // Verify the healed CSS did not break critical elements.
    try {
      const tab = await findTabByUrl(url);
      if (tab?.id !== undefined) {
        const result = (await contentCall(tab.id, { type: 'AWM_SAFETY_CHECK' })) as {
          broken?: unknown;
          findings?: unknown;
        } | null;
        if (result?.broken === true && Array.isArray(result.findings)) {
          const broken = (result.findings as BreakageFinding[]).filter(
            (f) => f.severity === 'broken',
          );
          if (broken.length > 0) {
            const domain = await loadDomainRules(check.domain);
            const plan = planAutofix(broken, domain, url);
            if (plan.actions.some((a) => a.type !== 'report-only')) {
              await applyAutofixPlan(check.domain, plan);
              await broadcastRefresh();
            }
          }
        }
      }
    } catch {
      /* post-heal verification is best-effort */
    }
  }
}

/* ------------------------------------------------------------------ */
/* RESTYLE_* compatibility shim (options pages)                        */
/* ------------------------------------------------------------------ */

async function storageGetAll(): Promise<Record<string, unknown>> {
  const { browserApi, chromeApi } = extNs();
  try {
    if (browserApi?.storage?.local?.get) {
      return (await browserApi.storage.local.get(null)) as Record<string, unknown>;
    }
    const get = chromeApi?.storage?.local?.get;
    if (typeof get === 'function') {
      return await new Promise<Record<string, unknown>>((resolve) => {
        try {
          const maybe = get.call(chromeApi.storage.local, null, (result: unknown) => {
            resolve((result as Record<string, unknown>) ?? {});
          });
          if (maybe && typeof (maybe as Promise<unknown>).then === 'function') {
            (maybe as Promise<Record<string, unknown>>).then(
              (r) => resolve(r ?? {}),
              () => resolve({}),
            );
          }
        } catch {
          resolve({});
        }
      });
    }
  } catch {
    /* fall through */
  }
  return {};
}

async function handleRestyleListStyles(): Promise<{ styles: Record<string, unknown>[] }> {
  const all = await storageGetAll();
  const out: Record<string, unknown>[] = [];
  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith('restyle:rules:')) continue;
    const domain = key.slice('restyle:rules:'.length);
    if (!domain || domain === '*') continue;
    const rec = value as { rules?: Array<Record<string, unknown>> } | null;
    if (!rec || !Array.isArray(rec.rules)) continue;
    for (const r of rec.rules) {
      out.push({
        id: `${domain}:${String(r.id ?? '')}`,
        name: String(r.name ?? domain),
        prompt: '',
        css: String(r.css ?? ''),
        selector: String(r.pathPattern ?? '*'),
        pageUrl: `https://${domain}`,
        createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
        updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : 0,
      });
    }
  }
  out.sort((a, b) => (b.updatedAt as number) - (a.updatedAt as number));
  return { styles: out };
}

async function handleRestyleSaveStyle(input: {
  name?: unknown;
  prompt?: unknown;
  css?: unknown;
  selector?: unknown;
  pageUrl?: unknown;
}): Promise<{ ok: boolean; style?: Record<string, unknown>; error?: string }> {
  const css = typeof input.css === 'string' ? input.css.trim() : '';
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : 'Saved style';
  const pageUrl = typeof input.pageUrl === 'string' ? input.pageUrl : '';
  const domain = domainOf(pageUrl);
  if (!css) return { ok: false, error: 'Nothing to save.' };
  if (!domain) return { ok: false, error: 'Cannot determine the site for this style.' };
  const clean = sanitizeCSS(css);
  if (!clean.ok) return { ok: false, error: 'This CSS failed the safety scan.' };
  const rule = await upsertRule(domain, { name, pathPattern: '*', css: clean.css });
  await pushVersion(domain, name, 'manual');
  await broadcastRefresh();
  return {
    ok: true,
    style: {
      id: `${domain}:${rule.id}`,
      name: rule.name,
      prompt: typeof input.prompt === 'string' ? input.prompt : '',
      css: rule.css,
      selector: '*',
      pageUrl: `https://${domain}`,
      createdAt: rule.createdAt,
      updatedAt: rule.updatedAt,
    },
  };
}

async function handleRestyleDeleteSaved(id: unknown): Promise<{ ok: boolean }> {
  if (typeof id !== 'string' || !id.includes(':')) return { ok: false };
  const sep = id.lastIndexOf(':');
  const domain = id.slice(0, sep);
  const ruleId = id.slice(sep + 1);
  if (!domain || !ruleId) return { ok: false };
  const removed = await deleteRule(domain, ruleId);
  if (removed) await broadcastRefresh();
  return { ok: removed };
}
/* ------------------------------------------------------------------ */
/* Dashboard listing                                                   */
/* ------------------------------------------------------------------ */

interface DashboardSiteRow {
  domain: string;
  ruleCount: number;
  versionCount: number;
  enabled: boolean;
  updatedAt: number;
}

async function handleDashboardList(): Promise<DashboardSiteRow[]> {
  const v1 = await loadSettings().catch(() => null);
  const all = await storageGetAll();
  const rows: DashboardSiteRow[] = [];
  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith('restyle:rules:')) continue;
    const domain = key.slice('restyle:rules:'.length);
    if (!domain || domain === '*') continue;
    const rec = value as {
      rules?: Array<unknown>;
      updatedAt?: unknown;
    } | null;
    if (!rec || !Array.isArray(rec.rules)) continue;
    let versionCount = 0;
    try {
      versionCount = (await listVersions(domain)).length;
    } catch {
      versionCount = 0;
    }
    rows.push({
      domain,
      ruleCount: rec.rules.length,
      versionCount,
      enabled: v1 ? effectiveRestyleEnabled(v1, domain) : true,
      updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : 0,
    });
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows;
}

/* ------------------------------------------------------------------ */
/* Message router                                                      */
/* ------------------------------------------------------------------ */

interface MessageSender {
  tab?: TabInfo;
}

type InboundMsg = Record<string, unknown> & { type?: unknown; kind?: unknown };

async function routeMessage(message: unknown, sender: MessageSender): Promise<unknown> {
  if (!message || typeof message !== 'object') return undefined;
  const msg = message as InboundMsg;
  // Legacy protocol from stale pre-update tabs — nothing to do.
  if (typeof msg.kind === 'string') return undefined;
  if (typeof msg.type !== 'string') return undefined;
  const type = msg.type;

  // Popup -> background (AWM_*).
  switch (type) {
    case 'AWM_GENERATE':
      return handleGenerate({
        prompt: String(msg.prompt ?? ''),
        mode: msg.mode === 'element' ? 'element' : 'page',
        ...(typeof msg.site === 'string' ? { site: msg.site } : {}),
        ...(typeof msg.selector === 'string' ? { selector: msg.selector } : {}),
        tabId: msg.tabId as number,
      });
    case 'AWM_GENERATE_PROGRESS': {
      const job = typeof msg.tabId === 'number' ? generateJobs.get(msg.tabId) : undefined;
      return { active: !!job, ...(job?.progress ? { progress: job.progress } : {}) };
    }
    case 'AWM_GENERATE_CANCEL': {
      const job = typeof msg.tabId === 'number' ? generateJobs.get(msg.tabId) : undefined;
      if (job) {
        job.controller.abort();
        generateJobs.delete(msg.tabId as number);
      }
      return { cancelled: !!job };
    }
    case 'AWM_PREVIEW_SET': {
      if (typeof msg.tabId !== 'number') throw new Error('No target tab.');
      await ensureContentScript(msg.tabId);
      // NOTE: the content command is AWM_PREVIEW_CSS (CSS-only by design).
      return contentCall(msg.tabId, {
        type: 'AWM_PREVIEW_CSS',
        css: String(msg.css ?? ''),
      });
    }
    case 'AWM_PREVIEW_CLEAR': {
      if (typeof msg.tabId !== 'number') throw new Error('No target tab.');
      await ensureContentScript(msg.tabId);
      return contentCall(msg.tabId, { type: 'AWM_CLEAR_PREVIEW' });
    }
    case 'AWM_SAVE':
      return handleSave({
        site: String(msg.site ?? ''),
        tabId: msg.tabId as number,
        prompt: String(msg.prompt ?? ''),
        mode: msg.mode === 'element' ? 'element' : 'page',
        ...(typeof msg.selector === 'string' ? { selector: msg.selector } : {}),
        css: String(msg.css ?? ''),
        js: typeof msg.js === 'string' ? msg.js : '',
      });
    case 'AWM_UNDO':
      return handleUndo(String(msg.site ?? ''));
    case 'AWM_VERSIONS_LIST':
      return handleVersionsList(String(msg.site ?? ''));
    case 'AWM_VERSION_RESTORE':
      await handleVersionRestore(String(msg.site ?? ''), String(msg.versionId ?? ''));
      return { restored: true };
    case 'AWM_SITE_GET':
      return getSiteState(String(msg.site ?? ''));
    case 'AWM_SITE_SET':
      return setSiteState(String(msg.site ?? ''), msg.enabled !== false);
    case 'AWM_SHARED_TOP':
      return handleSharedTop(
        String(msg.site ?? ''),
        typeof msg.limit === 'number' ? msg.limit : 3,
      );
    case 'AWM_SHARED_APPLY':
      await handleSharedApply(String(msg.site ?? ''), String(msg.designId ?? ''));
      return { applied: true };
    case 'AWM_AUTH_STATUS':
      return handleAuthStatus();
    case 'AWM_ENGINE_INFO':
      return getEngineInfo();
    case 'AWM_ENGINE_SET':
      return setEngine({
        ...(typeof msg.mode === 'string' ? { mode: msg.mode } : {}),
        ...(typeof msg.providerId === 'string' ? { providerId: msg.providerId } : {}),
        ...(typeof msg.localModelId === 'string' ? { localModelId: msg.localModelId } : {}),
      });
    case 'AWM_REPORT': {
      const outcome = await healFromReport({
        url: String(msg.url ?? ''),
        ...(typeof msg.description === 'string' && msg.description.trim()
          ? { note: msg.description.trim() }
          : {}),
      });
      if (outcome.status === 'healed') await broadcastRefresh();
      return outcome;
    }
    case 'AWM_HEAL_PROPOSALS': {
      const all = await listProposals();
      const site = typeof msg.site === 'string' ? tryCanonicalSiteKey(msg.site) : undefined;
      return site ? all.filter((p) => p.domain === site) : all;
    }
    case 'AWM_HEAL_APPROVE': {
      const outcome = await approveProposal(String(msg.id ?? ''));
      if (outcome.status === 'healed') await broadcastRefresh();
      return outcome;
    }
    case 'AWM_HEAL_DISMISS':
      return { dismissed: await dismissProposal(String(msg.id ?? '')) };
    case 'AWM_SYNC_NOW': {
      const summary = await syncNow();
      if (summary.pulled.length > 0) await broadcastRefresh();
      return summary;
    }
    case 'AWM_SYNC_STATE': {
      const [state, last] = await Promise.all([getSyncState(), getLastSync()]);
      return { state, last };
    }
    case 'AWM_DASHBOARD_LIST':
      return handleDashboardList();
    case 'AWM_AUTO_SUPPORTED':
      return { supported: isAutoBrowseSupported() };
    case 'AWM_AUTO_START': {
      if (!isAutoBrowseSupported()) {
        throw new Error('Anonymous auto-browse needs Chrome (debugger API for trusted input).');
      }
      const goal = String(msg.goal ?? '').trim();
      if (!goal) throw new Error('Describe the browsing goal first.');
      const autoSettings = await loadSettings();
      const autoEngine = resolveFeatureModel(autoSettings, 'autoBrowse');
      if (autoEngine.mode === 'local') {
        return {
          started: false,
          error:
            'Auto Browse needs an API or local-server model. On-device models are not supported for browsing yet - pick an API provider for Auto Browse in Settings.',
        };
      }
      const runner = new AutoRunner({
        goal,
        ...(typeof msg.startUrl === 'string' && msg.startUrl.trim() ? { startUrl: msg.startUrl.trim() } : {}),
        ...(typeof msg.maxSteps === 'number' ? { maxSteps: msg.maxSteps } : {}),
        ...(typeof msg.closeOnDone === 'boolean' ? { closeOnDone: msg.closeOnDone } : {}),
        ...(autoEngine.mode === 'cloud' && autoEngine.providerId
          ? {
              engine: {
                providerId: autoEngine.providerId,
                ...(autoEngine.model ? { model: autoEngine.model } : {}),
              },
            }
          : {}),
      });
      // Fire and forget: the runner persists progress to state storage.
      void runner.run().catch(() => undefined);
      return { started: true };
    }
    case 'AWM_AUTO_STOP':
      await requestAutoStop();
      return { stopping: true };
    case 'AWM_AUTO_STATE':
      return getAutoState();
    case 'AWM_AUTO_CLOSE_TABS':
      return { closed: await closeAllOwnedTabs() };
    case 'AWM_AUTO_SCRIPT': {
      if (!isAutoBrowseSupported()) {
        throw new Error('Anonymous auto-browse needs Chrome (debugger API for trusted input).');
      }
      const startUrl = typeof msg.startUrl === 'string' && msg.startUrl.trim()
        ? msg.startUrl.trim()
        : 'https://www.google.com';
      const raw = Array.isArray(msg.actions) ? msg.actions : [];
      const actions = raw
        .map((a) => (a && typeof a === 'object' ? coerceAction(a as Record<string, unknown>) : null))
        .filter((a): a is NonNullable<typeof a> => a !== null)
        .slice(0, 60);
      if (actions.length === 0) throw new Error('No valid script actions.');
      const runner = new AutoRunner({ goal: `script (${actions.length} steps)` });
      return { outcomes: await runner.runScript(startUrl, actions) };
    }
    // Content -> background (AWM_* outbound).
    case 'AWM_CAPTURE_SCREENSHOT': {
      const format = msg.format === 'jpeg' ? 'jpeg' : 'png';
      const quality = typeof msg.quality === 'number' ? msg.quality : 92;
      const dataUrl = await captureTabScreenshot(sender.tab?.windowId, format, quality);
      if (!dataUrl) throw new Error('Screenshot capture failed for this tab.');
      return { dataUrl };
    }
    case 'AWM_PICKED': {
      const r = msg.result as Record<string, unknown> | undefined;
      if (!r || typeof r !== 'object') throw new Error('Invalid pick result.');
      const selector =
        (typeof r.generalized === 'string' && r.generalized) ||
        (typeof r.selector === 'string' && r.selector) ||
        '';
      if (!selector) throw new Error('The picked element has no usable selector.');
      const tag = typeof r.tag === 'string' ? r.tag : 'element';
      const text = typeof r.text === 'string' ? r.text : '';
      await store.set('awm_pending_target', {
        selector,
        label: text ? `${tag} — “${text.slice(0, 60)}”` : tag,
        ...(typeof r.tag === 'string' ? { tag: r.tag } : {}),
        ...(text ? { textSnippet: text.slice(0, 200) } : {}),
        pickedAt: Date.now(),
        ...(typeof r.url === 'string' ? { url: r.url } : {}),
      });
      return { stored: true };
    }
    case 'AWM_PICK_CANCELLED': {
      await store.remove('awm_pending_target');
      return { cleared: true };
    }
    case 'AWM_HEAL_REPORT':
      await handleHealReport(String(msg.url ?? ''), msg.outcomes);
      return { received: true };
    case 'AWM_CONTENT_ERROR':
      try {
        console.warn(
          `[awm] content error (${String(msg.where ?? 'unknown')}): ${String(msg.message ?? '')}`,
        );
      } catch {
        /* ignore */
      }
      return { logged: true };
    default:
      break;
  }

  // Adblock engine dispatcher.
  if (type.startsWith('adblock:')) {
    return handleAdblockMessage(msg as unknown as AdblockMessage);
  }

  // Options-page compatibility shim.
  switch (type) {
    case 'RESTYLE_LIST_STYLES':
      return handleRestyleListStyles();
    case 'RESTYLE_SAVE_STYLE':
      return handleRestyleSaveStyle((msg.payload ?? {}) as Record<string, unknown>);
    case 'RESTYLE_DELETE_SAVED': {
      const payload = (msg.payload ?? {}) as Record<string, unknown>;
      return handleRestyleDeleteSaved(payload.id);
    }
    case 'RESTYLE_GET_ADBLOCK_STATS':
      return { stats: await readStats() };
    default:
      break;
  }

  throw new Error(`Unknown request: "${type}"`);
}

/* ------------------------------------------------------------------ */
/* Badge                                                               */
/* ------------------------------------------------------------------ */

async function refreshBadge(tabId: number): Promise<void> {
  try {
    const { browserApi, chromeApi } = extNs();
    const action = browserApi?.action ?? chromeApi?.action;
    if (!action) return;
    const setText = (text: string): void => {
      try {
        const done = action.setBadgeText({ text, tabId });
        if (done && typeof done.catch === 'function') done.catch(() => undefined);
      } catch {
        /* ignore */
      }
    };
    const tab = await tabsGet(tabId);
    if (!tab || !isHttpUrl(tab.url)) {
      setText('');
      return;
    }
    const v1 = await loadSettings();
    if (!v1.appearance.showPreviewBadge) {
      setText('');
      return;
    }
    const site = siteKeyForUrl(tab.url);
    if (!site) {
      setText('');
      return;
    }
    const state = await getSiteState(site);
    const text = state.hasActiveStyle ? (state.enabled ? 'ON' : 'OFF') : '';
    setText(text);
    if (text) {
      try {
        const done = action.setBadgeBackgroundColor({
          color: state.enabled ? '#7c3ed6' : '#6b7280',
          tabId,
        });
        if (done && typeof done.catch === 'function') done.catch(() => undefined);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* tab closed mid-refresh — nothing to do */
  }
}

/* ------------------------------------------------------------------ */
/* Per-navigation flows: clutter, heal watch, DNR stats                */
/* ------------------------------------------------------------------ */

/** Recently counted (tab, rule) pairs so DNR sampling does not double-count. */
const matchedSeen = new Set<string>();

async function sampleDnrMatches(tabId: number): Promise<void> {
  try {
    const { browserApi, chromeApi } = extNs();
    const dnr = browserApi?.declarativeNetRequest ?? chromeApi?.declarativeNetRequest;
    const fn = dnr?.getMatchedRules;
    if (typeof fn !== 'function') return;
    const matches = (await fn.call(dnr, {
      tabId,
      minTimeStamp: Date.now() - 120000,
    })) as Array<{ rule?: { ruleId?: unknown }; rulesetId?: unknown }> | null;
    if (!Array.isArray(matches) || matches.length === 0) return;
    if (matchedSeen.size > 5000) matchedSeen.clear();
    let blocked = 0;
    let trackers = 0;
    for (const m of matches) {
      const key = `${tabId}:${String(m.rulesetId ?? '')}:${String(m.rule?.ruleId ?? '')}`;
      if (matchedSeen.has(key)) continue;
      matchedSeen.add(key);
      blocked++;
      if (m.rulesetId === RULESET_IDS.trackers) trackers++;
    }
    if (blocked > 0) await bumpStats({ blockedRequests: blocked, blockedTrackers: trackers });
  } catch {
    /* DNR feedback unavailable — stats stay at cosmetic-only */
  }
}

async function runClutterFlow(tabId: number, url: string): Promise<void> {
  // Driven tabs stay pristine: no cosmetic mutations while the agent drives.
  if (isDrivenTab(tabId)) return;
  const effective = await effectiveBlockingFor(url);
  if (!effective.cosmetic) return;
  await ensureContentScript(tabId);
  const hidden = (await contentCall(tabId, {
    type: 'AWM_CLUTTER_RUN',
    observe: true,
  })) as { rules?: unknown; aiApplied?: unknown } | null;
  const heuristicCount = Array.isArray(hidden?.rules) ? (hidden.rules as unknown[]).length : 0;
  const storedCount = typeof hidden?.aiApplied === 'number' ? hidden.aiApplied : 0;
  // Detector pass: high-confidence finds are validated, persisted, and hidden.
  let detected = 0;
  let scan: Array<{ selector?: unknown; confidence?: unknown }> | null = null;
  try {
    scan = (await contentCall(tabId, {
      type: 'AWM_CLUTTER_SCAN',
      minConfidence: 0.8,
      maxDetections: 40,
    })) as Array<{ selector?: unknown; confidence?: unknown }> | null;
    if (Array.isArray(scan) && scan.length > 0) {
      const host = domainOf(url);
      const selectors = validateAiSelectors(
        scan
          .filter((d) => typeof d.confidence === 'number' && d.confidence >= 0.8)
          .map((d) => d.selector),
      );
      if (selectors.length > 0 && host) {
        await mergeAiCosmeticRules(host, selectors);
        for (const sel of selectors) {
          try {
            const res = (await contentCall(tabId, {
              type: 'AWM_CLUTTER_HIDE',
              selector: sel,
            })) as { hidden?: unknown } | null;
            if (res?.hidden === true) detected++;
          } catch {
            /* keep hiding the rest */
          }
        }
      }
    }
  } catch {
    /* scan failed — heuristic rules still apply */
  }
  // Vision pass: screenshot + suspicious elements through the ad-vision
  // model. Gated on the AI visual detection switch and cosmetic activity;
  // cloud models need explicit screenshot consent (privacy gate).
  let visionDetected = 0;
  try {
    const v1 = await loadSettings();
    if (v1.adBlocker.aiVision.enabled && effective.cosmetic) {
      const engine = resolveFeatureModel(v1, 'adVision');
      const cloud = featureUsesCloud(v1, 'adVision');
      if (!(cloud && !consentValid(v1.adBlocker.aiVision))) {
        // Viewport-enriched candidates first; fall back to the scan path.
        let candidates: Array<{
          selector: string;
          text?: string;
          screenDistance?: number;
          fixed?: boolean;
          height?: number;
        }> = [];
        try {
          const rich = (await contentCall(tabId, {
            type: 'AWM_VISION_CANDIDATES',
          })) as Array<{
            selector?: unknown;
            text?: unknown;
            screenDistance?: unknown;
            fixed?: unknown;
            height?: unknown;
          }> | null;
          if (Array.isArray(rich)) {
            candidates = rich
              .filter((d) => typeof d.selector === 'string' && (d.selector as string).trim())
              .map((d) => ({
                selector: (d.selector as string).trim(),
                ...(typeof d.text === 'string' && d.text ? { text: d.text.slice(0, 200) } : {}),
                ...(typeof d.screenDistance === 'number' && Number.isFinite(d.screenDistance)
                  ? { screenDistance: d.screenDistance }
                  : {}),
                ...(typeof d.fixed === 'boolean' ? { fixed: d.fixed } : {}),
                ...(typeof d.height === 'number' && Number.isFinite(d.height)
                  ? { height: d.height }
                  : {}),
              }));
          }
        } catch {
          /* enriched pass failed — fall back to the scan path below */
        }
        if (candidates.length === 0) {
          candidates = Array.isArray(scan)
            ? scan
                .filter((d) => typeof d.selector === 'string' && d.selector.trim())
                .map((d) => ({ selector: (d.selector as string).trim() }))
            : [];
        }
        if (candidates.length === 0) {
          try {
            const rescan = (await contentCall(tabId, {
              type: 'AWM_CLUTTER_SCAN',
              minConfidence: 0.5,
              maxDetections: 40,
            })) as Array<{ selector?: unknown }> | null;
            if (Array.isArray(rescan)) {
              candidates = rescan
                .filter((d) => typeof d.selector === 'string' && (d.selector as string).trim())
                .map((d) => ({ selector: (d.selector as string).trim() }));
            }
          } catch {
            /* rescan failed — skip the vision pass */
          }
        }
        if (candidates.length > 0) {
          // Cloud: full-page tile sweep (active tab only); otherwise a single
          // screenshot at the current offset. Local: no scroll, no images.
          let screenshots: string[] = [];
          if (engine.mode === 'cloud') {
            const norm = (raw: unknown): string | null =>
              typeof raw === 'string' && raw
                ? raw.startsWith('data:image')
                  ? raw
                  : `data:image/jpeg;base64,${raw}`
                : null;
            try {
              const tab = await tabsGet(tabId);
              if (tab?.active === true) {
                let originY = 0;
                try {
                  const metrics = (await contentCall(tabId, {
                    type: 'AWM_VISION_SCROLL',
                  })) as { y?: unknown; pageHeight?: unknown; viewport?: unknown } | null;
                  const startY =
                    typeof metrics?.y === 'number' && Number.isFinite(metrics.y)
                      ? Math.max(0, metrics.y)
                      : 0;
                  const vh =
                    typeof metrics?.viewport === 'number' && metrics.viewport > 0
                      ? metrics.viewport
                      : 800;
                  const pageHeight =
                    typeof metrics?.pageHeight === 'number' && metrics.pageHeight > 0
                      ? metrics.pageHeight
                      : startY + vh;
                  originY = startY;
                  const first = norm(await captureTabScreenshot(tab.windowId, 'jpeg', 40));
                  if (first) screenshots.push(first);
                  let offset = startY + vh;
                  while (offset < pageHeight && screenshots.length < 6) {
                    await contentCall(tabId, { type: 'AWM_VISION_SCROLL', offsetY: offset });
                    await new Promise((resolve) => setTimeout(resolve, 150));
                    const raw = norm(await captureTabScreenshot(tab.windowId, 'jpeg', 40));
                    if (!raw) break;
                    screenshots.push(raw);
                    offset += vh;
                  }
                } finally {
                  await contentCall(tabId, {
                    type: 'AWM_VISION_SCROLL',
                    offsetY: originY,
                  }).catch(() => undefined);
                }
              } else {
                const raw = await captureTabScreenshot(tab?.windowId, 'jpeg', 40);
                const single = norm(raw);
                if (single) screenshots = [single];
              }
            } catch {
              /* screenshot failed — text-only pass below still runs */
            }
          }
          const hits = await runAdVision({
            ...(screenshots.length > 0 ? { screenshots } : {}),
            candidates,
            engine,
            minConfidence: v1.adBlocker.aiVision.minConfidence,
          });
          if (hits.length > 0) {
            const host = domainOf(url);
            const selectors = validateAiSelectors(hits.map((h) => h.selector));
            if (selectors.length > 0 && host) {
              await mergeAiCosmeticRules(host, selectors);
              for (const sel of selectors) {
                try {
                  const res = (await contentCall(tabId, {
                    type: 'AWM_CLUTTER_HIDE',
                    selector: sel,
                  })) as { hidden?: unknown } | null;
                  if (res?.hidden === true) visionDetected++;
                } catch {
                  /* keep hiding the rest */
                }
              }
            }
          }
        }
      }
    }
  } catch {
    /* vision pass failed — detector + heuristic counts still apply */
  }
  const total = heuristicCount + storedCount + detected + visionDetected;
  if (total > 0) await bumpStats({ cosmeticHides: total });
}

async function runHealWatchFlow(tabId: number, url: string): Promise<void> {
  // Driven tabs are agent territory: no heal watchers while driving.
  if (isDrivenTab(tabId)) return;
  const settings = await getEffectiveHealSettings(url);
  if (!settings.enabled) return;
  if (!(await shouldCheckNow(url, settings))) return;
  const host = domainOf(url);
  if (!host) return;
  const rules = await loadDomainRules(host);
  const css = resolveCss(rules, url);
  if (!css.trim()) return;
  const selectors = extractSelectors(css).slice(0, 100);
  if (selectors.length === 0) return;
  await ensureContentScript(tabId);
  const outcomes = (await contentCall(tabId, {
    type: 'AWM_WATCH_START',
    selectors,
  })) as unknown;
  if (!Array.isArray(outcomes)) return;
  const check = healCheckFromOutcomes(url, outcomes as ProbeOutcomeMsg[]);
  if (!check) return;
  const outcome = await maybeHeal(check);
  if (outcome.status === 'healed') await broadcastRefresh();
}

async function onNavigationComplete(tabId: number, url: string | undefined): Promise<void> {
  await refreshBadge(tabId);
  if (!isHttpUrl(url)) return;
  const pageUrl = url;
  try {
    await sampleDnrMatches(tabId);
  } catch {
    /* ignore */
  }
  try {
    await runClutterFlow(tabId, pageUrl);
  } catch {
    /* page may restrict scripting — badge + styles still work */
  }
  try {
    await runHealWatchFlow(tabId, pageUrl);
  } catch {
    /* heal arm failed — next navigation retries within cadence */
  }
}

/* ------------------------------------------------------------------ */
/* Context menus + options navigation                                  */
/* ------------------------------------------------------------------ */

const MENU_PICK = 'awm-pick-element';
const MENU_TOGGLE = 'awm-toggle-site';
const MENU_SETTINGS = 'awm-open-settings';

async function setupContextMenus(): Promise<void> {
  const { browserApi, chromeApi } = extNs();
  const menus = browserApi?.contextMenus ?? chromeApi?.contextMenus;
  if (!menus) return;
  try {
    await menus.removeAll();
  } catch {
    /* fresh install — nothing to remove */
  }
  const create = (props: Record<string, unknown>): void => {
    try {
      const done = menus.create(props);
      if (done && typeof done.catch === 'function') done.catch(() => undefined);
    } catch {
      /* ignore */
    }
  };
  create({ id: MENU_PICK, title: 'AI Website Modifier: pick an element', contexts: ['page'] });
  create({ id: MENU_TOGGLE, title: 'AI Website Modifier: toggle for this site', contexts: ['page'] });
  create({ id: MENU_SETTINGS, title: 'AI Website Modifier: settings', contexts: ['page'] });
}

async function openOptions(hash = ''): Promise<void> {
  const { browserApi, chromeApi } = extNs();
  const runtime = browserApi?.runtime ?? chromeApi?.runtime;
  const tabs = browserApi?.tabs ?? chromeApi?.tabs;
  try {
    if (runtime?.getURL && tabs?.create) {
      const url = runtime.getURL(`options.html${hash}`) as string;
      await tabs.create({ url });
      return;
    }
  } catch {
    /* fall through to openOptionsPage */
  }
  try {
    if (typeof runtime?.openOptionsPage === 'function') await runtime.openOptionsPage();
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Legacy migration (one-time)                                         */
/* ------------------------------------------------------------------ */

async function migrateLegacySiteStyles(): Promise<void> {
  try {
    const all = await storageGetAll();
    for (const [key, value] of Object.entries(all)) {
      if (!key.startsWith('restyle_site_')) continue;
      const site = key.slice('restyle_site_'.length);
      const style = value as {
        rules?: Array<{ css?: unknown; note?: unknown }>;
      } | null;
      try {
        if (site && style && Array.isArray(style.rules)) {
          for (const rule of style.rules) {
            if (rule && typeof rule.css === 'string' && rule.css.trim()) {
              await upsertRule(site, {
                name:
                  typeof rule.note === 'string' && rule.note.trim()
                    ? rule.note.trim().slice(0, 80)
                    : 'Migrated style',
                pathPattern: '*',
                css: rule.css,
              });
            }
          }
          await pushVersion(site, 'Migrated from previous version', 'import').catch(() => undefined);
        }
      } catch {
        /* keep migrating the rest */
      }
      try {
        await store.remove(key);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* storage unreadable — nothing to migrate */
  }
}

/* ------------------------------------------------------------------ */
/* Side panel (per-tab, Chrome only)                                     */
/* ------------------------------------------------------------------ */

const PANEL_TABS_KEY = 'awm_panel_tabs';

/** Tab ids where the user opened the panel. chrome.storage.session-backed. */
const panelTabs = new Set<number>();
let panelTabsLoaded = false;

async function loadPanelTabs(): Promise<Set<number>> {
  if (panelTabsLoaded) return panelTabs;
  panelTabsLoaded = true;
  const { browserApi, chromeApi } = extNs();
  const session = browserApi?.storage?.session ?? chromeApi?.storage?.session;
  if (!session || typeof session.get !== 'function') return panelTabs;
  try {
    const raw = await session.get(PANEL_TABS_KEY);
    const list = (raw as Record<string, unknown>)[PANEL_TABS_KEY];
    if (Array.isArray(list)) {
      for (const id of list) {
        if (typeof id === 'number' && Number.isInteger(id) && id >= 0) panelTabs.add(id);
      }
    }
  } catch {
    /* session unreadable — in-memory set still applies */
  }
  return panelTabs;
}

async function persistPanelTabs(): Promise<void> {
  const { browserApi, chromeApi } = extNs();
  const session = browserApi?.storage?.session ?? chromeApi?.storage?.session;
  if (!session) return;
  try {
    const list = [...panelTabs];
    if (list.length === 0) {
      if (typeof session.remove === 'function') await session.remove(PANEL_TABS_KEY);
    } else if (typeof session.set === 'function') {
      await session.set({ [PANEL_TABS_KEY]: list });
    }
  } catch {
    /* best-effort */
  }
}

/** Enable (user opened here) or disable the panel for one tab. Never opens. */
async function applyPanelState(tabId: number): Promise<void> {
  const { chromeApi } = extNs();
  const sidePanel = chromeApi?.sidePanel;
  if (!sidePanel) return;
  try {
    const ids = await loadPanelTabs();
    if (ids.has(tabId)) {
      if (typeof sidePanel.setOptions === 'function') {
        await sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: true });
      }
    } else if (typeof sidePanel.setOptions === 'function') {
      await sidePanel.setOptions({ tabId, enabled: false });
    }
  } catch {
    /* per-tab state is best-effort — never break other listeners */
  }
}

/** User clicked the toolbar icon (or Ctrl+Shift+E): open the panel on this tab. */
async function openPanelForTab(tabId: number): Promise<void> {
  const { chromeApi } = extNs();
  const sidePanel = chromeApi?.sidePanel;
  if (!sidePanel || !Number.isInteger(tabId) || tabId < 0) return;
  try {
    if (typeof sidePanel.setOptions === 'function') {
      await sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: true });
    }
    if (typeof sidePanel.open === 'function') {
      await sidePanel.open({ tabId });
    }
    const ids = await loadPanelTabs();
    ids.add(tabId);
    await persistPanelTabs();
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

function init(): void {
  const { browserApi, chromeApi } = extNs();
  const runtime = browserApi?.runtime ?? chromeApi?.runtime;
  const action = browserApi?.action ?? chromeApi?.action;
  const tabs = browserApi?.tabs ?? chromeApi?.tabs;
  const menus = browserApi?.contextMenus ?? chromeApi?.contextMenus;
  const notifications = browserApi?.notifications ?? chromeApi?.notifications;
  const storageApi = browserApi?.storage ?? chromeApi?.storage;

  setRegenerateHandler(healRegenerate);

  // Side panel (Chrome/Edge): per-tab. The user opens the panel on a tab
  // via the toolbar icon (or Ctrl+Shift+E); switching to another tab hides
  // it, switching back restores it. openPanelOnActionClick stays false so
  // action.onClicked fires and we can open the panel for that tab only.
  // Guarded — never throws on Firefox (no sidePanel: keeps popup) or
  // unsupported Chromium builds.
  try {
    const setBehavior = chromeApi?.sidePanel?.setPanelBehavior;
    if (typeof setBehavior === 'function') {
      void Promise.resolve(
        setBehavior.call(chromeApi.sidePanel, { openPanelOnActionClick: false }),
      ).catch(() => undefined);
    }
  } catch {
    /* sidePanel API unavailable — popup/action default still applies */
  }

  try {
    action?.onClicked?.addListener((tab: TabInfo) => {
      if (tab?.id === undefined) return;
      void openPanelForTab(tab.id).catch(() => undefined);
    });
  } catch {
    /* ignore */
  }

  const startupSync = (): void => {
    void syncAdblockFromSettings().catch(() => undefined);
    void syncProviderEndpoints().catch(() => undefined);
    void migrateLegacySiteStyles().catch(() => undefined);
    // Converge cloud sync at most every 15 minutes (workers start often).
    void (async () => {
      try {
        const last = await getLastSync();
        if (last && Date.now() - last.at < 15 * 60 * 1000) return;
        const state = await getSyncState();
        if (!state.signedIn) return;
        const summary = await syncNow();
        if (summary.pulled.length > 0) await broadcastRefresh();
      } catch {
        /* offline — next startup retries */
      }
    })();
  };

  try {
    runtime?.onInstalled?.addListener(() => {
      void setupContextMenus().catch(() => undefined);
      startupSync();
    });
  } catch {
    /* ignore */
  }
  // Browser restarts do not fire onInstalled: sync on every worker start.
  startupSync();
  void setupContextMenus().catch(() => undefined);

  try {
    runtime?.onMessage?.addListener((message: unknown, sender: MessageSender) =>
      routeMessage(message, sender ?? {}),
    );
  } catch {
    /* ignore */
  }

  try {
    tabs?.onUpdated?.addListener((tabId: number, info: { status?: string; url?: string }, tab: TabInfo) => {
      const url = info.url ?? tab?.url;
      if (info.status === 'complete' || info.url) {
        void onNavigationComplete(tabId, url).catch(() => undefined);
      } else if (url) {
        void refreshBadge(tabId).catch(() => undefined);
      }
    });
  } catch {
    /* ignore */
  }

  try {
    tabs?.onActivated?.addListener((info: { tabId: number }) => {
      void refreshBadge(info.tabId).catch(() => undefined);
      // Per-tab panel: enable where the user opened it, disable elsewhere.
      // Never opens — Chrome restores an open per-tab panel on its own.
      void applyPanelState(info.tabId).catch(() => undefined);
    });
  } catch {
    /* ignore */
  }

  try {
    tabs?.onRemoved?.addListener((tabId: number) => {
      try {
        forgetTab(tabId);
        // Scrub suspension so a recycled tab id never boots suspended.
        void unsuspendTab(tabId).catch(() => undefined);
        // Load first: the worker may have restarted with an empty in-memory set.
        void loadPanelTabs()
          .then((ids) => {
            if (ids.delete(tabId)) return persistPanelTabs();
          })
          .catch(() => undefined);
      } catch {
        /* ignore */
      }
    });
  } catch {
    /* ignore */
  }

  try {
    menus?.onClicked?.addListener(
      (info: { menuItemId?: string | number }, tab?: TabInfo) => {
        void (async () => {
          if (info.menuItemId === MENU_SETTINGS) {
            await openOptions();
            return;
          }
          if (tab?.id === undefined || !isHttpUrl(tab.url)) return;
          const tabId = tab.id;
          const pageUrl = tab.url;
          if (info.menuItemId === MENU_PICK) {
            try {
              await store.remove('awm_pending_target');
              await ensureContentScript(tabId);
              await tabsSend(tabId, { type: 'AWM_PICK_START' });
            } catch {
              /* unreachable page — nothing to pick */
            }
          } else if (info.menuItemId === MENU_TOGGLE) {
            const site = siteKeyForUrl(pageUrl);
            if (!site) return;
            try {
              const state = await getSiteState(site);
              await setSiteState(site, !state.enabled);
              await refreshBadge(tabId);
            } catch {
              /* ignore */
            }
          }
        })().catch(() => undefined);
      },
    );
  } catch {
    /* ignore */
  }

  try {
    notifications?.onClicked?.addListener(() => {
      void openOptions('#auto-heal').catch(() => undefined);
    });
  } catch {
    /* notifications unavailable */
  }

  // Keep the DNR layer + provider endpoints in sync with settings edits.
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    storageApi?.onChanged?.addListener((changes: Record<string, unknown>) => {
      const keys = Object.keys(changes ?? {});
      const relevant = keys.some(
        (k) =>
          k === SETTINGS_KEY ||
          k === 'restyle:adblock:settings' ||
          k === 'restyle:heal:settings' ||
          k === 'restyle:models:prefs',
      );
      if (!relevant) return;
      if (syncTimer !== undefined) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncTimer = undefined;
        void syncAdblockFromSettings().catch(() => undefined);
        void syncProviderEndpoints().catch(() => undefined);
      }, 800);
    });
  } catch {
    /* ignore */
  }

  // Badge for the currently active tab at worker startup.
  void (async () => {
    try {
      const tabsNow = await tabsQuery({ active: true, lastFocusedWindow: true });
      if (tabsNow[0]?.id !== undefined) await refreshBadge(tabsNow[0].id);
    } catch {
      /* ignore */
    }
  })();
}

init();

