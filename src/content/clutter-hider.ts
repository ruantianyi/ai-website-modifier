/**
 * AI Website Modifier — ad/clutter DOM hider (content-script side).
 *
 * Heuristic cosmetic filtering with safety rails: id/class patterns and
 * ad-network iframes are hidden through a dedicated
 * `<style data-awm="clutter">` tag, while login, checkout, paywall, and
 * player subtrees are never touched. Only id-anchored (high-confidence)
 * hits apply automatically; everything else is exposed as candidates for
 * the user or AI to confirm. Rules persist per host for instant hiding on
 * repeat visits.
 */

import { cssEscapeLocal } from './dom-utils.js';
import { awmStorage, type AwmStorage } from './storage.js';

export interface HiddenRule {
  id: string;
  selector: string;
  reason: string;
  source: 'heuristic' | 'manual' | 'stored';
  addedAt: number;
}

export interface ClutterCandidate {
  selector: string;
  reason: string;
}

export interface ClutterOptions {
  maxRules?: number;
  /** Keep watching for late-loading ads. Default true. */
  observe?: boolean;
  /** Persist rules per host. Default true. */
  persist?: boolean;
  host?: string;
}

const TAG_ATTR = 'data-awm';
const MAX_RULES_DEFAULT = 200;
const MAX_CANDIDATES = 80;

/** Never hide inside these subtrees — login / checkout / paywall / player safety. */
const NEVER_HIDE = [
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
  /(?:^|[-_])(player|video|movie)(?:[-_]|$)/i,
  /account/i,
  /profile/i,
];

const CLUTTER_PATTERNS = [
  /^(ad|ads|advert|advertisement|banner|sponsor|promo|popup|modal|overlay|interstitial|newsletter|cookie|consent|gdpr|taboola|outbrain)[-_]?/i,
  /[-_](ad|ads|advert|advertisement|dfp|sponsor|popup|interstitial|newsletter|cookie-banner|cookiebanner|consent-banner)[-_]?/i,
  /doubleclick|googlesyndication|amazon-adsystem|criteo|taboola|outbrain|revcontent|adservice/i,
];

const AD_IFRAME_SRC =
  /doubleclick|googlesyndication|amazon-adsystem|criteo|taboola|outbrain|revcontent|adservice|\/ads?[\/?_-]/i;

function storageKey(host: string): string {
  return `awm.clutter.${host}`;
}

function hostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function textOf(el: Element): string {
  const cls = typeof el.className === 'string' ? el.className : '';
  return `${el.id} ${cls} ${el.getAttribute('role') ?? ''} ${el.getAttribute('aria-label') ?? ''}`;
}

function insideNeverHide(el: Element): boolean {
  let current: Element | null = el;
  for (let depth = 0; depth < 6 && current; depth++) {
    const node: Element = current;
    if (NEVER_HIDE.some((re) => re.test(textOf(node)))) return true;
    current = current.parentElement;
  }
  return false;
}

/** Narrow selector for an element: #id when available, else a short class path. */
function selectorFor(el: Element): string | null {
  const id = el.getAttribute('id');
  if (id && id.trim() && /^[a-zA-Z][\w:.-]*$/.test(id.trim())) {
    return `#${cssEscapeLocal(id.trim())}`;
  }
  const parts: string[] = [];
  let current: Element | null = el;
  for (let depth = 0; depth < 4 && current; depth++) {
    const tag = current.tagName.toLowerCase();
    if (tag === 'body' || tag === 'html') break;
    const cls = (typeof current.className === 'string' ? current.className : '')
      .split(/\s+/)
      .filter(Boolean)
      .filter((c) => /^[a-zA-Z_-][\w-]*$/.test(c))
      .slice(0, 2)
      .map((c) => `.${cssEscapeLocal(c)}`)
      .join('');
    parts.unshift(`${tag}${cls}`);
    current = current.parentElement;
  }
  if (parts.length === 0) return null;
  const selector = parts.join(' > ');
  try {
    const matches = document.querySelectorAll(selector).length;
    if (matches >= 1 && matches <= 3) return selector;
  } catch {
    return null;
  }
  return null;
}

/** Reject selectors that could break the hiding stylesheet or match wildly. */
export function isSafeSelector(selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (/[{};<>]/.test(trimmed)) return false;
  try {
    document.createDocumentFragment().querySelector(trimmed);
    return true;
  } catch {
    return false;
  }
}

export class ClutterHider {
  private readonly rules = new Map<string, HiddenRule>();
  private observer: MutationObserver | null = null;
  private counter = 0;
  private readonly maxRules: number;

  constructor(
    private readonly store: AwmStorage = awmStorage,
    options: Pick<ClutterOptions, 'maxRules'> = {},
  ) {
    this.maxRules = options.maxRules ?? MAX_RULES_DEFAULT;
  }

  get size(): number {
    return this.rules.size;
  }

  list(): HiddenRule[] {
    return [...this.rules.values()];
  }

  /** Heuristic pass over the live DOM. Pure read — safe to run on load. */
  findCandidates(root: ParentNode = document): ClutterCandidate[] {
    const out: ClutterCandidate[] = [];
    const seen = new Set<string>();
    let pool: NodeListOf<Element>;
    try {
      pool = root.querySelectorAll('[id],[class],iframe,[role="dialog"]');
    } catch {
      return out;
    }
    pool.forEach((el) => {
      if (out.length >= MAX_CANDIDATES) return;
      const tag = el.tagName.toLowerCase();
      if (tag === 'iframe') {
        const src = el.getAttribute('src') ?? '';
        if (AD_IFRAME_SRC.test(src) && !insideNeverHide(el)) {
          this.pushCandidate(out, seen, el, 'ad-network iframe');
        }
        return;
      }
      if (CLUTTER_PATTERNS.some((re) => re.test(textOf(el))) && !insideNeverHide(el)) {
        this.pushCandidate(out, seen, el, 'id/class pattern');
      }
    });
    return out;
  }

  private pushCandidate(out: ClutterCandidate[], seen: Set<string>, el: Element, reason: string): void {
    const selector = selectorFor(el);
    if (!selector || seen.has(selector)) return;
    seen.add(selector);
    out.push({ selector, reason });
  }

  /**
   * Full cosmetic pass: restore stored rules instantly, auto-apply
   * high-confidence (id-anchored) heuristic hits, persist, and optionally
   * keep watching for late-loading ads.
   */
  async autoHide(url = window.location.href, options: ClutterOptions = {}): Promise<HiddenRule[]> {
    const { observe = true, persist = true, host } = options;
    const pageHost = host ?? hostOf(url);
    if (persist && pageHost) {
      const stored = await this.store.get<HiddenRule[]>(storageKey(pageHost));
      if (Array.isArray(stored)) {
        for (const rule of stored.slice(0, this.maxRules)) {
          if (rule && typeof rule.selector === 'string' && isSafeSelector(rule.selector)) {
            this.rules.set(rule.selector, { ...rule, source: 'stored' });
          }
        }
      }
    }
    for (const candidate of this.findCandidates(document)) {
      if (this.rules.size >= this.maxRules) break;
      if (candidate.selector.startsWith('#') && !this.rules.has(candidate.selector)) {
        this.rules.set(candidate.selector, {
          id: this.nextId(),
          selector: candidate.selector,
          reason: candidate.reason,
          source: 'heuristic',
          addedAt: Date.now(),
        });
      }
    }
    this.render();
    if (persist && pageHost) await this.save(pageHost);
    if (observe) this.startObserving();
    return this.list();
  }

  /** Hide one selector (user/AI confirmed). Refuses unsafe and never-hide matches. */
  hideSelector(selector: string, reason = 'manual', host?: string): boolean {
    if (!isSafeSelector(selector) || this.rules.size >= this.maxRules) return false;
    let first: Element | null = null;
    try {
      first = document.querySelector(selector);
    } catch {
      return false;
    }
    if (first && insideNeverHide(first)) return false;
    this.rules.set(selector, { id: this.nextId(), selector, reason, source: 'manual', addedAt: Date.now() });
    this.render();
    if (host) void this.save(host);
    return true;
  }

  unhide(selector: string, host?: string): boolean {
    const removed = this.rules.delete(selector);
    if (removed) {
      this.render();
      if (host) void this.save(host);
    }
    return removed;
  }

  clear(host?: string): void {
    this.rules.clear();
    this.render();
    if (host) void this.store.remove(storageKey(host));
  }

  dispose(): void {
    this.observer?.disconnect();
    this.observer = null;
    document.querySelector(`style[${TAG_ATTR}="clutter"]`)?.remove();
  }

  private nextId(): string {
    this.counter += 1;
    return `cr-${Date.now().toString(36)}-${this.counter}`;
  }

  private render(): void {
    let tag = document.querySelector<HTMLStyleElement>(`style[${TAG_ATTR}="clutter"]`);
    if (this.rules.size === 0) {
      tag?.remove();
      return;
    }
    if (!tag) {
      tag = document.createElement('style');
      tag.setAttribute(TAG_ATTR, 'clutter');
      document.documentElement.appendChild(tag);
    }
    tag.textContent = [...this.rules.keys()].map((s) => `${s} { display: none !important; }`).join('\n');
  }

  private async save(pageHost: string): Promise<void> {
    await this.store.set(storageKey(pageHost), this.list().slice(0, this.maxRules));
  }

  private startObserving(): void {
    if (this.observer) return;
    let timer: number | undefined;
    this.observer = new MutationObserver(() => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        let added = false;
        for (const candidate of this.findCandidates(document)) {
          if (this.rules.size >= this.maxRules) break;
          if (candidate.selector.startsWith('#') && !this.rules.has(candidate.selector)) {
            this.rules.set(candidate.selector, {
              id: this.nextId(),
              selector: candidate.selector,
              reason: candidate.reason,
              source: 'heuristic',
              addedAt: Date.now(),
            });
            added = true;
          }
        }
        if (added) this.render();
      }, 800);
    });
    this.observer.observe(document.documentElement, { childList: true, subtree: true });
  }
}
