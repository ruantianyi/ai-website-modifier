/**
 * ReStyle AI — storage key registry.
 *
 * Single source of truth for every `restyle:*` key so builders never
 * collide. Import helpers from here instead of hard-coding key strings.
 */

export const K = {
  /** Global settings blob (theme prefs, default mode, …). */
  settings: 'restyle:settings',
  /** Per-domain style rules: `restyle:rules:<domain>` -> DomainRules. */
  rulesPrefix: 'restyle:rules:',
  /** Version history: `restyle:versions:<domain>` -> VersionEntry[]. */
  versionsPrefix: 'restyle:versions:',
  /** Auto-heal settings (global). */
  healSettings: 'restyle:heal:settings',
  /** Last-heal bookkeeping per domain: `restyle:heal:last:<domain>`. */
  healLastPrefix: 'restyle:heal:last:',
  /** Pending ask-mode heal proposals (HealProposal[]). */
  healProposals: 'restyle:heal:proposals',
  /** Adblock settings (global). */
  adblockSettings: 'restyle:adblock:settings',
  /** AI-detected cosmetic selectors per domain. */
  adblockCosmeticPrefix: 'restyle:adblock:cosmetic:',
  /** Projects: `restyle:project:<domain>` -> Project. */
  projectPrefix: 'restyle:project:',
  /** Index of known project domains (string[]). */
  projectIndex: 'restyle:projects:index',
  /** BYOK keys live under `restyle_key_*` (see src/ai/providers.ts). */
} as const;

export const rulesKeyFor = (domain: string): string => `${K.rulesPrefix}${normalizeDomain(domain)}`;
export const versionsKeyFor = (domain: string): string =>
  `${K.versionsPrefix}${normalizeDomain(domain)}`;
export const healLastKeyFor = (domain: string): string =>
  `${K.healLastPrefix}${normalizeDomain(domain)}`;
export const cosmeticKeyFor = (domain: string): string =>
  `${K.adblockCosmeticPrefix}${normalizeDomain(domain)}`;
export const projectKeyFor = (domain: string): string =>
  `${K.projectPrefix}${normalizeDomain(domain)}`;

/** Lowercase hostname without port/trailing dot; `example.com`. */
export function normalizeDomain(input: string): string {
  let h = input.trim().toLowerCase();
  try {
    if (h.includes('://')) h = new URL(h).hostname;
  } catch {
    /* not a URL — treat as bare hostname */
  }
  h = h.split('/')[0].split(':')[0];
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/** Extract the registrable-ish host for a URL string; '' when unparseable. */
export function domainOf(url: string): string {
  try {
    return normalizeDomain(new URL(url).hostname);
  } catch {
    return '';
  }
}
