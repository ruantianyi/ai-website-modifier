/**
 * ReStyle AI — declarativeNetRequest wiring.
 *
 * The static blocklist lives in `rules.json` (referenced from the
 * manifest's `declarative_net_request.rule_resources`). This module manages
 * the DYNAMIC layer: enabling/disabling per mode, per-domain exemptions
 * for allowlisted hosts, and the emergency 1-click disable that clears
 * everything. No @types/chrome: DNR access is structural with a
 * behavior-preserving in-memory stub for tests.
 */

import { getAdblockSettings, type AdblockMode } from './modes';
import { domainOf, normalizeDomain } from '../storage/keys';

export const STATIC_RULESET_ID = 'restyle_blocklist';
export const DYNAMIC_ALLOW_RULE_ID_START = 100000;

/* ------------------------- structural DNR types --------------------- */

export interface DnrRule {
  id: number;
  priority?: number;
  action: { type: 'block' | 'allow' | 'allowAllRequests'; redirect?: { url?: string } };
  condition: {
    urlFilter?: string;
    initiatorDomains?: string[];
    excludedInitiatorDomains?: string[];
    resourceTypes?: string[];
  };
}

interface DnrApi {
  updateDynamicRules(o: {
    addRules?: DnrRule[];
    removeRuleIds?: number[];
  }): Promise<void>;
  getDynamicRules(): Promise<DnrRule[]>;
  updateEnabledRulesets(o: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }): Promise<void>;
  getEnabledRulesets(): Promise<string[]>;
}

function chromeDnr(): DnrApi | undefined {
  const g = globalThis as unknown as {
    chrome?: { declarativeNetRequest?: DnrApi };
  };
  return g.chrome?.declarativeNetRequest;
}

/** In-memory stub so mode logic is testable outside the extension. */
const stub = {
  enabledRulesets: new Set<string>([STATIC_RULESET_ID]),
  dynamicRules: new Map<number, DnrRule>(),
};

async function dnr(): Promise<DnrApi> {
  const real = chromeDnr();
  if (real) return real;
  return {
    updateDynamicRules: async ({ addRules, removeRuleIds }) => {
      for (const id of removeRuleIds ?? []) stub.dynamicRules.delete(id);
      for (const r of addRules ?? []) stub.dynamicRules.set(r.id, r);
    },
    getDynamicRules: async () => [...stub.dynamicRules.values()],
    updateEnabledRulesets: async ({ enableRulesetIds, disableRulesetIds }) => {
      for (const id of enableRulesetIds ?? []) stub.enabledRulesets.add(id);
      for (const id of disableRulesetIds ?? []) stub.enabledRulesets.delete(id);
    },
    getEnabledRulesets: async () => [...stub.enabledRulesets],
  };
}

/* ------------------------------ control ----------------------------- */

/**
 * Apply `mode` to the DNR layer. OFF disables the static blocklist AND
 * clears dynamic rules; Light/Aggressive enable the static blocklist
 * (cosmetic hiding is handled by the content script, not DNR).
 */
export async function applyMode(mode?: AdblockMode): Promise<void> {
  const m = mode ?? (await getAdblockSettings()).mode;
  const api = await dnr();
  if (m === 'off') {
    const existing = await api.getDynamicRules();
    await api.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id) });
    await api.updateEnabledRulesets({ disableRulesetIds: [STATIC_RULESET_ID] });
    return;
  }
  await api.updateEnabledRulesets({ enableRulesetIds: [STATIC_RULESET_ID] });
}

/** 1-click disable: clears ALL dynamic rules and disables the blocklist. */
export async function emergencyDisable(): Promise<{ removedDynamic: number }> {
  const api = await dnr();
  const existing = await api.getDynamicRules();
  await api.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id) });
  await api.updateEnabledRulesets({ disableRulesetIds: [STATIC_RULESET_ID] });
  return { removedDynamic: existing.length };
}

/**
 * Exempt an allowlisted domain from network blocking via a high-priority
 * dynamic `allowAllRequests` rule. Returns the rule id, or -1 if invalid.
 */
export async function exemptDomain(domainOrUrl: string): Promise<number> {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  if (!d) return -1;
  const api = await dnr();
  const id = DYNAMIC_ALLOW_RULE_ID_START + hashDomain(d);
  await api.updateDynamicRules({
    removeRuleIds: [id],
    addRules: [
      {
        id,
        priority: 1000,
        action: { type: 'allowAllRequests' },
        condition: { initiatorDomains: [d] },
      },
    ],
  });
  return id;
}

export async function unexemptDomain(domainOrUrl: string): Promise<void> {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  if (!d) return;
  const api = await dnr();
  await api.updateDynamicRules({ removeRuleIds: [DYNAMIC_ALLOW_RULE_ID_START + hashDomain(d)] });
}

export async function listDynamicRules(): Promise<DnrRule[]> {
  return (await dnr()).getDynamicRules();
}

export async function listEnabledRulesets(): Promise<string[]> {
  return (await dnr()).getEnabledRulesets();
}

function hashDomain(d: string): number {
  let h = 0;
  for (let i = 0; i < d.length; i++) h = (h * 31 + d.charCodeAt(i)) >>> 0;
  return h % 50000;
}
