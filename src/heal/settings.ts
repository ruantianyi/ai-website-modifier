/**
 * AI Website Modifier — auto-heal settings.
 *
 * ON/OFF master switch, check cadence (every visit / daily / weekly),
 * action mode (silently reapply vs ask the user first), and whether to
 * show a notice when a heal happens.
 *
 * SINGLE SOURCE OF TRUTH: the v1 settings blob (`src/shared/settings.ts`,
 * edited by the options page). These accessors map the v1 `autoHeal`
 * section onto the runtime `HealSettings` shape, with the legacy local key
 * as a fallback when v1 is unreachable. Writes go to BOTH so direct
 * legacy readers (if any) stay in sync.
 */

import { store } from '../storage/store';
import { K, domainOf, healLastKeyFor, normalizeDomain } from '../storage/keys';

export type HealCadence = 'every-visit' | 'daily' | 'weekly';
export type HealAction = 'reapply' | 'ask';

export interface HealSettings {
  enabled: boolean;
  cadence: HealCadence;
  action: HealAction;
  /** Show a notice/badge when a heal runs or is proposed. */
  notify: boolean;
}

export const DEFAULT_HEAL_SETTINGS: HealSettings = {
  enabled: true,
  cadence: 'daily',
  action: 'ask',
  notify: true,
};

function isCadence(v: unknown): v is HealCadence {
  return v === 'every-visit' || v === 'daily' || v === 'weekly';
}

function isAction(v: unknown): v is HealAction {
  return v === 'reapply' || v === 'ask';
}

/** Map the canonical v1 blob onto runtime HealSettings (global level). */
export async function getHealSettings(): Promise<HealSettings> {
  try {
    const { loadSettings } = await import('../shared/settings.js');
    const v1 = await loadSettings();
    const a = v1.autoHeal;
    return {
      enabled: a.enabled === true,
      cadence: isCadence(a.cadence) ? a.cadence : DEFAULT_HEAL_SETTINGS.cadence,
      action: isAction(a.action) ? a.action : DEFAULT_HEAL_SETTINGS.action,
      notify: a.notifyOnHeal !== false,
    };
  } catch {
    /* fall through to legacy key */
  }
  try {
    const raw = await store.get<Partial<HealSettings>>(K.healSettings, {});
    return {
      enabled: raw.enabled ?? DEFAULT_HEAL_SETTINGS.enabled,
      cadence: isCadence(raw.cadence) ? raw.cadence : DEFAULT_HEAL_SETTINGS.cadence,
      action: isAction(raw.action) ? raw.action : DEFAULT_HEAL_SETTINGS.action,
      notify: raw.notify ?? DEFAULT_HEAL_SETTINGS.notify,
    };
  } catch {
    return { ...DEFAULT_HEAL_SETTINGS };
  }
}

/** Effective settings for one page: global ANDed with the per-site override. */
export async function getEffectiveHealSettings(domainOrUrl: string): Promise<HealSettings> {
  const base = await getHealSettings();
  try {
    const { loadSettings } = await import('../shared/settings.js');
    const v1 = await loadSettings();
    const host = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
    const entry = v1.perSite.sites.find((e) => e.host.toLowerCase() === host.toLowerCase());
    if (!entry) {
      if (!v1.perSite.defaultEnabled) return { ...base, enabled: false };
      return base;
    }
    return { ...base, enabled: base.enabled && entry.autoHeal };
  } catch {
    return base;
  }
}

export async function setHealSettings(patch: Partial<HealSettings>): Promise<HealSettings> {
  const next = { ...(await getHealSettings()), ...patch };
  // Canonical write: v1 blob.
  try {
    const { loadSettings, saveSettings } = await import('../shared/settings.js');
    const v1 = await loadSettings();
    v1.autoHeal.enabled = next.enabled;
    v1.autoHeal.cadence = next.cadence;
    v1.autoHeal.action = next.action;
    v1.autoHeal.notifyOnHeal = next.notify;
    await saveSettings(v1);
  } catch {
    /* v1 unreachable — legacy key below still applies */
  }
  // Legacy mirror.
  try {
    await store.set(K.healSettings, next);
  } catch {
    /* ignore */
  }
  return next;
}

/* ------------------------- cadence bookkeeping ---------------------- */

const CADENCE_MS: Record<HealCadence, number> = {
  'every-visit': 0,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

export async function getLastHealAt(domainOrUrl: string): Promise<number> {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  return store.get<number>(healLastKeyFor(d || ''), 0);
}

export async function setLastHealAt(domainOrUrl: string, at = Date.now()): Promise<void> {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  await store.set(healLastKeyFor(d || ''), at);
}

/** True when healing is enabled and the cadence window has elapsed. */
export async function shouldCheckNow(
  domainOrUrl: string,
  settings?: HealSettings,
): Promise<boolean> {
  const s = settings ?? (await getHealSettings());
  if (!s.enabled) return false;
  if (s.cadence === 'every-visit') return true;
  const last = await getLastHealAt(domainOrUrl);
  return Date.now() - last >= CADENCE_MS[s.cadence];
}
