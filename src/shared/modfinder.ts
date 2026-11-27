/**
 * AI Website Modifier — public mod finder ("Ask AI to find a public mod").
 *
 * Searches the shared Supabase `designs` gallery over plain REST (no
 * @supabase/js dependency) and optionally asks the configured AI provider
 * to pick the best match. Every entry point degrades gracefully: missing
 * Supabase config, offline state, or a missing/renamed table or columns
 * surface as `{ ok: false, error }` — never an unhandled throw to the UI.
 *
 * No dependency on @types/chrome: storage access goes through a minimal
 * structural interface resolved off `globalThis`, mirroring
 * `src/ai/providers.ts`.
 */

import type { ChatMessage } from '../ai/providers.js';

/* ------------------------------------------------------------------ types */

export interface PublicMod {
  id: string;
  site: string;
  title: string;
  prompt: string;
  /** Shared stylesheet (CSS only). */
  css: string;
  author: string;
  installs: number;
  rating: number;
  /** 0-100 freshness score, or null when the backend does not report one. */
  stillWorksPct: number | null;
  updatedAt: string;
}

export interface ModSearchResult {
  ok: boolean;
  mods: PublicMod[];
  error?: string;
}

export interface AiModPick {
  id: string;
  reason: string;
}

export interface PreparedMod {
  mod: PublicMod | null;
  reason: string;
}

/* ------------------------------------------------------------------ config */

const SUPABASE_URL_KEY = 'awm_supabase_url';
const SUPABASE_ANON_KEY = 'awm_supabase_key';
/** Canonical cloud config written by Settings → Account (preferred). */
const CLOUD_CONFIG_KEY = 'restyle:account:cloud';

const SETUP_HINT =
  'Public mod search is not configured. Open AI Website Modifier settings and set your ' +
  'Supabase URL and anon key to enable the community gallery.';

const MOD_SELECT_FULL =
  'id,site,title,prompt,css,author_id,installs,rating,still_works,updated_at';
const MOD_SELECT_COMPAT = 'id,site,title,prompt,css,installs,rating,updated_at';
const MOD_SELECT_MINIMAL = 'id,site,title,css';

const SEARCH_LIMIT = 12;

interface ChromeStorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function chromeLocalArea(): ChromeStorageArea | undefined {
  const g = globalThis as unknown as {
    browser?: { storage?: { local?: ChromeStorageArea } };
    chrome?: { storage?: { local?: ChromeStorageArea } };
  };
  // browser.* first (Firefox native promises), chrome.* fallback.
  return g.browser?.storage?.local ?? g.chrome?.storage?.local;
}

/** In-memory fallback for tests / non-extension pages. */
const memoryConfig = new Map<string, string>();

function localStorageGet(key: string): string | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function localStorageSet(key: string, value: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable (private mode, SW scope) — ignore */
  }
}

async function readConfigValue(key: string): Promise<string | undefined> {
  const area = chromeLocalArea();
  if (area) {
    try {
      const out = await area.get(key);
      const v = out[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
    } catch {
      return undefined;
    }
    return undefined;
  }
  return memoryConfig.get(key) ?? localStorageGet(key);
}

/** Persist Supabase config (options page / tests). Empty values clear it. */
export async function setSupabaseConfig(url: string, anonKey: string): Promise<void> {
  const area = chromeLocalArea();
  if (area) {
    if (!url.trim() || !anonKey.trim()) {
      await area.remove([SUPABASE_URL_KEY, SUPABASE_ANON_KEY]);
    } else {
      await area.set({ [SUPABASE_URL_KEY]: url.trim(), [SUPABASE_ANON_KEY]: anonKey.trim() });
    }
    return;
  }
  if (!url.trim() || !anonKey.trim()) {
    memoryConfig.delete(SUPABASE_URL_KEY);
    memoryConfig.delete(SUPABASE_ANON_KEY);
    localStorageSet(SUPABASE_URL_KEY, null);
    localStorageSet(SUPABASE_ANON_KEY, null);
  } else {
    memoryConfig.set(SUPABASE_URL_KEY, url.trim());
    memoryConfig.set(SUPABASE_ANON_KEY, anonKey.trim());
    localStorageSet(SUPABASE_URL_KEY, url.trim());
    localStorageSet(SUPABASE_ANON_KEY, anonKey.trim());
  }
}

interface SupabaseConfig {
  url: string;
  anonKey: string;
}

async function readConfigRecord(): Promise<Record<string, unknown> | null> {
  const area = chromeLocalArea();
  if (area) {
    try {
      return await area.get(CLOUD_CONFIG_KEY);
    } catch {
      return null;
    }
  }
  return null;
}

async function getSupabaseConfig(): Promise<SupabaseConfig | null> {
  // Preferred: the canonical cloud config from Settings → Account.
  try {
    const rec = await readConfigRecord();
    const cfg = rec?.[CLOUD_CONFIG_KEY] as { url?: unknown; anonKey?: unknown } | undefined;
    if (cfg && typeof cfg.url === 'string' && typeof cfg.anonKey === 'string' && cfg.url && cfg.anonKey) {
      return { url: cfg.url.replace(/\/+$/, ''), anonKey: cfg.anonKey };
    }
  } catch {
    /* fall through to legacy keys */
  }
  const url = await readConfigValue(SUPABASE_URL_KEY);
  const anonKey = await readConfigValue(SUPABASE_ANON_KEY);
  if (!url || !anonKey) return null;
  return { url: url.replace(/\/+$/, ''), anonKey };
}

/* ------------------------------------------------------------------ rows */

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function asNumber(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return fallback;
}

function asAuthor(v: unknown, fallback: string): string {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'object' && v !== null && 'handle' in v) {
    const handle = (v as Record<string, unknown>)['handle'];
    if (typeof handle === 'string' && handle.trim()) return handle.trim();
  }
  return fallback;
}

/** Accepts the `still_works_pct` column or the legacy `still_works` flag. */
function asStillWorksPct(row: Record<string, unknown>): number | null {
  const pct = row['still_works_pct'];
  if (typeof pct === 'number' && Number.isFinite(pct)) return pct;
  if (typeof pct === 'string' && pct.trim() && Number.isFinite(Number(pct))) return Number(pct);
  if (row['still_works'] === true) return 100;
  if (row['still_works'] === false) return 0;
  return null;
}

/** Shorten a raw author uuid for display (handles are joined separately). */
function shortAuthorId(v: string): string {
  return /^[0-9a-f-]{36}$/i.test(v) ? `user-${v.slice(0, 8)}` : v;
}

/** Defensive row mapping: unknown/missing columns fall back, never throw. */
function toPublicMod(row: unknown): PublicMod | null {
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Record<string, unknown>;
  const id = asString(r['id']);
  const css = asString(r['css']);
  if (!id || !css) return null;
  return {
    id,
    site: asString(r['site'], 'unknown') || 'unknown',
    title: asString(r['title'], 'Untitled mod') || 'Untitled mod',
    prompt: asString(r['prompt']),
    css,
    author: asAuthor(r['author'], shortAuthorId(asString(r['author_id'], 'unknown') || 'unknown')),
    installs: asNumber(r['installs']),
    rating: asNumber(r['rating']),
    stillWorksPct: asStillWorksPct(r),
    updatedAt: asString(r['updated_at']),
  };
}

/* ------------------------------------------------------------------ search */

function buildDesignsUrl(
  base: string,
  select: string,
  query: string,
  site: string | undefined,
): string {
  const params = new URLSearchParams();
  params.set('select', select);
  const cleanSite = site?.trim().toLowerCase();
  if (cleanSite) params.set('site', `eq.${cleanSite}`);
  const needle = query.trim().replace(/[%_*(),"]/g, '').slice(0, 80);
  if (needle) {
    params.set('or', `(title.ilike.*${needle}*,prompt.ilike.*${needle}*,site.ilike.*${needle}*)`);
  }
  params.set('order', 'installs.desc');
  params.set('limit', String(SEARCH_LIMIT));
  return `${base}/rest/v1/designs?${params.toString()}`;
}

async function fetchDesigns(
  cfg: SupabaseConfig,
  select: string,
  query: string,
  site: string | undefined,
): Promise<unknown> {
  const res = await fetch(buildDesignsUrl(cfg.url, select, query, site), {
    headers: {
      apikey: cfg.anonKey,
      Authorization: `Bearer ${cfg.anonKey}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { message?: string };
      if (body.message) detail = body.message;
    } catch {
      /* keep statusText */
    }
    throw new Error(`Supabase ${res.status}: ${detail}`);
  }
  return res.json() as Promise<unknown>;
}

/**
 * Search the public `designs` gallery. Tolerates a missing table or
 * renamed columns by retrying narrower selects; any failure returns
 * `{ ok: false, error }` instead of throwing.
 */
export async function searchPublicMods(query: string, site?: string): Promise<ModSearchResult> {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, mods: [], error: 'You appear to be offline. Reconnect and try again.' };
    }
    const cfg = await getSupabaseConfig();
    if (!cfg) {
      return { ok: false, mods: [], error: SETUP_HINT };
    }
    const selects = [MOD_SELECT_FULL, MOD_SELECT_COMPAT, MOD_SELECT_MINIMAL];
    let lastError = 'Unknown error.';
    for (const select of selects) {
      try {
        const json = await fetchDesigns(cfg, select, query, site);
        const rows = Array.isArray(json) ? json : [];
        const mods: PublicMod[] = [];
        for (const row of rows) {
          const mod = toPublicMod(row);
          if (mod) mods.push(mod);
        }
        mods.sort((a, b) => b.installs - a.installs);
        return { ok: true, mods: mods.slice(0, SEARCH_LIMIT) };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    return {
      ok: false,
      mods: [],
      error: `Public mod search failed (${lastError}). The shared gallery may be unavailable or its schema may differ.`,
    };
  } catch (err) {
    return { ok: false, mods: [], error: err instanceof Error ? err.message : String(err) };
  }
}

/* ------------------------------------------------------------------ AI rank */

function buildRankMessages(query: string, site: string, candidates: PublicMod[]): ChatMessage[] {
  const lines = candidates.slice(0, SEARCH_LIMIT).map((c, i) => {
    const snippet = c.prompt ? ` — "${c.prompt.slice(0, 140)}"` : '';
    return `${i + 1}. id=${c.id} title="${c.title.slice(0, 80)}" by ${c.author} installs=${c.installs} rating=${c.rating}${snippet}`;
  });
  return [
    {
      role: 'system',
      content:
        'You pick the best community CSS mod for a restyle request. ' +
        'Reply with JSON only: {"id": "<chosen mod id>", "reason": "<one short sentence>"}.',
    },
    {
      role: 'user',
      content:
        `Request: "${query.slice(0, 300)}" (site: ${site}).\n` +
        `Candidates:\n${lines.join('\n')}\nReply with JSON only.`,
    },
  ];
}

/** Code-fence tolerant `{ "id", "reason" }` extraction; null when unparseable. */
function extractJsonPick(text: string): { id?: unknown; reason?: unknown } | null {
  const stripped = text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(stripped.slice(start, end + 1)) as { id?: unknown; reason?: unknown };
  } catch {
    return null;
  }
}

/**
 * Ask the model to pick the best candidate id + reason. Falls back to the
 * first (most-installed) candidate whenever the model is unavailable or its
 * reply is unparseable — never throws.
 */
export async function rankModsWithAI(
  query: string,
  site: string,
  candidates: PublicMod[],
): Promise<AiModPick> {
  const fallback = candidates[0];
  if (!fallback) return { id: '', reason: 'No matching mods found.' };
  try {
    const { generateAuto } = await import('../ai/providers.js');
    const result = await generateAuto(buildRankMessages(query, site, candidates), {
      temperature: 0.2,
      maxTokens: 256,
    });
    const parsed = extractJsonPick(result.text);
    const id = typeof parsed?.id === 'string' ? parsed.id : '';
    const reason =
      typeof parsed?.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim()
        : 'Best match for your request.';
    const match = candidates.find((c) => c.id === id);
    if (!match) {
      return {
        id: fallback.id,
        reason: `AI pick was unclear, showing the most-installed match: ${fallback.title}.`,
      };
    }
    return { id: match.id, reason };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      id: fallback.id,
      reason: `AI ranking unavailable (${detail}); showing the most-installed match.`,
    };
  }
}

/** Fetch one design by id (for background apply-by-id). Null when unavailable. */
export async function getPublicModById(id: string): Promise<PublicMod | null> {
  try {
    const clean = id.trim();
    if (!clean) return null;
    const cfg = await getSupabaseConfig();
    if (!cfg) return null;
    const params = new URLSearchParams();
    params.set('select', MOD_SELECT_FULL);
    params.set('id', `eq.${clean}`);
    params.set('limit', '1');
    const res = await fetch(`${cfg.url}/rest/v1/designs?${params.toString()}`, {
      headers: {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${cfg.anonKey}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as unknown;
    const rows = Array.isArray(json) ? json : [];
    for (const row of rows) {
      const mod = toPublicMod(row);
      if (mod) return mod;
    }
    return null;
  } catch {
    return null;
  }
}

function newDedupeKey(): string {
  try {
    const c = globalThis.crypto as unknown as { randomUUID?: () => string } | undefined;
    if (c && typeof c.randomUUID === 'function') return `awm-${c.randomUUID()}`;
  } catch {
    /* fall through */
  }
  return `awm-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffffff).toString(36)}`;
}

/**
 * Best-effort install ping (anonymous `register_install` RPC). Never throws;
 * returns the new install count when the backend reports one.
 */
export async function registerInstall(designId: string): Promise<number | null> {
  try {
    const cfg = await getSupabaseConfig();
    if (!cfg || !designId.trim()) return null;
    const res = await fetch(`${cfg.url}/rest/v1/rpc/register_install`, {
      method: 'POST',
      headers: {
        apikey: cfg.anonKey,
        Authorization: `Bearer ${cfg.anonKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_design_id: designId.trim(), p_dedupe_key: newDedupeKey() }),
    });
    if (!res.ok) return null;
    const count = (await res.json()) as unknown;
    return typeof count === 'number' ? count : null;
  } catch {
    return null;
  }
}

/** Search the gallery, then let AI pick the best mod. Never throws. */
export async function findAndPrepareMod(query: string, site: string): Promise<PreparedMod> {
  const found = await searchPublicMods(query, site);
  if (!found.ok) return { mod: null, reason: found.error ?? 'Search failed.' };
  if (found.mods.length === 0) {
    return { mod: null, reason: `No public mods matched "${query.trim() || site}". Try different keywords.` };
  }
  const pick = await rankModsWithAI(query, site, found.mods);
  const mod = found.mods.find((m) => m.id === pick.id) ?? found.mods[0] ?? null;
  return { mod, reason: pick.reason };
}
