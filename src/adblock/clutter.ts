/**
 * ReStyle AI — AI-assisted cosmetic clutter detection (content-script side).
 *
 * Two layers:
 *   1. Instant heuristics (`findClutterCandidates`) — id/class patterns,
 *      ARIA roles, and ad-sized iframes. Zero AI cost, runs immediately.
 *   2. AI pass (`requestAiClutterPass`, injected by the AI owner) — sends a
 *      compact DOM digest and gets back confirmed selectors to hide.
 *
 * Confirmed selectors persist per domain (`cosmeticKeyFor`) so repeat
 * visits hide instantly. Guards: never hides on protected URLs, never
 * hides login/paywall/player subtrees, caps the selector count.
 */

import { store } from '../storage/store';
import { cosmeticKeyFor, domainOf } from '../storage/keys';
import { effectiveBlockingFor, isProtectedUrl } from './modes';

export interface ClutterCandidate {
  selector: string;
  reason: string;
  /** Outer HTML snippet (truncated) for the AI digest. */
  snippet: string;
}

export interface CosmeticRecord {
  domain: string;
  selectors: string[];
  updatedAt: number;
  source: 'heuristic' | 'ai' | 'mixed';
}

export const MAX_COSMETIC_SELECTORS = 200;
export const MAX_CANDIDATES_PER_PASS = 60;

/** Never hide inside these subtrees — login / paywall / player safety. */
const NEVER_HIDE_RES = [
  /login/i,
  /sign-?in/i,
  /sign-?up/i,
  /register/i,
  /auth/i,
  /password/i,
  /checkout/i,
  /cart/i,
  /payment/i,
  /paywall/i,
  /subscribe/i,
  /player/i,
  /video/i,
];

const CLUTTER_RES = [
  /^(ad|ads|advert|banner|sponsor|promo|popup|modal|overlay|interstitial|newsletter|cookie|consent|gdpr|paywall-meter|sticky-(ad|cta)|taboola|outbrain)[-_]?/i,
  /[-_](ad|ads|advert|dfp|sponsor|popup|interstitial|newsletter|cookie-banner)[-_]?/i,
  /doubleclick|googlesyndication|amazon-adsystem|criteo|taboola|outbrain|revcontent/i,
];

function snippetOf(el: Element): string {
  try {
    const html = el.outerHTML ?? '';
    return html.length > 300 ? `${html.slice(0, 300)}…` : html;
  } catch {
    return '';
  }
}

function cssPath(el: Element): string {
  if (el.id) return `#${CSS.escape(el.id)}`;
  const parts: string[] = [];
  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 4; depth++) {
    const tag = cur.tagName.toLowerCase();
    const cls = (typeof cur.className === 'string' ? cur.className : '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((c) => `.${CSS.escape(c)}`)
      .join('');
    parts.unshift(`${tag}${cls}`);
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}

function insideNeverHide(el: Element): boolean {
  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 6; depth++) {
    const hay = `${cur.id} ${typeof cur.className === 'string' ? cur.className : ''} ${cur.getAttribute('role') ?? ''} ${cur.getAttribute('aria-label') ?? ''}`;
    if (NEVER_HIDE_RES.some((re) => re.test(hay))) return true;
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Heuristic pass over the live DOM. Pure DOM read — safe to run on load.
 * Returns candidates ordered by confidence (id/class hit first).
 */
export function findClutterCandidates(
  root: Document | Element = globalThis.document,
): ClutterCandidate[] {
  const out: ClutterCandidate[] = [];
  const seen = new Set<string>();
  const push = (el: Element, reason: string): void => {
    if (out.length >= MAX_CANDIDATES_PER_PASS) return;
    if (insideNeverHide(el)) return;
    const selector = el.id ? `#${CSS.escape(el.id)}` : cssPath(el);
    if (seen.has(selector)) return;
    seen.add(selector);
    out.push({ selector, reason, snippet: snippetOf(el) });
  };

  const doc = (root as Document).querySelectorAll ? (root as Document) : document;
  // 1. id/class pattern hits
  const all = doc.querySelectorAll('[id],[class]');
  all.forEach((el) => {
    const hay = `${el.id} ${typeof el.className === 'string' ? el.className : ''}`;
    if (CLUTTER_RES.some((re) => re.test(hay))) push(el, 'id/class pattern');
  });
  // 2. complementary/banner landmarks are often sidebars, not ads — only flag
  //    `complementary` aside blocks that ALSO look ad-sized.
  doc.querySelectorAll('aside[role="complementary"]').forEach((el) => {
    const r = (el as HTMLElement).getBoundingClientRect?.();
    if (r && r.width > 0 && r.width <= 340 && r.height >= 200) {
      push(el, 'narrow rail landmark');
    }
  });
  // 3. third-party iframes with classic ad dimensions
  doc.querySelectorAll('iframe').forEach((el) => {
    const src = el.getAttribute('src') ?? '';
    if (!CLUTTER_RES.some((re) => re.test(src))) return;
    push(el, 'ad-network iframe');
  });
  return out;
}

/* --------------------------- AI confirm pass ------------------------ */

export type AiClutterHandler = (digest: {
  url: string;
  candidates: ClutterCandidate[];
}) => Promise<string[]>;

let aiHandler: AiClutterHandler | undefined;
export function setAiClutterHandler(fn: AiClutterHandler): void {
  aiHandler = fn;
}

/**
 * Full cosmetic pass for a page. Honors mode/allowlist/protected-URL, hides
 * persisted selectors instantly, runs heuristics, optionally confirms with
 * AI, then persists + applies the result. Returns applied selectors.
 */
export async function runCosmeticPass(url: string): Promise<{ applied: string[]; skipped: string }> {
  const decision = await effectiveBlockingFor(url);
  if (!decision.cosmetic) return { applied: [], skipped: decision.reason };
  if (isProtectedUrl(url)) return { applied: [], skipped: 'protected-url' };
  if (typeof document === 'undefined') return { applied: [], skipped: 'no-dom' };

  const domain = domainOf(url);
  const persisted = await store.get<CosmeticRecord | undefined>(
    cosmeticKeyFor(domain),
    undefined,
  );
  const confirmed = new Set(persisted?.selectors ?? []);

  const candidates = findClutterCandidates(document);
  if (aiHandler && candidates.length > 0) {
    try {
      const aiSelectors = await aiHandler({ url, candidates });
      for (const s of aiSelectors) {
        if (confirmed.size >= MAX_COSMETIC_SELECTORS) break;
        if (typeof s === 'string' && s.trim()) confirmed.add(s.trim());
      }
    } catch {
      for (const c of candidates.slice(0, 20)) confirmed.add(c.selector);
    }
  } else {
    // No AI wired: apply high-confidence heuristic hits only (id-anchored).
    for (const c of candidates) {
      if (confirmed.size >= MAX_COSMETIC_SELECTORS) break;
      if (c.selector.startsWith('#')) confirmed.add(c.selector);
    }
  }

  const selectors = [...confirmed].slice(0, MAX_COSMETIC_SELECTORS);
  applyCosmeticCss(selectors);
  await store.set<CosmeticRecord>(cosmeticKeyFor(domain), {
    domain,
    selectors,
    updatedAt: Date.now(),
    source: aiHandler ? 'mixed' : persisted?.source ?? 'heuristic',
  });
  return { applied: selectors, skipped: '' };
}

const STYLE_TAG_ID = 'restyle-cosmetic';

/** Inject (or refresh) the `display:none` style block for hidden selectors. */
export function applyCosmeticCss(selectors: string[]): void {
  if (typeof document === 'undefined') return;
  let tag = document.getElementById(STYLE_TAG_ID) as HTMLStyleElement | null;
  if (!tag) {
    tag = document.createElement('style');
    tag.id = STYLE_TAG_ID;
    tag.setAttribute('data-restyle', 'cosmetic');
    document.documentElement.appendChild(tag);
  }
  tag.textContent = selectors.map((s) => `${s} { display: none !important; }`).join('\n');
}

/** Remove cosmetic hiding from the page (used by 1-click disable). */
export function clearCosmeticCss(): void {
  if (typeof document === 'undefined') return;
  document.getElementById(STYLE_TAG_ID)?.remove();
}

export async function getCosmeticRecord(domainOrUrl: string): Promise<CosmeticRecord | undefined> {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : domainOrUrl;
  return store.get<CosmeticRecord | undefined>(cosmeticKeyFor(d), undefined);
}
