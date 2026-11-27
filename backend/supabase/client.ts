/**
 * ReStyle AI — Supabase backend client (sharing gallery).
 *
 * Local-first: every function here degrades gracefully when Supabase is not
 * configured (missing URL/anon key) — callers treat `isCloudEnabled() ===
 * false` as "offline mode" and use the local store instead.
 *
 * Security rules enforced client-side AND by RLS:
 *  - Only CSS is ever uploaded (`css` column). JS is private-only and the
 *    publish path runs {@link scanCssForPublish} first, refusing to upload
 *    anything that fails the scan.
 *  - Auth is optional: Google OAuth + email (magic link / password), both
 *    provided by Supabase Auth with zero extra backend code.
 *
 * Install with: `npm i @supabase/supabase-js`
 */

import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { scanCssForPublish } from './scan';

/* ------------------------------------------------------------------ types */

export interface Profile {
  id: string;
  handle: string;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface Design {
  id: string;
  site: string;
  title: string;
  description: string;
  prompt: string;
  /** Shared stylesheet — CSS only, publish-scanned. */
  css: string;
  before_url: string | null;
  after_url: string | null;
  author_id: string;
  installs: number;
  /** Net score (upvotes - downvotes), maintained by DB trigger. */
  rating: number;
  still_works: boolean;
  last_checked: string | null;
  version: number;
  fork_of: string | null;
  created_at: string;
  updated_at: string;
  /** Joined author profile (present on list/discover queries). */
  author?: Pick<Profile, 'handle' | 'avatar_url'>;
}

export interface NewDesignInput {
  site: string;
  title: string;
  description?: string;
  prompt?: string;
  css: string;
  beforeFile?: File | Blob;
  afterFile?: File | Blob;
  forkOf?: string;
}

export interface DesignFilters {
  site?: string;
  query?: string;
  authorId?: string;
  orderBy?: 'rating' | 'installs' | 'recent';
  limit?: number;
  offset?: number;
}

export class PublishRejectedError extends Error {
  readonly reasons: string[];
  constructor(reasons: string[]) {
    super(`Publish rejected: ${reasons.join('; ')}`);
    this.name = 'PublishRejectedError';
    this.reasons = reasons;
  }
}

/* ------------------------------------------------------------------ client */

let cached: SupabaseClient | null = null;

function env(name: string): string | undefined {
  // Works in Vite (import.meta.env), Node (process.env), and MV3 workers.
  try {
    const vite = (globalThis as Record<string, unknown>).__RESTYLE_ENV__ as
      | Record<string, string>
      | undefined;
    if (vite?.[name]) return vite[name];
  } catch { /* ignore */ }
  try {
    const proc = (globalThis as { process?: { env?: Record<string, string> } })
      .process;
    if (proc?.env?.[name]) return proc.env[name];
  } catch { /* ignore */ }
  return undefined;
}

/** Inject env explicitly (Vite entry calls this with import.meta.env). */
export function configureCloud(vars: Record<string, string | undefined>): void {
  (globalThis as Record<string, unknown>).__RESTYLE_ENV__ = vars;
  cached = null;
}

export function cloudConfig(): { url: string; anonKey: string } | null {
  const url = env('VITE_SUPABASE_URL') ?? env('SUPABASE_URL');
  const anonKey = env('VITE_SUPABASE_ANON_KEY') ?? env('SUPABASE_ANON_KEY');
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

/** False when offline / unconfigured — callers must use the local store. */
export function isCloudEnabled(): boolean {
  return cloudConfig() !== null;
}

export function getSupabase(): SupabaseClient {
  if (cached) return cached;
  const cfg = cloudConfig();
  if (!cfg) throw new Error('Supabase is not configured (offline mode).');
  cached = createClient(cfg.url, cfg.anonKey);
  return cached;
}

/* ------------------------------------------------------------------ auth
 * Account is OPTIONAL. Google OAuth + email magic link. */

export async function signInWithGoogle(): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: currentOrigin() },
  });
  if (error) throw error;
}

export async function signInWithEmail(email: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: currentOrigin() },
  });
  if (error) throw error;
}

export async function signOut(): Promise<void> {
  await getSupabase().auth.signOut();
}

export async function getSessionUser(): Promise<User | null> {
  if (!isCloudEnabled()) return null;
  const { data } = await getSupabase().auth.getSession();
  return data.session?.user ?? null;
}

export function onAuthChange(cb: (user: User | null) => void): () => void {
  if (!isCloudEnabled()) {
    cb(null);
    return () => {};
  }
  const { data } = getSupabase().auth.onAuthStateChange((_e, s) => {
    void ensureProfile().catch(() => {});
    cb(s?.user ?? null);
  });
  return () => data.subscription.unsubscribe();
}

function currentOrigin(): string | undefined {
  try {
    return globalThis.location?.origin ?? undefined;
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ profiles */

function handleFromUser(user: User): string {
  const base =
    (user.user_metadata?.['preferred_username'] as string | undefined) ??
    user.email?.split('@')[0] ??
    `user${user.id.slice(0, 8)}`;
  const clean = base.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) ||
    `user${user.id.slice(0, 8)}`;
  return clean.startsWith('-') || clean.startsWith('_') ? `u${clean}` : clean;
}

/** Create the profile row on first sign-in (idempotent). */
export async function ensureProfile(): Promise<Profile | null> {
  const sb = getSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  const { data: existing } = await sb.from('profiles').select('*').eq(
    'id',
    user.id,
  ).maybeSingle();
  if (existing) return existing as Profile;
  const handle = handleFromUser(user);
  const avatar = (user.user_metadata?.['avatar_url'] as string | undefined) ??
    null;
  const { data, error } = await sb.from('profiles').insert({
    id: user.id,
    handle,
    avatar_url: avatar,
  }).select('*').single();
  if (error) {
    // Handle race: retry with a random suffix once.
    if (error.code === '23505') {
      const retry = await sb.from('profiles').insert({
        id: user.id,
        handle: `${handle.slice(0, 24)}${Math.floor(Math.random() * 9999)}`,
        avatar_url: avatar,
      }).select('*').single();
      if (retry.error) throw retry.error;
      return retry.data as Profile;
    }
    throw error;
  }
  return data as Profile;
}

export async function getProfile(userId: string): Promise<Profile | null> {
  const { data } = await getSupabase().from('profiles').select('*').eq(
    'id',
    userId,
  ).maybeSingle();
  return (data as Profile | null) ?? null;
}

/* ------------------------------------------------------------------ designs */

const DESIGN_SELECT =
  '*, author:profiles!designs_author_id_fkey(handle,avatar_url)';

/** Normalize user input to the canonical site key used by the DB. */
export function canonicalSite(input: string): string {
  let host = input.trim().toLowerCase();
  host = host.replace(/^[a-z]+:\/\//, '').split('/')[0]!.split('?')[0]!
    .split('#')[0]!;
  host = host.split(':')[0]!;
  if (host.startsWith('www.')) host = host.slice(4);
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)) {
    throw new Error(`Invalid site: "${input}"`);
  }
  return host;
}

export async function listDesigns(
  filters: DesignFilters = {},
): Promise<Design[]> {
  const sb = getSupabase();
  let q = sb.from('designs').select(DESIGN_SELECT);
  if (filters.site) q = q.eq('site', canonicalSite(filters.site));
  if (filters.authorId) q = q.eq('author_id', filters.authorId);
  if (filters.query?.trim()) {
    const needle = `%${filters.query.trim().replace(/[%_]/g, '')}%`;
    q = q.or(`title.ilike.${needle},description.ilike.${needle},site.ilike.${needle}`);
  }
  switch (filters.orderBy ?? 'rating') {
    case 'installs':
      q = q.order('installs', { ascending: false });
      break;
    case 'recent':
      q = q.order('created_at', { ascending: false });
      break;
    default:
      q = q.order('rating', { ascending: false }).order('installs', {
        ascending: false,
      });
  }
  const limit = Math.min(Math.max(filters.limit ?? 24, 1), 100);
  q = q.range(filters.offset ?? 0, (filters.offset ?? 0) + limit - 1);
  const { data, error } = await q;
  if (error) throw error;
  return (data as Design[]) ?? [];
}

/** Top-N designs per site for the Discover wall (default top 3 per site). */
export async function discoverTopPerSite(
  sites: string[],
  perSite = 3,
): Promise<Map<string, Design[]>> {
  const out = new Map<string, Design[]>();
  await Promise.all(
    sites.map(async (site) => {
      try {
        out.set(
          site,
          await listDesigns({ site, orderBy: 'rating', limit: perSite }),
        );
      } catch {
        out.set(site, []);
      }
    }),
  );
  return out;
}

/** Distinct sites that have published designs (for Discover + search). */
export async function listSites(limit = 200): Promise<string[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('designs').select('site').order('site')
    .limit(5000);
  if (error) throw error;
  const seen = new Set<string>();
  for (const row of (data as { site: string }[]) ?? []) seen.add(row.site);
  return [...seen].slice(0, limit);
}

export async function getDesign(id: string): Promise<Design | null> {
  const { data } = await getSupabase().from('designs').select(DESIGN_SELECT)
    .eq('id', id).maybeSingle();
  return (data as Design | null) ?? null;
}

async function uploadScreenshot(
  userId: string,
  designId: string,
  slot: 'before' | 'after',
  file: File | Blob,
): Promise<string> {
  const sb = getSupabase();
  const ext = file instanceof File && file.name.includes('.')
    ? file.name.split('.').pop()!.toLowerCase().replace(/[^a-z0-9]/g, '')
    : 'png';
  const path = `${userId}/${designId}-${slot}.${ext || 'png'}`;
  const { error } = await sb.storage.from('screenshots').upload(path, file, {
    upsert: true,
    contentType: file.type || 'image/png',
  });
  if (error) throw error;
  const { data } = sb.storage.from('screenshots').getPublicUrl(path);
  return data.publicUrl;
}

/**
 * Publish a design. CSS-ONLY: the stylesheet is scanned and the publish is
 * refused if it contains JS or dangerous constructs. JS the user wrote is
 * never uploaded — callers must not put it in `input`.
 */
export async function publishDesign(input: NewDesignInput): Promise<Design> {
  const scan = scanCssForPublish(input.css);
  if (!scan.ok) throw new PublishRejectedError(scan.reasons);

  const sb = getSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Sign in to publish.');

  const site = canonicalSite(input.site);
  const { data, error } = await sb.from('designs').insert({
    site,
    title: input.title.trim().slice(0, 120),
    description: (input.description ?? '').trim().slice(0, 2000),
    prompt: (input.prompt ?? '').slice(0, 8000),
    css: input.css,
    author_id: user.id,
    fork_of: input.forkOf ?? null,
  }).select('*').single();
  if (error) throw error;
  const design = data as Design;

  // Screenshots are best-effort: publish succeeds even if upload fails.
  const urls: { before_url?: string; after_url?: string } = {};
  if (input.beforeFile) {
    try {
      urls.before_url = await uploadScreenshot(user.id, design.id, 'before', input.beforeFile);
    } catch { /* keep going */ }
  }
  if (input.afterFile) {
    try {
      urls.after_url = await uploadScreenshot(user.id, design.id, 'after', input.afterFile);
    } catch { /* keep going */ }
  }
  if (urls.before_url || urls.after_url) {
    const { data: updated } = await sb.from('designs').update(urls).eq(
      'id',
      design.id,
    ).select('*').single();
    return (updated as Design | null) ?? design;
  }
  return design;
}

export async function updateDesign(
  id: string,
  patch: Partial<Pick<Design, 'title' | 'description' | 'css' | 'still_works'>>,
): Promise<Design> {
  if (patch.css !== undefined) {
    const scan = scanCssForPublish(patch.css);
    if (!scan.ok) throw new PublishRejectedError(scan.reasons);
  }
  const sb = getSupabase();
  const row: Record<string, unknown> = { ...patch };
  if (patch.css !== undefined) {
    // Version bump is derived server-side-safe: read-modify-write is fine
    // here because only the author can update (RLS) and conflicts are rare.
    const current = await getDesign(id);
    row['version'] = (current?.version ?? 1) + 1;
  }
  const { data, error } = await sb.from('designs').update(row).eq('id', id)
    .select('*').single();
  if (error) throw error;
  return data as Design;
}

export async function deleteDesign(id: string): Promise<void> {
  const { error } = await getSupabase().from('designs').delete().eq('id', id);
  if (error) throw error;
}

/* ------------------------------------------------------------------ votes */

export async function vote(designId: string, value: 1 | -1): Promise<void> {
  const sb = getSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Sign in to vote.');
  const { error } = await sb.from('votes').upsert({
    design_id: designId,
    user_id: user.id,
    value,
  }, { onConflict: 'design_id,user_id' });
  if (error) throw error;
}

export async function unvote(designId: string): Promise<void> {
  const sb = getSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;
  await sb.from('votes').delete().eq('design_id', designId).eq(
    'user_id',
    user.id,
  );
}

export async function myVote(designId: string): Promise<1 | -1 | 0> {
  const sb = getSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return 0;
  const { data } = await sb.from('votes').select('value').eq(
    'design_id',
    designId,
  ).eq('user_id', user.id).maybeSingle();
  return ((data as { value?: number } | null)?.value as 1 | -1) ?? 0;
}

/* ------------------------------------------------------------------ misc */

/** 1-click install from the gallery: fetch CSS + count the install. */
export async function installDesign(
  designId: string,
  dedupeKey: string,
): Promise<Design | null> {
  const sb = getSupabase();
  const design = await getDesign(designId);
  if (!design) return null;
  try {
    await sb.rpc('register_install', {
      p_design_id: designId,
      p_dedupe_key: dedupeKey.slice(0, 128),
    });
  } catch { /* counting is best-effort */ }
  return design;
}

export async function reportDesign(
  designId: string,
  reason: string,
): Promise<void> {
  const sb = getSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Sign in to report.');
  const { error } = await sb.from('reports').insert({
    design_id: designId,
    reporter_id: user.id,
    reason: reason.trim().slice(0, 500),
  });
  if (error && error.code !== '23505') throw error;
}

export async function markFreshness(
  designId: string,
  stillWorks: boolean,
): Promise<void> {
  await getSupabase().rpc('mark_freshness', {
    p_design_id: designId,
    p_still_works: stillWorks,
  });
}

/* ------------------------------------------------------------------ sync
 * Private per-user style sync (user_styles table, owner-only RLS).
 * Payloads are opaque JSON managed by the extension; the dashboard only
 * lists/deletes them. Requires migration_user_styles.sql. */

export interface UserStyleRow {
  user_id: string;
  domain: string;
  /** DomainRules JSON: { domain, rules: [...], updatedAt }. */
  rules: unknown;
  /** VersionEntry[] JSON (capped at 10, newest first). */
  versions: unknown;
  created_at: string;
  updated_at: string;
}

export async function listUserStyles(): Promise<UserStyleRow[]> {
  const sb = getSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Sign in to sync.');
  const { data, error } = await sb.from('user_styles').select('*').order('updated_at', {
    ascending: false,
  });
  if (error) throw error;
  return (data as UserStyleRow[]) ?? [];
}

export async function upsertUserStyle(
  domain: string,
  rules: unknown,
  versions: unknown,
): Promise<UserStyleRow> {
  const sb = getSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Sign in to sync.');
  const site = canonicalSite(domain);
  const { data, error } = await sb.from('user_styles').upsert({
    user_id: user.id,
    domain: site,
    rules: rules ?? { rules: [] },
    versions: Array.isArray(versions) ? versions.slice(0, 10) : [],
  }, { onConflict: 'user_id,domain' }).select('*').single();
  if (error) throw error;
  return data as UserStyleRow;
}

export async function deleteUserStyle(domain: string): Promise<void> {
  const sb = getSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new Error('Sign in to sync.');
  const { error } = await sb.from('user_styles').delete().eq('domain', canonicalSite(domain));
  if (error) throw error;
}
