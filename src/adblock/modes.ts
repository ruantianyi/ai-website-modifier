/**
 * AI Website Modifier — adblock modes + allowlist.
 *
 * Three modes:
 *   OFF        — no blocking at all.
 *   Light      — network blocklist (static DNR rules) only.
 *   Aggressive — blocklist + AI cosmetic clutter hiding.
 *
 * SINGLE SOURCE OF TRUTH: the v1 settings blob (`src/shared/settings.ts`,
 * edited by the options page). These accessors map the v1 `adBlocker`
 * section onto the runtime `AdblockSettings` shape, with the legacy local
 * key as a fallback when v1 is unreachable. Writes go to BOTH.
 *
 * Safety rails: the allowlist exempts login / paywall / video-player flows
 * per domain, and `isProtectedUrl()` refuses to run cosmetic hiding on
 * known auth/checkout/player pages even when the domain is not allowlisted.
 */

import { store } from '../storage/store';
import { K, domainOf, normalizeDomain } from '../storage/keys';

export type AdblockMode = 'off' | 'light' | 'aggressive';

export interface AdblockSettings {
  mode: AdblockMode;
  /** Domains fully exempt from blocking (user allowlist). */
  allowlist: string[];
  /** Cosmetic hiding enabled inside Aggressive mode (separate kill-switch). */
  cosmeticEnabled: boolean;
}

export const DEFAULT_ADBLOCK_SETTINGS: AdblockSettings = {
  mode: 'light',
  allowlist: [],
  cosmeticEnabled: true,
};

function isMode(v: unknown): v is AdblockMode {
  return v === 'off' || v === 'light' || v === 'aggressive';
}

async function readV1(): Promise<{
  mode: AdblockMode;
  allowlist: string[];
  cosmeticEnabled: boolean;
  blockTrackers: boolean;
  enabled: boolean;
} | null> {
  try {
    const { loadSettings } = await import('../shared/settings.js');
    const v1 = await loadSettings();
    const b = v1.adBlocker;
    return {
      mode: b.enabled === false ? 'off' : isMode(b.mode) ? b.mode : 'light',
      allowlist: Array.isArray(b.allowlist) ? [...b.allowlist] : [],
      cosmeticEnabled: b.cosmeticFiltering !== false,
      blockTrackers: b.blockTrackers !== false,
      enabled: b.enabled !== false,
    };
  } catch {
    return null;
  }
}

export async function getAdblockSettings(): Promise<AdblockSettings> {
  const v1 = await readV1();
  if (v1) return { mode: v1.mode, allowlist: v1.allowlist, cosmeticEnabled: v1.cosmeticEnabled };
  try {
    const raw = await store.get<Partial<AdblockSettings>>(K.adblockSettings, {});
    return {
      ...DEFAULT_ADBLOCK_SETTINGS,
      ...raw,
      allowlist: Array.isArray(raw.allowlist) ? raw.allowlist : [],
    };
  } catch {
    return { ...DEFAULT_ADBLOCK_SETTINGS, allowlist: [] };
  }
}

/** Tracker sub-blocklist switch (lives only in the v1 blob). */
export async function getBlockTrackers(): Promise<boolean> {
  const v1 = await readV1();
  return v1 ? v1.blockTrackers : true;
}

export async function setAdblockSettings(patch: Partial<AdblockSettings>): Promise<AdblockSettings> {
  const next = { ...(await getAdblockSettings()), ...patch };
  if (!isMode(next.mode)) next.mode = 'light';
  // Canonical write: v1 blob.
  try {
    const { loadSettings, saveSettings } = await import('../shared/settings.js');
    const v1 = await loadSettings();
    v1.adBlocker.mode = next.mode;
    v1.adBlocker.enabled = next.mode !== 'off';
    v1.adBlocker.allowlist = [...next.allowlist];
    v1.adBlocker.cosmeticFiltering = next.cosmeticEnabled;
    await saveSettings(v1);
  } catch {
    /* v1 unreachable — legacy key below still applies */
  }
  // Legacy mirror.
  try {
    await store.set(K.adblockSettings, next);
  } catch {
    /* ignore */
  }
  return next;
}

/** 1-click disable: turns blocking OFF entirely (mode='off'). Returns previous mode. */
export async function disableAdblock(): Promise<AdblockMode> {
  const prev = (await getAdblockSettings()).mode;
  await setAdblockSettings({ mode: 'off' });
  return prev;
}

export async function setAdblockMode(mode: AdblockMode): Promise<AdblockSettings> {
  return setAdblockSettings({ mode });
}

/* ------------------------------ allowlist --------------------------- */

export async function getAllowlist(): Promise<string[]> {
  return (await getAdblockSettings()).allowlist;
}

export async function addToAllowlist(domainOrUrl: string): Promise<string[]> {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  if (!d) return getAllowlist();
  const s = await getAdblockSettings();
  if (!s.allowlist.includes(d)) {
    return (await setAdblockSettings({ allowlist: [...s.allowlist, d] })).allowlist;
  }
  return s.allowlist;
}

export async function removeFromAllowlist(domainOrUrl: string): Promise<string[]> {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  const s = await getAdblockSettings();
  return (await setAdblockSettings({ allowlist: s.allowlist.filter((x) => x !== d) })).allowlist;
}

export async function isAllowlisted(url: string): Promise<boolean> {
  const s = await getAdblockSettings();
  const host = domainOf(url);
  return s.allowlist.some((d) => host === d || host.endsWith(`.${d}`));
}

/* ------------------------- never-break protection ------------------- */

/**
 * URL patterns for flows we must never break: login / signup / SSO,
 * checkout / payment, and video players. Checked before cosmetic hiding
 * and exposed to the DNR layer for `excludedInitiatorDomains`-style use.
 */
const PROTECTED_PATH_RES = [
  /\/login\b/i,
  /\/signin\b/i,
  /\/sign-in\b/i,
  /\/signup\b/i,
  /\/sign-up\b/i,
  /\/register\b/i,
  /\/auth\b/i,
  /\/oauth/i,
  /\/sso\b/i,
  /\/account\/(login|signin|verify|recovery)/i,
  /\/checkout\b/i,
  /\/cart\b/i,
  /\/pay(ment|wall)?\b/i,
  /\/billing\b/i,
  /\/subscribe\b/i,
  /\/watch\b/i, // video players (youtube/vimeo/…)
  /\/player\b/i,
  /\/embed\//i,
];

const PROTECTED_HOSTS = [
  'accounts.google.com',
  'login.microsoftonline.com',
  'appleid.apple.com',
  'auth0.com',
  'okta.com',
  'paypal.com',
  'stripe.com',
  'checkout.stripe.com',
  'js.stripe.com',
];

/** True when cosmetic hiding must stay off this URL no matter the mode. */
export function isProtectedUrl(url: string): boolean {
  let host = '';
  let path = '';
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase();
    path = u.pathname;
  } catch {
    return false;
  }
  if (PROTECTED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  return PROTECTED_PATH_RES.some((re) => re.test(path));
}

/**
 * Effective blocking decision for a page load. The content script / worker
 * calls this once per navigation.
 */
export async function effectiveBlockingFor(url: string): Promise<{
  network: boolean;
  cosmetic: boolean;
  reason: string;
}> {
  const s = await getAdblockSettings();
  if (s.mode === 'off') return { network: false, cosmetic: false, reason: 'mode=off' };
  if (await isAllowlisted(url)) return { network: false, cosmetic: false, reason: 'allowlisted' };
  // Per-site kill-switch from the v1 blob.
  try {
    const { loadSettings } = await import('../shared/settings.js');
    const v1 = await loadSettings();
    const host = domainOf(url);
    const entry = v1.perSite.sites.find((e) => e.host.toLowerCase() === host.toLowerCase());
    if (entry && !entry.adBlock) return { network: false, cosmetic: false, reason: 'per-site-off' };
    if (!entry && !v1.perSite.defaultEnabled) {
      return { network: false, cosmetic: false, reason: 'per-site-off' };
    }
  } catch {
    /* v1 unreachable — fall through to global mode */
  }
  if (s.mode === 'light') return { network: true, cosmetic: false, reason: 'mode=light' };
  if (isProtectedUrl(url)) return { network: true, cosmetic: false, reason: 'protected-url' };
  if (!s.cosmeticEnabled) return { network: true, cosmetic: false, reason: 'cosmetic-off' };
  return { network: true, cosmetic: true, reason: 'mode=aggressive' };
}
