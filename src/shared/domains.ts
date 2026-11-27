/**
 * ReStyle AI — canonical site keys and domain matching.
 *
 * A site key is a lowercased hostname with no scheme, port, or path, e.g.
 * "github.com". It must satisfy the same format as the Supabase
 * `designs.site` CHECK constraint so local styles and shared designs key
 * identically: ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$
 */

import type { SiteKey } from './types.js';

const SITE_KEY_RE = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;
const MAX_SITE_KEY_LENGTH = 253;

export class InvalidSiteKeyError extends Error {
  readonly input: string;
  constructor(input: string) {
    super(`Invalid site key: "${input}"`);
    this.name = 'InvalidSiteKeyError';
    this.input = input;
  }
}

export function isValidSiteKey(value: string): boolean {
  if (value.length === 0 || value.length > MAX_SITE_KEY_LENGTH || !SITE_KEY_RE.test(value)) {
    return false;
  }
  // Every dot-separated label must start and end alphanumerically
  // (rejects 'trail-.com' and '-lead.com' style labels the flat regex allows).
  return value
    .split('.')
    .every((label) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label));
}

function stripPortAndPath(host: string): string {
  const slash = host.indexOf('/');
  const withoutPath = slash === -1 ? host : host.slice(0, slash);
  // Strip :port (but not IPv6 literals, which we reject via the regex anyway).
  const colon = withoutPath.lastIndexOf(':');
  if (colon !== -1 && withoutPath.indexOf(':') === colon) {
    return withoutPath.slice(0, colon);
  }
  return withoutPath;
}

/**
 * Canonicalize a URL or bare hostname into a site key.
 * Throws InvalidSiteKeyError when the result is not a valid key.
 */
export function canonicalSiteKey(input: string): SiteKey {
  const trimmed = input.trim();
  if (!trimmed) throw new InvalidSiteKeyError(input);

  let host: string;
  if (trimmed.includes('://')) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new InvalidSiteKeyError(input);
    }
    host = url.hostname;
  } else {
    host = stripPortAndPath(trimmed);
  }
  host = host.trim().toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);

  if (!isValidSiteKey(host)) throw new InvalidSiteKeyError(input);
  return host;
}

/** Non-throwing canonicalization. Returns undefined for non-site URLs/keys. */
export function tryCanonicalSiteKey(input: string): SiteKey | undefined {
  try {
    return canonicalSiteKey(input);
  } catch {
    return undefined;
  }
}

/** Site key for an http(s) page URL, or undefined for chrome://, about:, etc. */
export function siteKeyForUrl(url: string): SiteKey | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  const host = parsed.hostname.trim().toLowerCase().replace(/\.$/, '');
  return isValidSiteKey(host) ? host : undefined;
}

export function isHttpUrl(url: string): boolean {
  try {
    const p = new URL(url).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
}

/**
 * Lookup chain for style inheritance, most specific first:
 * "a.b.example.com" -> ["a.b.example.com", "b.example.com", "example.com"].
 * Single-label hosts return just themselves.
 */
export function candidateKeys(site: SiteKey): SiteKey[] {
  const labels = site.split('.');
  const out: SiteKey[] = [];
  for (let i = 0; i < labels.length; i++) {
    const key = labels.slice(i).join('.');
    if (key.includes('.') || labels.length === 1) out.push(key);
  }
  return out;
}

/** True when `site` equals `pattern` or is a subdomain of it. */
export function siteMatches(pattern: SiteKey, site: SiteKey): boolean {
  return site === pattern || site.endsWith(`.${pattern}`);
}

/**
 * Naive registrable domain (last two labels). Good enough for grouping;
 * NOT a public-suffix-list implementation (co.uk etc. collapse to "co.uk").
 */
export function rootDomain(site: SiteKey): string {
  const labels = site.split('.');
  return labels.length <= 2 ? site : labels.slice(-2).join('.');
}
