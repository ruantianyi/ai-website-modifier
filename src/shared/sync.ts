/**
 * AI Website Modifier — private cross-device style sync (extension side).
 *
 * Syncs the canonical stores (`restyle:rules:*` + `restyle:versions:*`)
 * with the private `user_styles` Supabase table (owner-only RLS, see
 * backend/supabase/migration_user_styles.sql). Plain REST fetch — no SDK
 * dependency, MV3-safe.
 *
 * Conflict rule is last-writer-wins per domain (comparing `updatedAt`).
 * Everything is local-first: with no cloud config or session every entry
 * point reports `{ configured: false }` / `{ signedIn: false }` and the
 * extension works fully offline.
 */

import { store } from '../storage/store.js';
import {
  domainOf,
  normalizeDomain,
  rulesKeyFor,
  versionsKeyFor,
} from '../storage/keys.js';
import { loadDomainRules, type DomainRules } from '../storage/rules.js';
import { listVersions, type VersionEntry } from '../storage/versions.js';

/**
 * Mirrors options/storage.ts (which pulls React, so no import here):
 * CLOUD_CONFIG_KEY = user-pasted Supabase URL + anon key.
 * CLOUD_SESSION_KEY = Supabase auth session tokens.
 */
const CLOUD_CONFIG_KEY = 'restyle:account:cloud';
const CLOUD_SESSION_KEY = 'restyle:account:session';
const LAST_SYNC_KEY = 'awm_sync_last';

export interface CloudConfig {
  url: string;
  anonKey: string;
}

export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  userEmail: string;
  userId: string;
  expiresAt: number;
}

export interface RemoteStyleRow {
  user_id: string;
  domain: string;
  rules: unknown;
  versions: unknown;
  updated_at: string;
}

export interface SyncSummary {
  pushed: string[];
  pulled: string[];
  upToDate: number;
  at: number;
}

export interface LastSync {
  at: number;
  pushed: number;
  pulled: number;
  error?: string;
}

function baseUrlOf(cfg: CloudConfig): string {
  return cfg.url.trim().replace(/\/+$/, '');
}

/** Derive a valid public handle from an email (`^[a-z0-9][a-z0-9_-]{1,30}$`). */
function handleFromEmail(email: string, userId: string): string {
  let base = (email.split('@')[0] ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 31);
  if (base.length < 2) base = `${base}user`.slice(0, 31);
  if (!/^[a-z0-9]/.test(base)) base = `u${base}`.slice(0, 31);
  if (base.length < 2) base = `user${userId.replace(/[^a-z0-9]/gi, '').slice(0, 8)}`;
  return base;
}

async function supabaseErrorText(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { message?: string; error?: string; msg?: string };
    return body.message ?? body.error ?? body.msg ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/**
 * Ensure the `profiles` row every FK (designs/votes/reports/user_styles)
 * depends on. The dashboard has its own copy; the extension cannot share
 * that module (no supabase-js dependency here). Idempotent: safe to call
 * on every sign-in and sync.
 */
export async function ensureCloudProfile(
  cfg: CloudConfig,
  accessToken: string,
  userId: string,
  email: string,
): Promise<void> {
  const url = baseUrlOf(cfg);
  const headers = {
    apikey: cfg.anonKey,
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };
  const existing = await fetch(
    `${url}/rest/v1/profiles?select=id&id=eq.${encodeURIComponent(userId)}`,
    { headers },
  );
  if (existing.ok) {
    const rows = (await existing.json()) as unknown[];
    if (Array.isArray(rows) && rows.length > 0) return;
  }
  const candidates = [handleFromEmail(email, userId)];
  candidates.push(`u${userId.replace(/[^a-z0-9]/gi, '').slice(0, 8)}${Math.floor(Math.random() * 9999)}`);
  let lastError = 'unknown error';
  for (const handle of candidates) {
    const ins = await fetch(`${url}/rest/v1/profiles?select=id`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=representation' },
      body: JSON.stringify({ id: userId, handle, avatar_url: null }),
    });
    if (ins.ok) return;
    lastError = await supabaseErrorText(ins);
    if (!/duplicate|already exists|23505/i.test(lastError)) break;
  }
  throw new Error(`Signed in, but could not create your profile: ${lastError}`);
}

async function readConfig(): Promise<CloudConfig | null> {
  try {
    const raw = await store.get<Partial<CloudConfig> | null>(CLOUD_CONFIG_KEY, null);
    if (raw && raw.url && raw.anonKey) return { url: raw.url, anonKey: raw.anonKey };
  } catch {
    /* ignore */
  }
  return null;
}

async function readSession(): Promise<CloudSession | null> {
  try {
    const raw = await store.get<CloudSession | null>(CLOUD_SESSION_KEY, null);
    if (raw && raw.accessToken && raw.refreshToken && raw.userId) return raw;
  } catch {
    /* ignore */
  }
  return null;
}

/** Refresh an expired access token (mirror of options/storage.ts logic). */
async function refreshSession(cfg: CloudConfig, current: CloudSession): Promise<CloudSession | null> {
  if (current.expiresAt - Date.now() > 60_000) return current;
  try {
    const res = await fetch(`${baseUrlOf(cfg)}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: current.refreshToken }),
    });
    if (!res.ok) {
      await store.remove(CLOUD_SESSION_KEY).catch(() => undefined);
      return null;
    }
    const body = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!body.access_token || !body.refresh_token) {
      await store.remove(CLOUD_SESSION_KEY).catch(() => undefined);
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
  } catch {
    return null;
  }
}

async function authed(): Promise<{ cfg: CloudConfig; session: CloudSession } | null> {
  const cfg = await readConfig();
  if (!cfg) return null;
  const session = await readSession();
  if (!session) return null;
  const fresh = await refreshSession(cfg, session);
  if (!fresh) return null;
  return { cfg, session: fresh };
}

export async function getSyncState(): Promise<{
  configured: boolean;
  signedIn: boolean;
  email?: string;
}> {
  const cfg = await readConfig();
  if (!cfg) return { configured: false, signedIn: false };
  const session = await readSession();
  if (!session) return { configured: true, signedIn: false };
  return {
    configured: true,
    signedIn: true,
    ...(session.userEmail ? { email: session.userEmail } : {}),
  };
}

export async function getLastSync(): Promise<LastSync | null> {
  try {
    return await store.get<LastSync | null>(LAST_SYNC_KEY, null);
  } catch {
    return null;
  }
}

async function setLastSync(entry: LastSync): Promise<void> {
  try {
    await store.set(LAST_SYNC_KEY, entry);
  } catch {
    /* ignore */
  }
}

function authHeaders(cfg: CloudConfig, session: CloudSession): Record<string, string> {
  return {
    apikey: cfg.anonKey,
    Authorization: `Bearer ${session.accessToken}`,
    'Content-Type': 'application/json',
  };
}

async function throwIfHttpError(res: Response, what: string): Promise<void> {
  if (res.ok) return;
  let detail = res.statusText;
  try {
    const body = (await res.json()) as { message?: string; error?: string };
    detail = body.message ?? body.error ?? detail;
  } catch {
    /* keep statusText */
  }
  throw new Error(`${what} failed (${res.status}): ${detail}`);
}

function isDomainRules(v: unknown): v is DomainRules {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return typeof r.domain === 'string' && Array.isArray(r.rules);
}

function toMs(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const t = new Date(v).getTime();
    if (Number.isFinite(t)) return t;
  }
  return fallback;
}

/** All local domains that have a rules record (storage scan). */
async function listLocalDomains(): Promise<string[]> {
  const g = globalThis as unknown as {
    browser?: { storage?: { local?: { get(k: null): Promise<Record<string, unknown>> } } };
    chrome?: { storage?: { local?: { get(k: null): Promise<Record<string, unknown>> } } };
  };
  try {
    const area = g.browser?.storage?.local ?? g.chrome?.storage?.local;
    if (!area) return [];
    const all = await area.get(null);
    const out: string[] = [];
    for (const key of Object.keys(all ?? {})) {
      if (key.startsWith('restyle:rules:')) {
        const domain = key.slice('restyle:rules:'.length);
        if (domain && domain !== '*') out.push(domain);
      }
    }
    return out.sort();
  } catch {
    return [];
  }
}

async function fetchRemoteRows(
  cfg: CloudConfig,
  session: CloudSession,
): Promise<RemoteStyleRow[]> {
  const res = await fetch(
    `${baseUrlOf(cfg)}/rest/v1/user_styles?select=user_id,domain,rules,versions,updated_at&order=updated_at.desc`,
    { headers: authHeaders(cfg, session) },
  );
  await throwIfHttpError(res, 'Sync download');
  const json = (await res.json()) as unknown;
  return Array.isArray(json) ? (json as RemoteStyleRow[]) : [];
}

async function pushRow(
  cfg: CloudConfig,
  session: CloudSession,
  domain: string,
  rules: DomainRules,
  versions: VersionEntry[],
): Promise<void> {
  const res = await fetch(`${baseUrlOf(cfg)}/rest/v1/user_styles`, {
    method: 'POST',
    headers: { ...authHeaders(cfg, session), Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({
      user_id: session.userId,
      domain,
      rules,
      versions: versions.slice(0, 10),
    }),
  });
  await throwIfHttpError(res, `Sync upload for ${domain}`);
}

function mergeVersions(local: VersionEntry[], remote: unknown): VersionEntry[] {
  const out = [...local];
  if (Array.isArray(remote)) {
    for (const entry of remote) {
      const e = entry as Partial<VersionEntry> | null;
      if (
        e &&
        typeof e.id === 'string' &&
        typeof e.createdAt === 'number' &&
        !out.some((x) => x.id === e.id)
      ) {
        out.push(e as VersionEntry);
      }
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, 30);
}

/**
 * Bidirectional sync, last-writer-wins per domain. Throws when offline,
 * unconfigured, or signed out (callers surface getSyncState() instead).
 */
export async function syncNow(): Promise<SyncSummary> {
  const auth = await authed();
  if (!auth) throw new Error('Sign in to sync (cloud account optional).');
  const { cfg, session } = auth;
  // Profiles gate every FK write; heal here for sessions minted before
  // profile creation existed (idempotent, usually a single cached read).
  await ensureCloudProfile(cfg, session.accessToken, session.userId, session.userEmail);
  const pushed: string[] = [];
  const pulled: string[] = [];
  let upToDate = 0;

  const [localDomains, remoteRows] = await Promise.all([
    listLocalDomains(),
    fetchRemoteRows(cfg, session),
  ]);
  const remoteByDomain = new Map<string, RemoteStyleRow>();
  for (const row of remoteRows) {
    if (row && typeof row.domain === 'string' && !remoteByDomain.has(row.domain)) {
      remoteByDomain.set(row.domain, row);
    }
  }
  const domains = new Set<string>([...localDomains, ...remoteByDomain.keys()]);

  for (const domain of [...domains].sort()) {
    const clean = domain.includes('://') ? domainOf(domain) : normalizeDomain(domain);
    if (!clean) continue;
    const remote = remoteByDomain.get(clean);
    const local = await loadDomainRules(clean).catch(() => null);
    const localMs = toMs(local?.updatedAt, 0);
    const localEmpty = !local || local.rules.length === 0;
    const remoteMs = remote ? toMs(remote.updated_at, 0) : 0;

    if (!remote) {
      if (!localEmpty && local) {
        const versions = await listVersions(clean).catch(() => []);
        await pushRow(cfg, session, clean, local, versions);
        pushed.push(clean);
      } else {
        upToDate++;
      }
      continue;
    }
    if (localEmpty || remoteMs > localMs) {
      // Pull: remote wins — but skip the write when content is identical
      // (avoids timestamp churn + push/pull oscillation on equal data).
      const remoteRules = isDomainRules(remote.rules) ? remote.rules : null;
      const sameRules =
        remoteRules !== null &&
        local !== null &&
        JSON.stringify({ rules: remoteRules.rules }) === JSON.stringify({ rules: local.rules });
      if (remoteRules && !sameRules) {
        const snapshot: DomainRules = {
          ...(JSON.parse(JSON.stringify(remoteRules)) as DomainRules),
          domain: clean,
          updatedAt: Date.now(),
        };
        await store.set(rulesKeyFor(clean), snapshot);
      }
      if (!sameRules || localEmpty) {
        const localVersions = await listVersions(clean).catch(() => []);
        await store.set(versionsKeyFor(clean), mergeVersions(localVersions, remote.versions));
      }
      pulled.push(clean);
    } else if (localMs > remoteMs && local) {
      const versions = await listVersions(clean).catch(() => []);
      await pushRow(cfg, session, clean, local, versions);
      pushed.push(clean);
    } else {
      upToDate++;
    }
  }

  const summary: SyncSummary = { pushed, pulled, upToDate, at: Date.now() };
  await setLastSync({ at: summary.at, pushed: pushed.length, pulled: pulled.length });
  return summary;
}

/** Push one domain after a local save (best-effort, silent when offline). */
export async function pushDomainBestEffort(domain: string): Promise<void> {
  try {
    const auth = await authed();
    if (!auth) return;
    const clean = domain.includes('://') ? domainOf(domain) : normalizeDomain(domain);
    if (!clean) return;
    const [rules, versions] = await Promise.all([
      loadDomainRules(clean).catch(() => null),
      listVersions(clean).catch(() => []),
    ]);
    if (!rules || rules.rules.length === 0) return;
    await pushRow(auth.cfg, auth.session, clean, rules, versions);
  } catch {
    /* offline / signed out — next manual sync covers it */
  }
}
