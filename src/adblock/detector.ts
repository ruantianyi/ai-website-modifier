/**
 * AI Website Modifier — content-side clutter detector.
 *
 * Pure DOM heuristics that spot ad/clutter elements without network help:
 * sponsored / ad-like text blocks, cookie-consent banners, newsletter
 * modals, narrow ad sidebars, ad-network iframes, and overlay CTAs.
 *
 * Conservative by design:
 *  - NEVER reports main content, navigation, headers, footers, forms,
 *    login / paywall flows, or video/audio players and their controls.
 *  - Skips huge content blocks (likely false-positive containers);
 *    their children are still scanned individually.
 *  - Every selector is verified unique against the live document before
 *    it is reported; ambiguous selectors are dropped, never guessed.
 *
 * No storage/network imports: safe in content scripts, tests, and workers.
 * Persistence + AI confirmation live in `clutter.ts` / `bridge.ts`.
 */

export type ClutterCategory =
  | 'ad-text'
  | 'cookie-banner'
  | 'newsletter-modal'
  | 'sidebar-clutter'
  | 'ad-iframe'
  | 'overlay-cta';

export interface DetectedClutter {
  selector: string;
  category: ClutterCategory;
  /** 0..1 confidence; only >= minConfidence is reported. */
  confidence: number;
  reasons: string[];
  /** Truncated visible-text sample for review / AI digest. */
  text: string;
}

export interface DetectorOptions {
  /** Minimum confidence to report (default 0.55). */
  minConfidence?: number;
  /** Maximum detections returned (default 60). */
  maxDetections?: number;
}

export interface AiClutterDigestItem {
  selector: string;
  category: ClutterCategory;
  confidence: number;
  reasons: string[];
  text: string;
}

export interface AiClutterDigest {
  url: string;
  detectedAt: number;
  items: AiClutterDigestItem[];
}

export const DEFAULT_MIN_CONFIDENCE = 0.55;
export const DEFAULT_MAX_DETECTIONS = 60;
/** Hard cap on DOM nodes examined per pass (keeps big pages fast). */
export const MAX_SCAN_NODES = 2500;
/** Blocks with more text are never hidden wholesale (children still scan). */
const MAX_TEXT_LEN = 3000;
const MAX_TEXT_SAMPLE = 200;
const MAX_COSMETIC_OUT = 200;

/** Tags that are never hidden themselves (children still scanned). */
const PROTECTED_TAGS = new Set([
  'HTML',
  'BODY',
  'MAIN',
  'NAV',
  'HEADER',
  'FOOTER',
  'FORM',
  'VIDEO',
  'AUDIO',
  'INPUT',
  'BUTTON',
  'SELECT',
  'TEXTAREA',
  'A',
]);

/** Class/id markers of video-player subtrees (YouTube, JWPlayer, …). */
const PLAYER_CLASS_RE =
  /video-player|media-player|jwplayer|vjs-|ytp-|plyr|html5-video|player-container|video-controls|media-controls/i;

/** Class/id markers of login / paywall / checkout content. */
const LOGIN_CLASS_RE =
  /login|sign-?in|sign-?up|register|password|checkout|paywall|payment|billing|sso|oauth/i;

const CLUTTER_CLASS_RE = [
  /^(ad|ads|advert|banner|sponsor|promo|popup|modal|overlay|interstitial|newsletter|cookie|consent|gdpr|sticky-(ad|cta)|taboola|outbrain)[-_]?/i,
  /[-_](ad|ads|advert|dfp|sponsor|popup|interstitial|newsletter|cookie-banner)[-_]?/i,
  /doubleclick|googlesyndication|amazon-adsystem|criteo|taboola|outbrain|revcontent|mgid/i,
];

const KNOWN_CMP_RE = /onetrust|cookiebot|trustarc|truste|quantcast|osano|ketch|cookieyes|cookielaw/i;
const COOKIE_TEXT_RE = /cookies?\b.{0,80}(accept|consent|preferenc|privacy|policy|settings|manage)|we (use|value).{0,40}cookies?|this (site|website).{0,40}cookies?/i;
const ACCEPT_BTN_RE = /accept (all|cookies)|agree|consent|got it|allow all|ok,? cookies|reject/i;
const SUBSCRIBE_TEXT_RE = /news-?letter|subscribe|stay in (the )?loop|get .*updates|join .{0,20}(list|community)|sign up for/i;
const SPONSORED_RE = /\bsponsored\b|\badvertisement\b|\bpromoted\b|paid content|partner content|from our (advertisers|partners)|advertise (with|on) us/i;
const AD_LABEL_RE = /^\s*(ads?|advertisement|sponsored)\s*$/i;
const CTA_TEXT_RE = /subscribe|sign up|get \d+%|discount|free trial|claim .{0,20}offer|limited (time )?offer|wait[!.] before you go/i;
const CLOSE_AFFORD_RE = /×|✕|✖|⨯|close|dismiss|no thanks|no,? thanks|not now|maybe later/i;

const AD_NETWORK_SRC_RE =
  /doubleclick|googlesyndication|amazon-adsystem|criteo|taboola|outbrain|revcontent|mgid|pubmatic|rubicon|openx|adsrvr|adnxs|moatads|advertising\.com|smartadserver|adform|bidswitch|gumgum|seedtag|connatix|primis|jwpltx|exoclick|adcash|propeller|adsterra|popads|popcash|inmobi|smaato|media\.net|zemanta/i;

/** Classic IAB ad dimensions (width × height). */
const AD_SIZES: ReadonlyArray<readonly [number, number]> = [
  [300, 250],
  [336, 280],
  [728, 90],
  [970, 250],
  [970, 90],
  [320, 50],
  [320, 100],
  [300, 600],
  [160, 600],
  [300, 50],
  [468, 60],
  [250, 250],
  [200, 200],
  [980, 120],
];

const ANCHOR_ATTRS = [
  'data-testid',
  'data-test',
  'data-cy',
  'data-qa',
  'data-component',
] as const;

/* ------------------------------- helpers ---------------------------- */

function normText(el: Element): string {
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function haystack(el: Element): string {
  const cls = typeof el.className === 'string' ? el.className : '';
  return (
    `${el.id} ${cls} ${el.getAttribute('role') ?? ''} ` +
    `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('src') ?? ''} ${el.getAttribute('title') ?? ''}`
  );
}

function classHit(el: Element): boolean {
  const hay = haystack(el);
  return CLUTTER_CLASS_RE.some((re) => re.test(hay));
}

function pageHostname(doc: Document | Element): string {
  try {
    const d = doc instanceof Document ? doc : (doc.ownerDocument ?? undefined);
    return d?.location?.hostname ?? '';
  } catch {
    return '';
  }
}

function rectOf(el: Element): { w: number; h: number } {
  try {
    const r = (el as HTMLElement).getBoundingClientRect?.();
    if (!r) return { w: 0, h: 0 };
    return { w: r.width, h: r.height };
  } catch {
    return { w: 0, h: 0 };
  }
}

function isFixed(el: Element): boolean {
  try {
    return getComputedStyle(el).position === 'fixed';
  } catch {
    return false;
  }
}

function matchAdSize(w: number, h: number): boolean {
  if (w <= 0 || h <= 0) return false;
  return AD_SIZES.some(([sw, sh]) => Math.abs(w - sw) <= 2 && Math.abs(h - sh) <= 2);
}

function isThirdParty(src: string, pageHost: string): boolean {
  if (!src || !pageHost) return false;
  try {
    const u = new URL(src, 'https://placeholder.invalid');
    if (u.hostname === 'placeholder.invalid') return false; // relative URL
    const host = u.hostname.toLowerCase();
    const page = pageHost.toLowerCase();
    return host !== page && !host.endsWith(`.${page}`) && !page.endsWith(`.${host}`);
  } catch {
    return false;
  }
}

/** Fraction of visible text that sits inside anchor tags (0..1). */
function linkDensity(el: Element): number {
  try {
    const total = normText(el).length;
    if (total < 40) return 0;
    let linked = 0;
    el.querySelectorAll('a').forEach((a) => {
      linked += normText(a).length;
    });
    return Math.min(1, linked / total);
  } catch {
    return 0;
  }
}

function hasPasswordInput(el: Element): boolean {
  try {
    return el.querySelector('input[type="password"]') !== null;
  } catch {
    return false;
  }
}

function hasEmailInput(el: Element): boolean {
  try {
    return (
      el.querySelector(
        'input[type="email"], input[name*="email" i], input[placeholder*="mail" i]',
      ) !== null
    );
  } catch {
    return false;
  }
}

/**
 * True when the element itself must never be hidden: structural content
 * tags, forms, media, or anything explicitly marked as main content.
 */
export function isProtectedElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (PROTECTED_TAGS.has(tag)) return true;
  try {
    if ((el.getAttribute('role') ?? '').toLowerCase() === 'main') return true;
  } catch {
    /* ignore */
  }
  return false;
}

function hasSkipAncestor(el: Element, skip: Set<Element>, depth = 6): boolean {
  let cur: Element | null = el;
  for (let i = 0; cur && i < depth; i++) {
    if (skip.has(cur)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function escIdent(value: string): string {
  const css = (globalThis as { CSS?: { escape?: (s: string) => string } }).CSS;
  if (css && typeof css.escape === 'function') {
    try {
      return css.escape(value);
    } catch {
      /* fall through */
    }
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

function uniqueInScope(sel: string, scope: ParentNode): boolean {
  try {
    return scope.querySelectorAll(sel).length === 1;
  } catch {
    return false;
  }
}

/**
 * Build a stable selector verified unique in `scope`, or null when no
 * unique selector exists. Prefers #id, then test-anchor attributes,
 * then a short tag/class path.
 */
export function stableSelector(el: Element, scope: ParentNode): string | null {
  const id = el.getAttribute?.('id')?.trim();
  if (id) {
    const sel = `#${escIdent(id)}`;
    if (uniqueInScope(sel, scope)) return sel;
  }
  const tag = el.tagName.toLowerCase();
  for (const attr of ANCHOR_ATTRS) {
    const value = el.getAttribute?.(attr)?.trim();
    if (value) {
      const sel = `${tag}[${attr}="${escIdent(value)}"]`;
      if (uniqueInScope(sel, scope)) return sel;
    }
  }
  const parts: string[] = [];
  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 4; depth++) {
    const t = cur.tagName.toLowerCase();
    const classes = [...cur.classList]
      .filter((c) => /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(c))
      .filter((c) => !c.startsWith('rs-') && !c.startsWith('restyle'))
      .slice(0, 2);
    parts.unshift(classes.length > 0 ? `${t}.${classes.map(escIdent).join('.')}` : t);
    const sel = parts.join(' > ');
    if (uniqueInScope(sel, scope)) return sel;
    cur = cur.parentElement;
  }
  return null;
}

/* ------------------------------ detection --------------------------- */

interface Scored {
  el: Element;
  category: ClutterCategory;
  confidence: number;
  reasons: string[];
}

function classify(el: Element, ctx: { text: string; pageHost: string }): Scored | null {
  const { text, pageHost } = ctx;
  const tag = el.tagName.toUpperCase();
  const hay = haystack(el);
  const clsHit = classHit(el);
  const reasons: string[] = [];
  let category: ClutterCategory | null = null;
  let confidence = 0;

  // 1. Ad-network / ad-sized iframes (highest precision).
  if (tag === 'IFRAME') {
    const src = el.getAttribute('src') ?? '';
    if (AD_NETWORK_SRC_RE.test(src)) {
      return { el, category: 'ad-iframe', confidence: 0.9, reasons: ['ad-network iframe src'] };
    }
    const { w, h } = rectOf(el);
    if (matchAdSize(w, h) && isThirdParty(src, pageHost)) {
      return {
        el,
        category: 'ad-iframe',
        confidence: 0.75,
        reasons: [`third-party iframe at ad size ${Math.round(w)}x${Math.round(h)}`],
      };
    }
    if (clsHit && isThirdParty(src, pageHost)) {
      return { el, category: 'ad-iframe', confidence: 0.7, reasons: ['third-party iframe + ad markers'] };
    }
    return null;
  }

  if (text.length === 0) return null;

  // 2. Cookie-consent banners: cookie text + accept affordance + banner form.
  if (COOKIE_TEXT_RE.test(text) && ACCEPT_BTN_RE.test(text)) {
    const cmp = KNOWN_CMP_RE.test(hay);
    const fixed = isFixed(el);
    const { w, h } = rectOf(el);
    const barShape = w === 0 || h === 0 || (w >= 280 && h >= 60 && h <= 420);
    if (cmp || fixed || clsHit || barShape) {
      confidence = cmp ? 0.92 : fixed || clsHit ? 0.8 : 0.65;
      reasons.push('cookie/consent copy + accept affordance');
      if (cmp) reasons.push('known consent-manager markers');
      if (fixed) reasons.push('fixed position');
      if (clsHit) reasons.push('banner id/class markers');
      category = 'cookie-banner';
    }
  }

  // 3. Newsletter modals: email capture + subscribe copy + overlay form,
  //    and NEVER anything containing a password field (login, not spam).
  if (!category && SUBSCRIBE_TEXT_RE.test(text) && hasEmailInput(el) && !hasPasswordInput(el)) {
    const fixed = isFixed(el);
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    const dialogish = role === 'dialog' || role === 'alertdialog' || tag === 'DIALOG';
    const { w, h } = rectOf(el);
    const overlayShape = (w === 0 && h === 0) || (w >= 240 && h >= 160 && text.length <= 1500);
    if (fixed || dialogish || (clsHit && overlayShape)) {
      confidence = fixed || dialogish ? 0.78 : 0.62;
      reasons.push('email capture + subscribe copy');
      if (fixed) reasons.push('fixed overlay');
      if (dialogish) reasons.push('dialog role');
      if (clsHit) reasons.push('modal id/class markers');
      category = 'newsletter-modal';
    }
  }

  // 4. Sponsored / ad-like text blocks: ad copy PLUS corroboration
  //    (markers, link density, or a tiny explicit "Advertisement" label).
  if (!category && text.length <= 2000 && SPONSORED_RE.test(text)) {
    const density = AD_LABEL_RE.test(text) ? 1 : linkDensity(el);
    if (AD_LABEL_RE.test(text)) {
      confidence = 0.7;
      reasons.push('explicit ad label');
    } else if (clsHit) {
      confidence = 0.72;
      reasons.push('sponsored copy + ad id/class markers');
    } else if (density >= 0.6) {
      confidence = 0.62;
      reasons.push('sponsored copy + link farm');
    }
    if (confidence > 0) category = 'ad-text';
  }

  // 5. Narrow ad sidebars: complementary rails with ad content.
  if (!category && (tag === 'ASIDE' || (el.getAttribute('role') ?? '').toLowerCase() === 'complementary')) {
    const { w, h } = rectOf(el);
    const railShape = (w === 0 && h === 0) || (w > 0 && w <= 340 && h >= 200);
    const src = el.innerHTML?.slice(0, 4000) ?? '';
    if (railShape && (clsHit || AD_NETWORK_SRC_RE.test(src) || linkDensity(el) >= 0.7)) {
      confidence = clsHit ? 0.66 : 0.58;
      reasons.push('narrow complementary rail with ad content');
      category = 'sidebar-clutter';
    }
  }

  // 6. Overlay CTAs: fixed promo overlays with a close affordance.
  //    Login-shaped overlays (password fields) are excluded above by guard.
  if (!category && !hasPasswordInput(el) && CTA_TEXT_RE.test(text) && CLOSE_AFFORD_RE.test(text)) {
    const fixed = isFixed(el);
    const { w, h } = rectOf(el);
    const overlayShape = (w === 0 && h === 0) || (w >= 260 && h >= 160);
    if ((fixed || clsHit) && overlayShape && text.length <= 1500) {
      confidence = fixed ? 0.64 : 0.57;
      reasons.push('promo overlay with dismiss affordance');
      if (fixed) reasons.push('fixed position');
      category = 'overlay-cta';
    }
  }

  if (!category || confidence <= 0) return null;
  return { el, category, confidence, reasons };
}

/**
 * Run the heuristic clutter pass over `root` (default: document).
 * Returns detections ordered by confidence, each with a verified-unique
 * selector. Pure DOM read — safe to run on page load.
 */
export function detectClutter(
  root?: Document | Element,
  options?: DetectorOptions,
): DetectedClutter[] {
  const doc: Document | Element | undefined =
    root ?? (typeof document !== 'undefined' ? document : undefined);
  if (!doc) return [];
  const minConfidence = options?.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const maxDetections = options?.maxDetections ?? DEFAULT_MAX_DETECTIONS;
  const scope: ParentNode = doc;
  const pageHost = pageHostname(doc);

  // Skip subtrees: login forms (password holders) and media players.
  const skip = new Set<Element>();
  try {
    doc.querySelectorAll('form').forEach((form, i) => {
      if (i < 200 && form.querySelector('input[type="password"]')) skip.add(form);
    });
    doc.querySelectorAll('video, audio').forEach((media) => {
      let cur: Element | null = media;
      for (let i = 0; cur && i < 3; i++) {
        skip.add(cur);
        cur = cur.parentElement;
      }
    });
  } catch {
    /* selector APIs unavailable — proceed without skip roots */
  }

  // Two-pass sweep: structural elements first (small, high-value sets),
  // then generic containers up to the node budget.
  const candidates: Element[] = [];
  const seen = new Set<Element>();
  const collect = (list: NodeListOf<Element>, budget: number): void => {
    list.forEach((el) => {
      if (candidates.length >= budget || seen.has(el)) return;
      seen.add(el);
      candidates.push(el);
    });
  };
  try {
    collect(
      doc.querySelectorAll(
        'iframe, dialog, aside, [role="dialog"], [role="alertdialog"], [role="complementary"]',
      ),
      500,
    );
    collect(doc.querySelectorAll('div, section, article, form, figure'), MAX_SCAN_NODES);
  } catch {
    return [];
  }

  const out: DetectedClutter[] = [];
  const usedSelectors = new Set<string>();
  for (const el of candidates) {
    if (out.length >= maxDetections) break;
    if (isProtectedElement(el)) continue;
    // Grow the player skip-set in document order (parents precede children).
    const hay = haystack(el);
    if (PLAYER_CLASS_RE.test(hay)) {
      skip.add(el);
      continue;
    }
    if (LOGIN_CLASS_RE.test(hay) && hasPasswordInput(el)) {
      skip.add(el);
      continue;
    }
    if (hasSkipAncestor(el, skip)) continue;
    try {
      const html = el as HTMLElement;
      if (html.hidden === true) continue;
      if (html.style?.display === 'none') continue;
    } catch {
      /* ignore */
    }
    const text = normText(el);
    if (text.length > MAX_TEXT_LEN) continue; // children still scanned
    const scored = classify(el, { text, pageHost });
    if (!scored || scored.confidence < minConfidence) continue;
    const selector = stableSelector(el, scope);
    if (!selector || usedSelectors.has(selector)) continue;
    usedSelectors.add(selector);
    out.push({
      selector,
      category: scored.category,
      confidence: Math.round(scored.confidence * 100) / 100,
      reasons: scored.reasons,
      text: text.slice(0, MAX_TEXT_SAMPLE),
    });
  }
  out.sort((a, b) => b.confidence - a.confidence);
  return out;
}

/**
 * Turn detections into validated cosmetic selectors: deduped, re-verified
 * unique against `scope` (default: document), capped at 200.
 */
export function buildCosmeticSelectors(
  detections: ReadonlyArray<DetectedClutter>,
  scope?: ParentNode,
): string[] {
  const inScope: ParentNode | undefined =
    scope ?? (typeof document !== 'undefined' ? document : undefined);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const d of detections) {
    if (out.length >= MAX_COSMETIC_OUT) break;
    const sel = d.selector.trim();
    if (!sel || sel.length > 300 || seen.has(sel)) continue;
    if (inScope && !uniqueInScope(sel, inScope)) continue;
    seen.add(sel);
    out.push(sel);
  }
  return out;
}

/**
 * Viewport placement hints for vision candidates (content-side enrichment).
 * screenDistance is in viewports below the fold top (0 = on screen).
 */
export interface VisionScorable {
  screenDistance?: number;
  fixed?: boolean;
  height?: number;
}

/**
 * Rank vision candidates so the model sees the most ad-plausible items
 * first: on-screen (<=0) scores 3, near-fold (0..2) scores 2, far or
 * unknown scores 1; +1 when fixed/sticky, +1 when tall (>120px).
 * Ties break by ascending screen distance (unknown last). Pure copy sort.
 */
export function scoreVisionCandidates<T extends VisionScorable>(
  items: ReadonlyArray<T>,
): T[] {
  const scored = items.map((item, index) => {
    const d = item.screenDistance;
    let score = d !== undefined && !(d > 2) ? (d <= 0 ? 3 : 2) : 1;
    if (item.fixed === true) score += 1;
    if (typeof item.height === 'number' && item.height > 120) score += 1;
    return { item, index, score, dist: typeof d === 'number' ? d : 999 };
  });
  scored.sort((a, b) => b.score - a.score || a.dist - b.dist || a.index - b.index);
  return scored.map((s) => s.item);
}

/** Compact digest for the AI confirm pass (bounded item count + text). */
export function toAiDigest(
  url: string,
  detections: ReadonlyArray<DetectedClutter>,
  maxItems = 40,
): AiClutterDigest {
  return {
    url,
    detectedAt: Date.now(),
    items: detections.slice(0, maxItems).map((d) => ({
      selector: d.selector,
      category: d.category,
      confidence: d.confidence,
      reasons: [...d.reasons],
      text: d.text.slice(0, MAX_TEXT_SAMPLE),
    })),
  };
}
