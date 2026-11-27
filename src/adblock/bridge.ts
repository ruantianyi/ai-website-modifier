/**
 * AI Website Modifier — adblock settings bridge (Task 7).
 *
 * Glue between the shared options-page settings (`ReStyleSettings`) and the
 * adblock engine (`modes.ts` + `dynamic.ts` + DNR static rulesets):
 *
 *  - `syncAdblockFromSettings` maps options UI state to an engine mode and
 *    applies the matching static ruleset (light vs aggressive superset).
 *  - `setSiteBlocking` / `oneClickDisable` implement the per-site allowlist
 *    and 1-click disable, with DNR exemptions + cosmetic-clear broadcast.
 *  - `validateAiSelectors` / `mergeAiCosmeticRules` persist AI-detected
 *    dynamic cosmetic rules per domain with strict safety validation.
 *  - `handleAdblockMessage` is a background-worker dispatcher for the above.
 *
 * DNR access is structural (`chrome` then `browser` namespace) with an
 * in-memory stub fallback so every function stays testable outside the
 * extension. No @types/chrome dependency.
 */

import {
  getAdblockSettings,
  getBlockTrackers,
  setAdblockSettings,
  addToAllowlist,
  removeFromAllowlist,
  effectiveBlockingFor,
  isProtectedUrl,
  type AdblockMode,
} from './modes';
import { emergencyDisable, exemptDomain, unexemptDomain, type DnrRule } from './dynamic';
import { MAX_COSMETIC_SELECTORS, getCosmeticRecord, type CosmeticRecord } from './clutter';
import { store } from '../storage/store';
import { cosmeticKeyFor, domainOf, normalizeDomain } from '../storage/keys';
import { loadSettings, saveSettings, type ReStyleSettings } from '../shared/settings';
import { tryCanonicalSiteKey } from '../shared/domains';

/** Static ruleset ids declared in the manifest `rule_resources`. */
export const RULESET_IDS = {
  light: 'restyle_blocklist_light',
  aggressive: 'restyle_blocklist_aggressive',
  trackers: 'restyle_blocklist_trackers',
} as const;

/** Predecessor single-ruleset id (modes/dynamic era); disabled on switch. */
export const LEGACY_RULESET_ID = 'restyle_blocklist';

/** Broadcast type telling content scripts to drop cosmetic hiding. */
export const COSMETIC_CLEARED_MESSAGE = 'RESTYLE_ADBLOCK_CLEARED';

/* ------------------------- structural DNR access -------------------- */

interface DnrApi {
  updateDynamicRules(o: { addRules?: DnrRule[]; removeRuleIds?: number[] }): Promise<void>;
  getDynamicRules(): Promise<DnrRule[]>;
  updateEnabledRulesets(o: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }): Promise<void>;
  getEnabledRulesets(): Promise<string[]>;
}

function realDnr(): DnrApi | undefined {
  const g = globalThis as unknown as {
    chrome?: { declarativeNetRequest?: DnrApi };
    browser?: { declarativeNetRequest?: DnrApi };
  };
  return g.chrome?.declarativeNetRequest ?? g.browser?.declarativeNetRequest;
}

const stubState = {
  enabledRulesets: new Set<string>([RULESET_IDS.light]),
  dynamicRules: new Map<number, DnrRule>(),
};

async function dnr(): Promise<DnrApi> {
  const real = realDnr();
  if (real) return real;
  return {
    updateDynamicRules: async ({ addRules, removeRuleIds }) => {
      for (const id of removeRuleIds ?? []) stubState.dynamicRules.delete(id);
      for (const r of addRules ?? []) stubState.dynamicRules.set(r.id, r);
    },
    getDynamicRules: async () => [...stubState.dynamicRules.values()],
    updateEnabledRulesets: async ({ enableRulesetIds, disableRulesetIds }) => {
      for (const id of enableRulesetIds ?? []) stubState.enabledRulesets.add(id);
      for (const id of disableRulesetIds ?? []) stubState.enabledRulesets.delete(id);
    },
    getEnabledRulesets: async () => [...stubState.enabledRulesets],
  };
}

export async function listEnabledRulesetsSafe(): Promise<string[]> {
  try {
    return await (await dnr()).getEnabledRulesets();
  } catch {
    return [];
  }
}

export async function listDynamicRulesSafe(): Promise<DnrRule[]> {
  try {
    return await (await dnr()).getDynamicRules();
  } catch {
    return [];
  }
}

/* --------------------------- ruleset switching ---------------------- */

export interface ModeApplyResult {
  mode: AdblockMode;
  enabledRulesets: string[];
}

export interface RulesetOptions {
  /** Enable the trackers ruleset alongside the mode ruleset. Default true. */
  trackers?: boolean;
}

/**
 * Enable exactly the static ruleset for `mode` (aggressive is a superset of
 * light, so modes switch rather than stack), plus the trackers ruleset when
 * `options.trackers` is true. Throws a descriptive error when the manifest
 * does not declare a target ruleset.
 */
export async function applyRulesetsForMode(
  mode: AdblockMode,
  options: RulesetOptions = {},
): Promise<ModeApplyResult> {
  const api = await dnr();
  if (mode === 'off') {
    await disableAllBlocklistRulesets();
    return { mode, enabledRulesets: await listEnabledRulesetsSafe() };
  }
  const wantTrackers = options.trackers !== false;
  const enable: string[] = [mode === 'aggressive' ? RULESET_IDS.aggressive : RULESET_IDS.light];
  if (wantTrackers) enable.push(RULESET_IDS.trackers);
  const disable: string[] = [
    mode === 'aggressive' ? RULESET_IDS.light : RULESET_IDS.aggressive,
    ...(wantTrackers ? [] : [RULESET_IDS.trackers]),
    LEGACY_RULESET_ID,
  ];
  try {
    await api.updateEnabledRulesets({ enableRulesetIds: enable, disableRulesetIds: disable });
  } catch {
    // Legacy id may be unknown (already migrated manifest): retry without it.
    try {
      await api.updateEnabledRulesets({
        enableRulesetIds: enable,
        disableRulesetIds: disable.filter((id) => id !== LEGACY_RULESET_ID),
      });
    } catch {
      throw new Error(
        `Cannot enable DNR ruleset "${enable[0]}" — is it declared under declarative_net_request.rule_resources in the manifest?`,
      );
    }
  }
  return { mode, enabledRulesets: await listEnabledRulesetsSafe() };
}

/** Disable every known blocklist ruleset (used by mode=off). Never throws. */
export async function disableAllBlocklistRulesets(): Promise<void> {
  try {
    await (
      await dnr()
    ).updateEnabledRulesets({
      disableRulesetIds: [
        RULESET_IDS.light,
        RULESET_IDS.aggressive,
        RULESET_IDS.trackers,
        LEGACY_RULESET_ID,
      ],
    });
  } catch {
    try {
      await (
        await dnr()
      ).updateEnabledRulesets({
        disableRulesetIds: [RULESET_IDS.light, RULESET_IDS.aggressive, RULESET_IDS.trackers],
      });
    } catch {
      /* DNR unavailable — nothing to disable */
    }
  }
}

/** Persist `mode` and apply it to the DNR layer (rulesets + dynamics). */
export async function setModeAndApply(mode: AdblockMode): Promise<ModeApplyResult> {
  await setAdblockSettings({ mode });
  if (mode === 'off') {
    try {
      await emergencyDisable();
    } catch {
      /* legacy/dynamic layer absent — continue */
    }
    return applyRulesetsForMode('off');
  }
  return applyRulesetsForMode(mode, { trackers: await getBlockTrackers() });
}

/* ------------------ granular exempt fallback (Firefox) -------------- */

const GRANULAR_RULE_ID_START = 200000;
const GRANULAR_RESOURCE_TYPES = [
  'script',
  'image',
  'xmlhttprequest',
  'sub_frame',
  'media',
  'font',
  'stylesheet',
  'other',
];

function hashDomain(d: string): number {
  let h = 0;
  for (let i = 0; i < d.length; i++) h = (h * 31 + d.charCodeAt(i)) >>> 0;
  return h % 40000;
}

function granularRuleIds(domain: string): number[] {
  const base = GRANULAR_RULE_ID_START + hashDomain(domain) * GRANULAR_RESOURCE_TYPES.length;
  return GRANULAR_RESOURCE_TYPES.map((_, i) => base + i);
}

/**
 * Exempt `domain` with per-resourceType `allow` rules. Fallback for engines
 * where `allowAllRequests` is unavailable; also used when the primary
 * `exemptDomain` call rejects. Returns the installed rule ids.
 */
export async function exemptDomainGranular(domainOrUrl: string): Promise<number[]> {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  if (!d) return [];
  const ids = granularRuleIds(d);
  const api = await dnr();
  const addRules: DnrRule[] = ids.map((id, i) => ({
    id,
    priority: 1000,
    action: { type: 'allow' },
    condition: { initiatorDomains: [d], resourceTypes: [GRANULAR_RESOURCE_TYPES[i]] },
  }));
  await api.updateDynamicRules({ removeRuleIds: ids, addRules });
  return ids;
}

/** Remove the granular exemption rules for `domain`. Never throws. */
export async function unexemptDomainGranular(domainOrUrl: string): Promise<void> {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  if (!d) return;
  try {
    await (await dnr()).updateDynamicRules({ removeRuleIds: granularRuleIds(d) });
  } catch {
    /* ignore */
  }
}

/* --------------------- options-settings synchronization ------------- */

export interface SyncSummary {
  mode: AdblockMode;
  cosmeticEnabled: boolean;
  allowlist: string[];
  enabledRulesets: string[];
  changed: boolean;
}

/**
 * Map the shared options-page settings onto the engine and apply them.
 * The v1 `mode` is authoritative (off/light/aggressive); the trackers
 * ruleset follows `blockTrackers`. The engine allowlist is rebuilt
 * authoritatively from the v1 allowlist plus every per-site entry with
 * adBlock=false, so re-enabling a site actually removes it. DNR
 * exemptions are refreshed for every allowlisted domain.
 */
export async function syncAdblockFromSettings(settings?: ReStyleSettings): Promise<SyncSummary> {
  const s = settings ?? (await loadSettings());
  const mode: AdblockMode = !s.adBlocker.enabled || s.adBlocker.mode === 'off' ? 'off' : s.adBlocker.mode;

  const allow = new Set<string>();
  for (const h of s.adBlocker.allowlist) {
    const c = tryCanonicalSiteKey(h);
    if (c) allow.add(c);
  }
  for (const site of s.perSite.sites) {
    if (!site.adBlock) {
      const c = tryCanonicalSiteKey(site.host);
      if (c) allow.add(c);
    }
  }

  const current = await getAdblockSettings();
  const merged = [...allow].sort();
  const sameList =
    merged.length === current.allowlist.length && merged.every((d) => current.allowlist.includes(d));
  const changed =
    current.mode !== mode || current.cosmeticEnabled !== s.adBlocker.cosmeticFiltering || !sameList;
  // Drop stale exemptions before rebuilding the authoritative set.
  for (const d of current.allowlist) {
    if (!allow.has(d)) {
      try {
        await unexemptDomain(d);
      } catch {
        /* ignore */
      }
      await unexemptDomainGranular(d);
    }
  }
  await setAdblockSettings({
    mode,
    cosmeticEnabled: s.adBlocker.cosmeticFiltering,
    allowlist: merged,
  });

  if (mode === 'off') {
    try {
      await emergencyDisable();
    } catch {
      /* ignore */
    }
    await disableAllBlocklistRulesets();
  } else {
    for (const d of merged) {
      try {
        await exemptDomain(d);
      } catch {
        try {
          await exemptDomainGranular(d);
        } catch {
          /* DNR unavailable (tests) — allowlist still enforced content-side */
        }
      }
    }
    await applyRulesetsForMode(mode, { trackers: s.adBlocker.blockTrackers });
  }
  return {
    mode,
    cosmeticEnabled: s.adBlocker.cosmeticFiltering,
    allowlist: merged,
    enabledRulesets: await listEnabledRulesetsSafe(),
    changed,
  };
}

/* ------------------- per-site allowlist + 1-click disable ------------ */

export interface SiteBlockingState {
  site: string;
  /** False means the site is allowlisted (blocking off for it). */
  blockingEnabled: boolean;
  allowlisted: boolean;
}

async function mirrorPerSiteAdBlock(site: string, enabled: boolean): Promise<void> {
  const s = await loadSettings();
  const found = s.perSite.sites.find((e) => tryCanonicalSiteKey(e.host) === site);
  if (found) {
    found.adBlock = enabled;
  } else {
    s.perSite.sites.push({
      host: site,
      restyleEnabled: true,
      autoHeal: true,
      adBlock: enabled,
      note: '',
    });
  }
  await saveSettings(s);
}

/**
 * Turn blocking on/off for one site. Disabling adds the site to the engine
 * allowlist, installs a DNR exemption (primary, granular fallback), and
 * mirrors the choice into the shared per-site settings.
 */
export async function setSiteBlocking(
  siteOrUrl: string,
  enabled: boolean,
): Promise<SiteBlockingState> {
  const site = tryCanonicalSiteKey(siteOrUrl) ?? normalizeDomain(siteOrUrl);
  if (!site) throw new Error(`Invalid site: "${siteOrUrl}"`);
  if (enabled) {
    await removeFromAllowlist(site);
    try {
      await unexemptDomain(site);
    } catch {
      /* ignore */
    }
    await unexemptDomainGranular(site);
  } else {
    await addToAllowlist(site);
    try {
      await exemptDomain(site);
    } catch {
      try {
        await exemptDomainGranular(site);
      } catch {
        /* DNR unavailable — enforcement stays content-side */
      }
    }
  }
  try {
    await mirrorPerSiteAdBlock(site, enabled);
  } catch {
    /* shared settings unavailable — engine state already persisted */
  }
  return { site, blockingEnabled: enabled, allowlisted: !enabled };
}

async function broadcastCosmeticClear(): Promise<number> {
  const g = globalThis as unknown as {
    chrome?: {
      tabs?: {
        query(q: Record<string, unknown>): Promise<Array<{ id?: number }>>;
        sendMessage(tabId: number, msg: unknown): Promise<unknown>;
      };
    };
    browser?: {
      tabs?: {
        query(q: Record<string, unknown>): Promise<Array<{ id?: number }>>;
        sendMessage(tabId: number, msg: unknown): Promise<unknown>;
      };
    };
  };
  const tabs = g.chrome?.tabs ?? g.browser?.tabs;
  if (!tabs) return 0;
  try {
    const found = await tabs.query({ url: ['http://*/*', 'https://*/*'] });
    let notified = 0;
    for (const t of found) {
      if (t.id === undefined) continue;
      try {
        await tabs.sendMessage(t.id, { type: COSMETIC_CLEARED_MESSAGE });
        notified++;
      } catch {
        /* tab without a content script — skip */
      }
    }
    return notified;
  } catch {
    return 0;
  }
}

export interface DisableResult {
  scope: 'site' | 'global';
  mode: AdblockMode;
  previousMode: AdblockMode;
  site?: string;
  notifiedTabs: number;
}

/**
 * 1-click disable. `site` scope allowlists the page's domain (network +
 * cosmetic off there); `global` scope switches the whole engine off.
 * Content scripts are told to drop cosmetic hiding immediately.
 */
export async function oneClickDisable(
  url: string,
  scope: 'site' | 'global' = 'site',
): Promise<DisableResult> {
  const previousMode = (await getAdblockSettings()).mode;
  if (scope === 'global') {
    await setModeAndApply('off');
    const notifiedTabs = await broadcastCosmeticClear();
    return { scope, mode: 'off', previousMode, notifiedTabs };
  }
  const site = tryCanonicalSiteKey(url) ?? normalizeDomain(domainOf(url) || url);
  if (!site) throw new Error(`Invalid URL: "${url}"`);
  await setSiteBlocking(site, false);
  const notifiedTabs = await broadcastCosmeticClear();
  return {
    scope,
    mode: (await getAdblockSettings()).mode,
    previousMode,
    site,
    notifiedTabs,
  };
}

/* ------------------------------ popup state ------------------------- */

export interface BlockerState {
  mode: AdblockMode;
  cosmeticEnabled: boolean;
  allowlisted: boolean;
  protectedUrl: boolean;
  network: boolean;
  cosmetic: boolean;
  reason: string;
  /** Persisted AI/heuristic cosmetic selectors for this domain. */
  cosmeticSelectors: number;
}

export async function getBlockerState(url: string): Promise<BlockerState> {
  const [settings, effective, record] = await Promise.all([
    getAdblockSettings(),
    effectiveBlockingFor(url),
    getCosmeticRecord(domainOf(url) || normalizeDomain(url)),
  ]);
  const host = domainOf(url) || normalizeDomain(url);
  return {
    mode: settings.mode,
    cosmeticEnabled: settings.cosmeticEnabled,
    allowlisted: settings.allowlist.some((d) => host === d || host.endsWith(`.${d}`)),
    protectedUrl: isProtectedUrl(url),
    network: effective.network,
    cosmetic: effective.cosmetic,
    reason: effective.reason,
    cosmeticSelectors: record?.selectors.length ?? 0,
  };
}

/* --------------------- AI-detected dynamic cosmetics ---------------- */

/** Bare structural tags (or `*`) are never accepted as AI selectors. */
const BROAD_SINGLETON_RE =
  /^(?:\*|html|body|main|div|span|p|a|img|button|input|form|video|audio|header|footer|nav|section|article|aside|iframe|ul|ol|li|table|dialog)$/i;
/**
 * Payloads that can never appear in a plain CSS selector. Note `>`, quotes,
 * and backslashes are all VALID (combinators, attribute selectors, CSS
 * escapes) and must stay allowed — `detector.ts` emits them.
 */
const UNSAFE_SELECTOR_RE = /<|javascript:|expression\s*\(|[\u0000-\u001F\u007F]/i;

/**
 * Validate AI-returned cosmetic selectors. Pure function: drops
 * non-strings, empties, over-long values, universal/bare-tag selectors
 * (page-breaking), and anything with selector-impossible payloads.
 * Dedupes and caps at MAX_COSMETIC_SELECTORS.
 */
export function validateAiSelectors(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    const sel = raw.trim().replace(/\s+/g, ' ');
    if (!sel || sel.length > 300 || seen.has(sel)) continue;
    if (BROAD_SINGLETON_RE.test(sel)) continue;
    if (UNSAFE_SELECTOR_RE.test(sel)) continue;
    seen.add(sel);
    out.push(sel);
    if (out.length >= MAX_COSMETIC_SELECTORS) break;
  }
  return out;
}

/**
 * Merge AI-detected selectors into the persisted per-domain cosmetic
 * record (validated, deduped, capped). Returns the stored record.
 */
export async function mergeAiCosmeticRules(
  domainOrUrl: string,
  selectors: unknown,
  source: CosmeticRecord['source'] = 'ai',
): Promise<CosmeticRecord> {
  const key = domainOrUrl.includes('://')
    ? domainOf(domainOrUrl)
    : normalizeDomain(domainOrUrl);
  if (!key) throw new Error(`Invalid domain: "${domainOrUrl}"`);
  const clean = validateAiSelectors(selectors);
  const prev = await store.get<CosmeticRecord | undefined>(cosmeticKeyFor(key), undefined);
  const merged = [...(prev?.selectors ?? [])];
  for (const sel of clean) {
    if (!merged.includes(sel)) merged.push(sel);
  }
  const record: CosmeticRecord = {
    domain: key,
    selectors: merged.slice(0, MAX_COSMETIC_SELECTORS),
    updatedAt: Date.now(),
    source: !prev ? source : prev.source === source ? prev.source : 'mixed',
  };
  await store.set(cosmeticKeyFor(key), record);
  return record;
}

/* ------------------------- background dispatcher -------------------- */

export type AdblockMessage =
  | { type: 'adblock:getState'; url: string }
  | { type: 'adblock:setMode'; mode: AdblockMode }
  | { type: 'adblock:setSite'; url: string; enabled: boolean }
  | { type: 'adblock:disable'; url: string; scope?: 'site' | 'global' }
  | { type: 'adblock:mergeAi'; domain: string; selectors: unknown };

/**
 * Background-worker entry point. Route `adblock:*` runtime messages here;
 * each case returns a JSON-safe response for the popup/options caller.
 */
export async function handleAdblockMessage(msg: AdblockMessage): Promise<unknown> {
  switch (msg.type) {
    case 'adblock:getState':
      return getBlockerState(msg.url);
    case 'adblock:setMode':
      return setModeAndApply(msg.mode);
    case 'adblock:setSite':
      return setSiteBlocking(msg.url, msg.enabled);
    case 'adblock:disable':
      return oneClickDisable(msg.url, msg.scope ?? 'site');
    case 'adblock:mergeAi':
      return mergeAiCosmeticRules(msg.domain, msg.selectors);
  }
}
