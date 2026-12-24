/**
 * AI Website Modifier — shared settings model.
 *
 * Settings live in `chrome.storage.sync` under SETTINGS_KEY so they roam
 * across the user's devices. API keys, saved styles, and large blobs stay in
 * `chrome.storage.local` (see messaging.ts key helpers). All access goes
 * through structural chrome typings so no @types/chrome dependency is needed,
 * with localStorage + in-memory fallbacks for tests and plain pages.
 *
 * CustomEndpoint is imported as a type only (erased at build), so there is
 * no runtime dependency on the provider layer.
 *
 * This v1 blob is the SINGLE SOURCE OF TRUTH for user preferences. The
 * runtime modules (`src/heal/settings.ts`, `src/adblock/modes.ts`) read
 * through this blob (with legacy-key fallback) so the options UI and the
 * background/content runtime can never disagree.
 */

export type HealCadence = 'every-visit' | 'daily' | 'weekly';
export type HealAction = 'reapply' | 'ask';

export interface AutoHealSettings {
  enabled: boolean;
  /** How often to check saved styles for breakage. */
  cadence: HealCadence;
  /** 'reapply' = fix silently; 'ask' = propose and wait for approval. */
  action: HealAction;
  /** Show a notification when a heal is applied. */
  notifyOnHeal: boolean;
}

export type AdBlockerMode = 'off' | 'light' | 'aggressive';

export interface AiVisionSettings {
  enabled: boolean;
  consentOnline: boolean;
  /** Epoch ms when online-screenshot consent was given (30-day expiry). */
  consentAt?: number;
  minConfidence: number;
}

export interface FeatureModelChoice {
  kind: 'inherit' | 'cloud' | 'local';
  providerId?: string;
  model?: string;
  localModelId?: string;
}

export interface FeatureModelsSettings {
  heal: FeatureModelChoice;
  adVision: FeatureModelChoice;
  autoBrowse: FeatureModelChoice;
}

export interface AdBlockerSettings {
  enabled: boolean;
  /** off = nothing; light = network blocklist; aggressive = + AI cosmetic hiding. */
  mode: AdBlockerMode;
  blockTrackers: boolean;
  cosmeticFiltering: boolean;
  /** Hostnames that are never filtered. */
  allowlist: string[];
  aiVision: AiVisionSettings;
}

import type { CustomEndpoint } from '../ai/providers.js';

export type AiMode = 'auto' | 'cloud' | 'local';
export type ProviderId = 'openai' | 'anthropic' | 'gemini';
export type BuiltinAIMode = 'auto' | 'nano' | 'off';

export interface AiModelSettings {
  mode: AiMode;
  /** Cloud provider preference order (any provider id; BYOK keys required). */
  preferredOrder: string[];
  /** Local model id from MODEL_CATALOG (see ../ai/localModels). */
  localModelId: string;
  /** Fall back to cloud when local output is weak. */
  cloudFallback: boolean;
  temperature: number;
  maxTokens: number;
  /** Base URL for a custom OpenAI-compatible endpoint. */
  customBaseUrl: string;
  /** Base URL for Azure OpenAI. */
  azureBaseUrl: string;
  /** Base URL for a local Ollama server. */
  ollamaBaseUrl: string;
  /** Ollama model tag to generate with (must be pulled: `ollama pull <tag>`). */
  ollamaModel: string;
  /** Base URL for a local LM Studio server (OpenAI-compatible). */
  lmStudioBaseUrl: string;
  /** How to use Chrome built-in AI (Gemini Nano). */
  builtinAI: BuiltinAIMode;
  /** User-defined OpenAI-compatible endpoints (multi-endpoint support). */
  customEndpoints: CustomEndpoint[];
}

export type ShareVisibility = 'private' | 'unlisted' | 'public';

export interface SharingSettings {
  defaultVisibility: ShareVisibility;
  includeScreenshots: boolean;
  includePageUrl: boolean;
}

export type ThemeChoice = 'dark' | 'light' | 'system';
export type DensityChoice = 'compact' | 'comfortable';

export interface AppearanceSettings {
  theme: ThemeChoice;
  accentColor: string;
  density: DensityChoice;
  /** Show the toolbar ON/OFF badge on modified pages. */
  showPreviewBadge: boolean;
}

export interface PerSiteEntry {
  host: string;
  restyleEnabled: boolean;
  autoHeal: boolean;
  adBlock: boolean;
  note: string;
}

export interface PerSiteSettings {
  /** Default for sites with no explicit rule. */
  defaultEnabled: boolean;
  sites: PerSiteEntry[];
}

export interface BackupSettings {
  autoBackup: boolean;
  /** Days between automatic local backups. */
  backupIntervalDays: number;
  /** Include API keys in exported backups (off by default). */
  includeKeys: boolean;
  lastBackupAt: string | null;
}

export interface ReStyleSettings {
  version: 1;
  autoHeal: AutoHealSettings;
  adBlocker: AdBlockerSettings;
  featureModels: FeatureModelsSettings;
  aiModel: AiModelSettings;
  sharing: SharingSettings;
  appearance: AppearanceSettings;
  perSite: PerSiteSettings;
  backup: BackupSettings;
}

export const SETTINGS_KEY = 'restyle_settings_v1';

export const DEFAULT_SETTINGS: ReStyleSettings = {
  version: 1,
  autoHeal: {
    enabled: true,
    cadence: 'daily',
    action: 'ask',
    notifyOnHeal: true,
  },
  adBlocker: {
    enabled: true,
    mode: 'light',
    blockTrackers: true,
    cosmeticFiltering: true,
    allowlist: [],
    aiVision: { enabled: false, consentOnline: false, minConfidence: 0.75 },
  },
  featureModels: {
    heal: { kind: 'inherit' },
    adVision: { kind: 'inherit' },
    autoBrowse: { kind: 'inherit' },
  },
  aiModel: {
    mode: 'auto',
    preferredOrder: ['openai', 'anthropic', 'gemini'],
    localModelId: 'chrome-nano',
    cloudFallback: true,
    temperature: 0.3,
    // 512 default: CSS fixes are short; bounds local CPU time (~minutes not
    // hours on device models) and cloud cost. Raise it for huge restyles.
    maxTokens: 512,
    customBaseUrl: '',
    azureBaseUrl: '',
    ollamaBaseUrl: 'http://localhost:11434',
    ollamaModel: 'llama3.1',
    lmStudioBaseUrl: 'http://localhost:1234/v1',
    builtinAI: 'auto',
    customEndpoints: [],
  },
  sharing: {
    defaultVisibility: 'private',
    includeScreenshots: false,
    includePageUrl: true,
  },
  appearance: {
    theme: 'light',
    accentColor: '#8b5cf6',
    density: 'comfortable',
    showPreviewBadge: true,
  },
  perSite: {
    defaultEnabled: true,
    sites: [],
  },
  backup: {
    autoBackup: false,
    backupIntervalDays: 7,
    includeKeys: false,
    lastBackupAt: null,
  },
};

/* ------------------------------------------------------------------ */
/* Storage access (sync area preferred, local fallback)                 */
/* ------------------------------------------------------------------ */

interface ChromeStorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function storageAreas(): { sync?: ChromeStorageArea; local?: ChromeStorageArea } {
  const g = globalThis as unknown as {
    browser?: { storage?: { sync?: ChromeStorageArea; local?: ChromeStorageArea } };
    chrome?: { storage?: { sync?: ChromeStorageArea; local?: ChromeStorageArea } };
  };
  // browser.* first (Firefox native promises), chrome.* fallback.
  return {
    sync: g.browser?.storage?.sync ?? g.chrome?.storage?.sync,
    local: g.browser?.storage?.local ?? g.chrome?.storage?.local,
  };
}

const memorySettings = new Map<string, unknown>();

function lsGet(key: string): unknown {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : (JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

function lsSet(key: string, value: unknown): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* unavailable — ignore */
  }
}

function lsRemove(key: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(key);
  } catch {
    /* unavailable — ignore */
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Deep-merge stored settings over defaults so new fields survive upgrades. */
export function mergeSettings(stored: unknown): ReStyleSettings {
  if (!isRecord(stored)) return structuredCloneCompat(DEFAULT_SETTINGS);
  const out = structuredCloneCompat(DEFAULT_SETTINGS);
  for (const section of Object.keys(out) as Array<keyof ReStyleSettings>) {
    if (section === 'version') continue;
    const patch = stored[section];
    if (isRecord(patch)) {
      Object.assign(out[section] as unknown as Record<string, unknown>, patch);
    }
  }
  // Nested defaults for blobs stored before these fields existed.
  // Section merge above is shallow, so fill nested objects explicitly.
  const defVision = DEFAULT_SETTINGS.adBlocker.aiVision;
  const storedVision = (stored as Record<string, unknown>)?.['adBlocker'];
  if (!isRecord(out.adBlocker.aiVision) || Array.isArray(out.adBlocker.aiVision)) {
    out.adBlocker.aiVision = { ...defVision };
  } else {
    out.adBlocker.aiVision = { ...defVision, ...(out.adBlocker.aiVision as object) };
  }
  if (isRecord(storedVision) && !isRecord((storedVision as Record<string, unknown>)['aiVision'])) {
    out.adBlocker.aiVision = { ...defVision };
  }
  if (typeof out.adBlocker.aiVision.enabled !== 'boolean') out.adBlocker.aiVision.enabled = defVision.enabled;
  if (typeof out.adBlocker.aiVision.consentOnline !== 'boolean') {
    out.adBlocker.aiVision.consentOnline = defVision.consentOnline;
  }
  if (
    typeof out.adBlocker.aiVision.consentAt !== 'number' ||
    !Number.isFinite(out.adBlocker.aiVision.consentAt)
  ) {
    delete out.adBlocker.aiVision.consentAt;
  }
  if (
    typeof out.adBlocker.aiVision.minConfidence !== 'number' ||
    !Number.isFinite(out.adBlocker.aiVision.minConfidence)
  ) {
    out.adBlocker.aiVision.minConfidence = defVision.minConfidence;
  }
  const defFeatures = DEFAULT_SETTINGS.featureModels;
  if (!isRecord(out.featureModels as unknown)) {
    out.featureModels = structuredCloneCompat(defFeatures);
  } else {
    const feat = out.featureModels as unknown as Record<string, unknown>;
    for (const key of ['heal', 'adVision', 'autoBrowse'] as const) {
      const cur = feat[key];
      if (!isRecord(cur) || (cur['kind'] !== 'inherit' && cur['kind'] !== 'cloud' && cur['kind'] !== 'local')) {
        feat[key] = { ...defFeatures[key] };
      } else {
        feat[key] = { ...defFeatures[key], ...cur };
      }
    }
  }
  // Cross-field invariants (older blobs may disagree with themselves).
  if (out.adBlocker.mode === 'off') out.adBlocker.enabled = false;
  if (out.adBlocker.enabled && out.adBlocker.mode === 'off') out.adBlocker.mode = 'light';
  return out;
}

function structuredCloneCompat<T>(v: T): T {
  const sc = (globalThis as { structuredClone?: <U>(x: U) => U }).structuredClone;
  if (typeof sc === 'function') return sc(v);
  return JSON.parse(JSON.stringify(v)) as T;
}

export async function loadSettings(): Promise<ReStyleSettings> {
  const { sync, local } = storageAreas();
  if (sync || local) {
    const area = (sync ?? local) as ChromeStorageArea;
    try {
      const out = await area.get(SETTINGS_KEY);
      return mergeSettings(out[SETTINGS_KEY]);
    } catch {
      /* fall through to local fallbacks */
    }
  }
  if (memorySettings.has(SETTINGS_KEY)) return mergeSettings(memorySettings.get(SETTINGS_KEY));
  return mergeSettings(lsGet(SETTINGS_KEY));
}

export async function saveSettings(next: ReStyleSettings): Promise<void> {
  const { sync, local } = storageAreas();
  if (sync || local) {
    const area = (sync ?? local) as ChromeStorageArea;
    await area.set({ [SETTINGS_KEY]: next });
    return;
  }
  memorySettings.set(SETTINGS_KEY, next);
  lsSet(SETTINGS_KEY, next);
}

export async function resetSettings(): Promise<ReStyleSettings> {
  const fresh = structuredCloneCompat(DEFAULT_SETTINGS);
  const { sync, local } = storageAreas();
  if (sync) await sync.remove(SETTINGS_KEY);
  if (local) await local.remove(SETTINGS_KEY);
  memorySettings.delete(SETTINGS_KEY);
  lsRemove(SETTINGS_KEY);
  return fresh;
}

/** Subscribe to settings changes from other extension pages. Returns unsubscribe. */
export function onSettingsChanged(cb: (next: ReStyleSettings) => void): () => void {
  const g = globalThis as unknown as {
    browser?: {
      storage?: { onChanged?: { addListener: (fn: (c: Record<string, { newValue?: unknown }>, area: string) => void) => void; removeListener: (fn: (...a: never[]) => void) => void } };
    };
    chrome?: {
      storage?: { onChanged?: { addListener: (fn: (c: Record<string, { newValue?: unknown }>, area: string) => void) => void; removeListener: (fn: (...a: never[]) => void) => void } };
    };
  };
  const emitter = g.browser?.storage?.onChanged ?? g.chrome?.storage?.onChanged;
  if (!emitter) return () => undefined;
  const fn = (changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'sync' && area !== 'local') return;
    if (SETTINGS_KEY in changes) cb(mergeSettings(changes[SETTINGS_KEY]?.newValue));
  };
  emitter.addListener(fn);
  return () => emitter.removeListener(fn as (...a: never[]) => void);
}

/** Resolve the effective theme, honoring the OS preference for 'system'. */
export function resolveTheme(choice: ThemeChoice): 'dark' | 'light' {
  if (choice !== 'system') return choice;
  try {
    if (typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
  } catch {
    /* ignore */
  }
  return 'dark';
}

/** Apply the theme + accent to a document root (popup / options pages). */
export function applyAppearance(appearance: AppearanceSettings, root: HTMLElement = document.documentElement): void {
  const effective = resolveTheme(appearance.theme);
  root.classList.toggle('dark', effective === 'dark');
  root.style.colorScheme = effective;
  root.style.setProperty('--awm-accent', appearance.accentColor);
  root.style.setProperty('--restyle-accent', appearance.accentColor);
  root.dataset.density = appearance.density;
}

/* ------------------------------------------------------------------ */
/* Canonical mapping helpers (runtime bridges use these)                */
/* ------------------------------------------------------------------ */

/** Effective auto-heal behavior for a site, honoring the per-site override. */
export function effectiveAutoHeal(s: ReStyleSettings, host: string): { enabled: boolean; action: HealAction; cadence: HealCadence } {
  const entry = s.perSite.sites.find((e) => e.host.toLowerCase() === host.toLowerCase());
  const enabled = s.autoHeal.enabled && (entry ? entry.autoHeal : s.perSite.defaultEnabled);
  return { enabled, action: s.autoHeal.action, cadence: s.autoHeal.cadence };
}

/** Effective ad-blocking for a site: false when globally off, allowlisted, or per-site off. */
export function effectiveAdBlock(s: ReStyleSettings, url: string): { mode: AdBlockerMode; active: boolean } {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return { mode: 'off', active: false };
  }
  if (s.adBlocker.mode === 'off' || !s.adBlocker.enabled) return { mode: 'off', active: false };
  if (s.adBlocker.allowlist.some((d) => host === d || host.endsWith(`.${d}`))) {
    return { mode: 'off', active: false };
  }
  const entry = s.perSite.sites.find((e) => e.host.toLowerCase() === host);
  if (entry && !entry.adBlock) return { mode: 'off', active: false };
  return { mode: s.adBlocker.mode, active: true };
}

/** Master restyle switch for a site: global default ANDed with the per-site entry. */
export function effectiveRestyleEnabled(s: ReStyleSettings, host: string): boolean {
  const entry = s.perSite.sites.find((e) => e.host.toLowerCase() === host.toLowerCase());
  return entry ? entry.restyleEnabled : s.perSite.defaultEnabled;
}
