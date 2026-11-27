/**
 * ReStyle AI — per-domain + per-path style rules.
 *
 * Each domain owns a `DomainRules` record holding an ordered rule list.
 * A rule optionally narrows itself to URL paths via `pathPattern`
 * (exact `/about`, prefix `/blog/*`, or `*` for the whole domain).
 *
 * Resolution: `resolveRules(url)` returns matching enabled rules, most
 * specific first (exact path > prefix > domain-wide), so the content
 * script can concatenate `css` in order and later rules win on conflict.
 */

import { store } from './store';
import { domainOf, normalizeDomain, rulesKeyFor } from './keys';

export interface StyleRule {
  id: string;
  /** Human label shown in the popup/editor. */
  name: string;
  /** Path scope: '*' | '/about' | '/blog/*'. Defaults to '*'. */
  pathPattern: string;
  css: string;
  enabled: boolean;
  priority: number;
  createdAt: number;
  updatedAt: number;
}

export interface DomainRules {
  domain: string;
  rules: StyleRule[];
  updatedAt: number;
}

export const EMPTY_DOMAIN_RULES = (domain: string): DomainRules => ({
  domain: normalizeDomain(domain),
  rules: [],
  updatedAt: Date.now(),
});

export function newRuleId(): string {
  try {
    return `r_${crypto.randomUUID().slice(0, 8)}`;
  } catch {
    return `r_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  }
}

/* ------------------------------ matching ---------------------------- */

export function pathOf(url: string): string {
  try {
    return new URL(url).pathname || '/';
  } catch {
    return '/';
  }
}

/**
 * Specificity score for ordering: exact path = 3, prefix = 2,
 * domain-wide `*` = 1, no match = 0.
 */
export function matchScore(pathPattern: string, pathname: string): number {
  const p = (pathPattern || '*').trim() || '*';
  if (p === '*') return 1;
  if (p.endsWith('/*')) {
    const prefix = p.slice(0, -2) || '/';
    if (pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)) {
      return 2;
    }
    return 0;
  }
  return pathname === p ? 3 : 0;
}

/** Enabled rules matching `url`, most specific first (ties: priority, then newest). */
export function resolveRules(domain: DomainRules, url: string): StyleRule[] {
  const pathname = pathOf(url);
  return domain.rules
    .filter((r) => r.enabled && matchScore(r.pathPattern, pathname) > 0)
    .sort((a, b) => {
      const s = matchScore(b.pathPattern, pathname) - matchScore(a.pathPattern, pathname);
      if (s !== 0) return s;
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.updatedAt - a.updatedAt;
    });
}

/** Concatenated CSS of the resolved rules, in cascade order. */
export function resolveCss(domain: DomainRules, url: string): string {
  return resolveRules(domain, url)
    .slice()
    .reverse() // least specific first so most specific wins
    .map((r) => `/* ReStyle:${r.id} ${r.name} [${r.pathPattern}] */\n${r.css}`)
    .join('\n\n');
}

/* ------------------------------ storage ----------------------------- */

export async function loadDomainRules(domainOrUrl: string): Promise<DomainRules> {
  const domain = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  if (!domain) return EMPTY_DOMAIN_RULES('');
  return store.get<DomainRules>(rulesKeyFor(domain), EMPTY_DOMAIN_RULES(domain));
}

async function saveDomainRules(domain: DomainRules): Promise<DomainRules> {
  domain.updatedAt = Date.now();
  await store.set(rulesKeyFor(domain.domain), domain);
  return domain;
}

export interface UpsertRuleInput {
  id?: string;
  name: string;
  pathPattern?: string;
  css: string;
  enabled?: boolean;
  priority?: number;
}

export async function upsertRule(domainOrUrl: string, input: UpsertRuleInput): Promise<StyleRule> {
  const domain = await loadDomainRules(domainOrUrl);
  const now = Date.now();
  const existing = input.id ? domain.rules.find((r) => r.id === input.id) : undefined;
  if (existing) {
    existing.name = input.name;
    existing.pathPattern = input.pathPattern ?? existing.pathPattern;
    existing.css = input.css;
    if (input.enabled !== undefined) existing.enabled = input.enabled;
    if (input.priority !== undefined) existing.priority = input.priority;
    existing.updatedAt = now;
    await saveDomainRules(domain);
    return existing;
  }
  const rule: StyleRule = {
    id: input.id ?? newRuleId(),
    name: input.name,
    pathPattern: input.pathPattern ?? '*',
    css: input.css,
    enabled: input.enabled ?? true,
    priority: input.priority ?? 0,
    createdAt: now,
    updatedAt: now,
  };
  domain.rules.push(rule);
  await saveDomainRules(domain);
  return rule;
}

export async function deleteRule(domainOrUrl: string, ruleId: string): Promise<boolean> {
  const domain = await loadDomainRules(domainOrUrl);
  const before = domain.rules.length;
  domain.rules = domain.rules.filter((r) => r.id !== ruleId);
  if (domain.rules.length === before) return false;
  await saveDomainRules(domain);
  return true;
}

export async function setRuleEnabled(
  domainOrUrl: string,
  ruleId: string,
  enabled: boolean,
): Promise<StyleRule | undefined> {
  const domain = await loadDomainRules(domainOrUrl);
  const rule = domain.rules.find((r) => r.id === ruleId);
  if (!rule) return undefined;
  rule.enabled = enabled;
  rule.updatedAt = Date.now();
  await saveDomainRules(domain);
  return rule;
}

/** All rules for a domain, including disabled ones (for the editor UI). */
export async function listRules(domainOrUrl: string): Promise<StyleRule[]> {
  return (await loadDomainRules(domainOrUrl)).rules;
}
