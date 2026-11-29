/**
 * AI Website Modifier — options-page storage bindings.
 *
 * Self-contained settings layer for the Task-4 options sections. Everything is
 * local-first (chrome.storage.local via {@link store}), MV3-safe (plain fetch,
 * no eval, no remote code), and shared with the background/content runners:
 *
 *   restyle:models:prefs    -> ModelPrefs (provider picker, local model, RAM tier)
 *   restyle:models:downloads-> per-model offline-download receipts
 *   restyle:account         -> local profile (display name, email, sync toggle)
 *   restyle:account:cloud   -> user-pasted Supabase URL + anon key (optional)
 *   restyle:account:session -> Supabase auth session tokens (optional)
 *
 * Heal and adblock settings live in their own modules
 * (src/heal/settings.ts, src/adblock/modes.ts) and are bound directly by
 * their sections — this file only carries what had no home yet.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ensureCloudProfile } from '../shared/sync.js';
import { store } from '../storage/store';
import type { ProviderId } from '../ai/providers';
import { getModelInfo, type ProgressCallback, type RamTier } from '../ai/localModels';

/* ------------------------------------------------------------------ */
/* Model preferences                                                   */
/* ------------------------------------------------------------------ */

/** Which engine generates restyles. 'local' is free ($0) and the default. */
export type ModelProviderChoice = 'local' | ProviderId;

export type RamTierOverride = RamTier | 'auto';

export interface ModelPrefs {
  provider: ModelProviderChoice;
  /** Local model id from MODEL_CATALOG (see ../ai/localModels). */
  localModelId: string;
  /** 'auto' = use navigator.deviceMemory detection. */
  ramTierOverride: RamTierOverride;
  /** Retry with the selected cloud provider when local output is weak. */
  cloudFallback: boolean;
  temperature: number;
  maxTokens: number;
}

export const MODELS_PREFS_KEY = 'restyle:models:prefs';

export const DEFAULT_MODEL_PREFS: ModelPrefs = {
  provider: 'local',
  localModelId: 'chrome-nano',
  ramTierOverride: 'auto',
  cloudFallback: true,
  temperature: 0.3,
  maxTokens: 2048,
};

export async function getModelPrefs(): Promise<ModelPrefs> {
  const raw = await store.get<Partial<ModelPrefs>>(MODELS_PREFS_KEY, {});
  return { ...DEFAULT_MODEL_PREFS, ...raw };
}

export async function setModelPrefs(patch: Partial<ModelPrefs>): Promise<ModelPrefs> {
  const next = { ...(await getModelPrefs()), ...patch };
  await store.set(MODELS_PREFS_KEY, next);
  return next;
}

/* ------------------------------------------------------------------ */
/* Local profile (works fully offline)                                 */
/* ------------------------------------------------------------------ */

export interface AccountProfile {
  displayName: string;
  email: string;
  /** Sync settings + styles via the browser profile (chrome.storage.sync). */
  syncEnabled: boolean;
}

export const ACCOUNT_KEY = 'restyle:account';

export const DEFAULT_ACCOUNT: AccountProfile = { displayName: '', email: '', syncEnabled: true };

export async function getAccountProfile(): Promise<AccountProfile> {
  const raw = await store.get<Partial<AccountProfile>>(ACCOUNT_KEY, {});
  return { ...DEFAULT_ACCOUNT, ...raw };
}

export async function setAccountProfile(patch: Partial<AccountProfile>): Promise<AccountProfile> {
  const next = { ...(await getAccountProfile()), ...patch };
  await store.set(ACCOUNT_KEY, next);
  return next;
}

/* ------------------------------------------------------------------ */
/* Cloud (Supabase) config + session — plain fetch, no SDK dependency   */
/* ------------------------------------------------------------------ */

export interface CloudConfig {
  url: string;
  anonKey: string;
}

export const CLOUD_CONFIG_KEY = 'restyle:account:cloud';
export const CLOUD_SESSION_KEY = 'restyle:account:session';

export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  userEmail: string;
  userId: string;
  /** Epoch ms when the access token expires. */
  expiresAt: number;
}

/** Build-time config injected by the entry point (see backend/supabase/client). */
export function getBuildCloudConfig(): CloudConfig | null {
  try {
    const env = (globalThis as Record<string, unknown>).__RESTYLE_ENV__ as
      | Record<string, string>
      | undefined;
    const url = env?.['VITE_SUPABASE_URL'] ?? '';
    const anonKey = env?.['VITE_SUPABASE_ANON_KEY'] ?? '';
    if (url && anonKey) return { url, anonKey };
  } catch {
    /* unavailable — fall through */
  }
  return null;
}

export async function getCloudConfigOverride(): Promise<CloudConfig | null> {
  const raw = await store.get<Partial<CloudConfig> | null>(CLOUD_CONFIG_KEY, null);
  if (!raw || !raw.url || !raw.anonKey) return null;
  return { url: raw.url, anonKey: raw.anonKey };
}

export async function getEffectiveCloudConfig(): Promise<{
  config: CloudConfig | null;
  source: 'build' | 'custom' | 'none';
}> {
  const build = getBuildCloudConfig();
  if (build) return { config: build, source: 'build' };
  const custom = await getCloudConfigOverride();
  if (custom) return { config: custom, source: 'custom' };
  return { config: null, source: 'none' };
}

export async function setCloudConfigOverride(cfg: CloudConfig | null): Promise<void> {
  if (!cfg) {
    await store.remove(CLOUD_CONFIG_KEY);
    return;
  }
  await store.set(CLOUD_CONFIG_KEY, cfg);
}

export async function getCloudSession(): Promise<CloudSession | null> {
  const raw = await store.get<CloudSession | null>(CLOUD_SESSION_KEY, null);
  if (!raw || !raw.accessToken || !raw.refreshToken) return null;
  return raw;
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

async function supabaseErrorText(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as {
      msg?: string;
      message?: string;
      error_description?: string;
      error?: string;
    };
    return body.msg ?? body.error_description ?? body.message ?? body.error ?? res.statusText;
  } catch {
    return res.statusText || `HTTP ${res.status}`;
  }
}

/** Send a 6–8 digit email OTP code via Supabase Auth (creates the user). */
export async function requestEmailCode(cfg: CloudConfig, email: string): Promise<void> {
  const res = await fetch(`${normalizeBaseUrl(cfg.url)}/auth/v1/otp`, {
    method: 'POST',
    headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), options: { should_create_user: true } }),
  });
  if (!res.ok) throw new Error(`Could not send sign-in code: ${await supabaseErrorText(res)}`);
}

interface SupabaseTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id?: string; email?: string };
}

/** Exchange the email OTP code for a session; persists it locally. */
export async function verifyEmailCode(
  cfg: CloudConfig,
  email: string,
  token: string,
): Promise<CloudSession> {
  const code = token.trim().replace(/\s+/g, '');
  if (!/^\d{6,8}$/.test(code)) throw new Error('Enter the 6–8 digit code from the email.');
  const res = await fetch(`${normalizeBaseUrl(cfg.url)}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), token: code, type: 'email' }),
  });
  if (!res.ok) throw new Error(`Verification failed: ${await supabaseErrorText(res)}`);
  // GoTrue nests the session ({ user, session: {...} }); accept flat too.
  const body = (await res.json()) as SupabaseTokenResponse & {
    session?: SupabaseTokenResponse;
  };
  const payload = body.session ?? body;
  const user = body.user ?? payload.user;
  if (!payload.access_token || !payload.refresh_token || !user?.id) {
    throw new Error('Unexpected sign-in response from the server.');
  }
  await ensureCloudProfile(cfg, payload.access_token, user.id, user.email ?? email.trim());
  const session: CloudSession = {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    userEmail: user.email ?? email.trim(),
    userId: user.id,
    expiresAt: Date.now() + (payload.expires_in ?? body.expires_in ?? 3600) * 1000,
  };
  await store.set(CLOUD_SESSION_KEY, session);
  return session;
}

/** Return the stored session, refreshing it when expired. Null when signed out. */
export async function refreshCloudSession(cfg: CloudConfig): Promise<CloudSession | null> {
  const current = await getCloudSession();
  if (!current) return null;
  if (current.expiresAt - Date.now() > 60_000) return current;
  const res = await fetch(`${normalizeBaseUrl(cfg.url)}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: current.refreshToken }),
  });
  if (!res.ok) {
    await store.remove(CLOUD_SESSION_KEY);
    return null;
  }
  const body = (await res.json()) as SupabaseTokenResponse;
  if (!body.access_token || !body.refresh_token) {
    await store.remove(CLOUD_SESSION_KEY);
    return null;
  }
  const next: CloudSession = {
    ...current,
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
  };
  await store.set(CLOUD_SESSION_KEY, next);
  return next;
}

export async function signOutCloud(cfg: CloudConfig): Promise<void> {
  const current = await getCloudSession();
  if (current) {
    try {
      await fetch(`${normalizeBaseUrl(cfg.url)}/auth/v1/logout`, {
        method: 'POST',
        headers: { apikey: cfg.anonKey, Authorization: `Bearer ${current.accessToken}` },
      });
    } catch {
      /* best-effort: still clear local state below */
    }
  }
  await store.remove(CLOUD_SESSION_KEY);
}

/* ------------------------------------------------------------------ */
/* Local-model download receipts                                       */
/* ------------------------------------------------------------------ */

export interface LocalDownloadEntry {
  modelId: string;
  backend: string;
  bytes: number;
  downloadedAt: number;
}

export const DOWNLOADS_KEY = 'restyle:models:downloads';

export async function getDownloadCache(): Promise<Record<string, LocalDownloadEntry>> {
  const raw = await store.get<Record<string, LocalDownloadEntry>>(DOWNLOADS_KEY, {});
  return raw && typeof raw === 'object' ? raw : {};
}

export async function setDownloadCacheEntry(entry: LocalDownloadEntry): Promise<void> {
  const cache = await getDownloadCache();
  cache[entry.modelId] = entry;
  await store.set(DOWNLOADS_KEY, cache);
}

export async function removeDownloadCacheEntry(modelId: string): Promise<void> {
  const cache = await getDownloadCache();
  delete cache[modelId];
  await store.set(DOWNLOADS_KEY, cache);
  preloadedEngines.delete(modelId);
}

/* ------------------------------------------------------------------ */
/* Offline preload (download weights without generating)               */
/* ------------------------------------------------------------------ */

/** Engines preloaded by this page so repeat visits report 'cached'. */
const preloadedEngines = new Map<string, unknown>();

/**
 * Download/cache a local model for offline use, reporting progress.
 * Chrome built-in Nano needs no download. WebLLM / Transformers.js come from
 * optional peer dependencies and throw a clear error when not installed.
 */
export async function preloadLocalModel(
  modelId: string,
  onProgress?: ProgressCallback,
): Promise<{ backend: string; bytes: number }> {
  const info = getModelInfo(modelId);
  if (!info) throw new Error(`Unknown local model "${modelId}".`);
  const total = info.sizeMB * 1024 * 1024;

  if (preloadedEngines.has(modelId)) {
    onProgress?.({ modelId, loadedBytes: total, totalBytes: total, percent: 100, status: 'cached' });
    return { backend: info.backend, bytes: total };
  }

  if (info.backend === 'chrome-nano') {
    onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent: 100, status: 'ready' });
    preloadedEngines.set(modelId, true);
    return { backend: info.backend, bytes: 0 };
  }

  if (info.backend === 'webllm') {
    let webllm: typeof import('@mlc-ai/web-llm');
    try {
      webllm = await import(/* @vite-ignore */ '@mlc-ai/web-llm');
    } catch {
      throw new Error(
        'The WebLLM runtime is not installed in this build. Pick the Chrome built-in model instead.',
      );
    }
    const engine = await webllm.CreateMLCEngine(modelId, {
      initProgressCallback: (report: { progress?: number; text?: string }) => {
        const percent = Math.round((report.progress ?? 0) * 100);
        onProgress?.({
          modelId,
          loadedBytes: Math.round((total * percent) / 100),
          totalBytes: total,
          percent,
          status: 'downloading',
        });
      },
    });
    preloadedEngines.set(modelId, engine);
    onProgress?.({ modelId, loadedBytes: total, totalBytes: total, percent: 100, status: 'ready' });
    return { backend: info.backend, bytes: total };
  }

  let transformers: typeof import('@huggingface/transformers');
  try {
    transformers = await import(/* @vite-ignore */ '@huggingface/transformers');
  } catch {
    throw new Error(
      'The Transformers.js runtime is not installed in this build. Pick another model instead.',
    );
  }
  onProgress?.({ modelId, loadedBytes: 0, totalBytes: total, percent: 5, status: 'downloading' });
  const pipe = await transformers.pipeline(info.task ?? 'text2text-generation', modelId, {
    dtype: (info.dtype ?? 'q4') as 'q4',
    progress_callback: (report: { status?: string; progress?: number }) => {
      const percent = Math.round(report.progress ?? 50);
      onProgress?.({ modelId, loadedBytes: 0, totalBytes: total, percent, status: 'downloading' });
    },
  });
  preloadedEngines.set(modelId, pipe);
  onProgress?.({ modelId, loadedBytes: total, totalBytes: total, percent: 100, status: 'ready' });
  return { backend: info.backend, bytes: total };
}

/* ------------------------------------------------------------------ */
/* React bindings                                                      */
/* ------------------------------------------------------------------ */

export type SettingStatus = 'loading' | 'ready' | 'saving' | 'error';

/**
 * Load one object-shaped key, keep it live across extension pages, and merge
 * partial saves back. Used by the self-contained options sections.
 */
export function useStoreObject<T extends object>(
  key: string,
  defaults: T,
): {
  value: T | null;
  status: SettingStatus;
  save: (patch: Partial<T>) => Promise<void>;
  refresh: () => Promise<void>;
} {
  const [value, setValue] = useState<T | null>(null);
  const [status, setStatus] = useState<SettingStatus>('loading');
  const mounted = useRef(true);
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;

  const refresh = useCallback(async () => {
    try {
      const current = await store.get<T>(key, defaultsRef.current);
      if (!mounted.current) return;
      setValue({ ...defaultsRef.current, ...current });
      setStatus((s) => (s === 'loading' ? 'ready' : s));
    } catch {
      if (mounted.current) setStatus('error');
    }
  }, [key]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const unsubscribe = store.onChange((changes) => {
      if (key in changes) void refresh();
    });
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, [key, refresh]);

  const save = useCallback(
    async (patch: Partial<T>) => {
      if (!mounted.current) return;
      setStatus('saving');
      try {
        const current = await store.get<T>(key, defaultsRef.current);
        const next = { ...current, ...patch };
        await store.set(key, next);
        if (!mounted.current) return;
        setValue({ ...defaultsRef.current, ...next });
        setStatus('ready');
      } catch {
        if (mounted.current) setStatus('error');
      }
    },
    [key],
  );

  return { value, status, save, refresh };
}

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                  */
/* ------------------------------------------------------------------ */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const mb = bytes / (1024 * 1024);
  if (mb < 1000) return `${mb >= 100 ? Math.round(mb).toString() : mb.toFixed(1)} MB`;
  return `${(mb / 1000).toFixed(1)} GB`;
}

/** Catalog sizes are stored in MB; render '~350 MB' / '~2.2 GB' / built-in. */
export function formatSizeMB(sizeMB: number): string {
  if (sizeMB <= 0) return 'built-in · 0 MB download';
  if (sizeMB < 1000) return `~${sizeMB} MB download`;
  return `~${(sizeMB / 1000).toFixed(1)} GB download`;
}

export function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return '';
  }
}
