/**
 * AI Website Modifier — live breakage detection ("safety checker").
 *
 * Runs in the content script AFTER styles are applied and answers one
 * question: "did our CSS break something critical on this page?" Rules
 * cover login/auth, checkout/commerce, video/media players, buttons and
 * other controls, plus suspicious fullscreen overlays.
 *
 * Companion to the static pre-apply gate in `src/ai/siteSafety.ts`:
 * siteSafety judges generated CSS text before injection, while this module
 * judges the live DOM (computed styles) after injection. Findings from here
 * feed `src/safety/autofix.ts`, which scopes the minimal repair.
 *
 * DOM access is injected through `CheckerDom` so unit tests can supply a
 * fake root + style snapshots; production code passes `browserDom()`.
 */

import { ANCHOR_ATTRIBUTES, cssEscape } from '../shared/selectors.js';
import { domainOf } from '../storage/keys.js';

export type BreakageCategory = 'auth' | 'commerce' | 'media' | 'button' | 'overlay';
export type BreakageSeverity = 'broken' | 'degraded';

export interface BreakageFinding {
  ruleId: string;
  category: BreakageCategory;
  severity: BreakageSeverity;
  /** Generalized selector for the first affected element (see generalizeSelector). */
  selector: string;
  impact: string;
  /** Computed-style evidence, e.g. "display: none". */
  evidence: string;
  /** Total affected elements (the finding carries the first as a sample). */
  totalAffected: number;
}

export interface SafetyCheckResult {
  url: string;
  domain: string;
  checkedAt: number;
  /** One finding per triggered rule, in SAFETY_RULES order. */
  findings: BreakageFinding[];
  /** True when at least one `broken` finding exists. */
  broken: boolean;
  summary: string;
}

export interface SafetyRuleDescriptor {
  id: string;
  category: BreakageCategory;
  severity: BreakageSeverity;
  title: string;
  description: string;
}

export const SAFETY_RULES: SafetyRuleDescriptor[] = [
  {
    id: 'auth-hidden',
    category: 'auth',
    severity: 'broken',
    title: 'Login/auth element hidden',
    description:
      'A login, signup, password, or 2FA element is invisible (display/visibility/opacity, zero size, or a hidden ancestor).',
  },
  {
    id: 'auth-unclickable',
    category: 'auth',
    severity: 'broken',
    title: 'Login/auth element unclickable',
    description: 'A login, signup, password, or 2FA element ignores pointer input (pointer-events: none).',
  },
  {
    id: 'checkout-hidden',
    category: 'commerce',
    severity: 'broken',
    title: 'Cart/checkout element hidden',
    description:
      'A cart, checkout, order, or payment element is invisible (display/visibility/opacity, zero size, or a hidden ancestor).',
  },
  {
    id: 'checkout-unclickable',
    category: 'commerce',
    severity: 'broken',
    title: 'Cart/checkout element unclickable',
    description: 'A cart, checkout, order, or payment element ignores pointer input (pointer-events: none).',
  },
  {
    id: 'media-hidden',
    category: 'media',
    severity: 'broken',
    title: 'Video/audio player hidden or collapsed',
    description: 'A video, audio, or embedded player element is invisible or collapsed to zero size.',
  },
  {
    id: 'media-controls-blocked',
    category: 'media',
    severity: 'degraded',
    title: 'Media element ignores pointer input',
    description: 'A visible video/audio/player element has pointer-events: none, so its controls cannot be clicked.',
  },
  {
    id: 'button-unclickable',
    category: 'button',
    severity: 'degraded',
    title: 'Button or control unclickable',
    description: 'A visible button, link, input, select, or textarea ignores pointer input (pointer-events: none).',
  },
  {
    id: 'button-zero-size',
    category: 'button',
    severity: 'degraded',
    title: 'Button or control collapsed to zero size',
    description: 'A visible button, link, input, select, or textarea has zero width or height.',
  },
  {
    id: 'fullscreen-overlay',
    category: 'overlay',
    severity: 'degraded',
    title: 'Suspicious fullscreen overlay',
    description:
      'A fixed fullscreen high-z-index layer with no interactive children sits over the page and may swallow clicks.',
  },
];

/* ------------------------------------------------------------------ */
/* DOM access (injectable for tests)                                     */
/* ------------------------------------------------------------------ */

/** The computed-style fields the rules read. */
export interface ComputedStyleSnapshot {
  display: string;
  visibility: string;
  opacity: string;
  pointerEvents: string;
  position: string;
  zIndex: string;
  width: string;
  height: string;
  top: string;
  left: string;
  inset: string;
}

export interface CheckerDom {
  root: ParentNode;
  styleOf(el: Element): ComputedStyleSnapshot;
}

/** Production DOM access: document + getComputedStyle. */
export function browserDom(root?: ParentNode): CheckerDom {
  const doc = (globalThis as { document?: ParentNode }).document;
  const base = root ?? doc;
  if (!base) throw new Error('browserDom: no document available');
  return {
    root: base,
    styleOf: (el: Element): ComputedStyleSnapshot => {
      const cs = getComputedStyle(el);
      return {
        display: cs.display,
        visibility: cs.visibility,
        opacity: cs.opacity,
        pointerEvents: cs.pointerEvents,
        position: cs.position,
        zIndex: cs.zIndex,
        width: cs.width,
        height: cs.height,
        top: cs.top,
        left: cs.left,
        inset: cs.inset,
      };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Critical-element matchers                                             */
/* ------------------------------------------------------------------ */

const AUTH_RES = [
  /log-?in/i,
  /sign-?in/i,
  /sign-?up/i,
  /signup/i,
  /register/i,
  /password/i,
  /\bauth\b/i,
  /credential/i,
  /\botp\b/i,
  /2fa/i,
  /two-?factor/i,
];

const COMMERCE_RES = [
  /check-?out/i,
  /add-to-cart/i,
  /\bcart\b/i,
  /payment/i,
  /pay-?now/i,
  /buy-?now/i,
  /order-(summary|total|confirm|now)/i,
  /\border\b/i,
  /billing/i,
  /credit-?card/i,
  /card-?number/i,
  /\bcvv\b/i,
  /\bcc-number\b/i,
];

const MEDIA_CLASS_RES = [
  /video-?player/i,
  /audio-?player/i,
  /\bplayer\b/i,
  /youtube/i,
  /vimeo/i,
  /jwplayer/i,
  /videojs/i,
  /media-?controls/i,
  /media-?player/i,
];

const PLAYER_IFRAME_RES = /youtube|youtu\.be|vimeo|jwplayer|videojs|dailymotion|twitch/i;

/** Searchable text for an element: tag + stable attributes (URLs truncated). */
function haystack(el: Element): string {
  const parts = [el.tagName.toLowerCase()];
  for (const attr of ['id', 'class', 'name', 'type', 'role', 'placeholder', 'aria-label', 'action', 'alt', 'title']) {
    const v = el.getAttribute(attr);
    if (v) parts.push(v);
  }
  for (const attr of ['href', 'src']) {
    const v = el.getAttribute(attr);
    if (v) parts.push(v.slice(0, 200));
  }
  return parts.join(' ');
}

/** True for the extension's own UI nodes, which must never be flagged. */
export function isOwnUi(el: Element): boolean {
  if (el.hasAttribute('data-restyle-ui')) return true;
  const id = el.getAttribute('id') ?? '';
  if (id.startsWith('restyle-') || id.startsWith('rs-')) return true;
  for (const cls of el.classList) {
    if (cls.startsWith('restyle') || cls.startsWith('rs-')) return true;
  }
  try {
    return el.closest('[data-restyle-ui]') !== null;
  } catch {
    return false;
  }
}

function isSkippedContext(el: Element): boolean {
  try {
    return el.closest('head,script,style,noscript,template') !== null;
  } catch {
    return false;
  }
}

export function isAuthElement(el: Element): boolean {
  if (el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') ?? '').toLowerCase() === 'password') {
    return true;
  }
  const hay = haystack(el);
  return AUTH_RES.some((re) => re.test(hay));
}

export function isCommerceElement(el: Element): boolean {
  const hay = haystack(el);
  return COMMERCE_RES.some((re) => re.test(hay));
}

export function isMediaElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'video' || tag === 'audio') return true;
  if (tag === 'iframe') {
    const src = el.getAttribute('src') ?? '';
    if (src && PLAYER_IFRAME_RES.test(src)) return true;
  }
  return MEDIA_CLASS_RES.some((re) => re.test(haystack(el)));
}

function isControlElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'button' || tag === 'a' || tag === 'input' || tag === 'select' || tag === 'textarea') return true;
  return (el.getAttribute('role') ?? '').toLowerCase() === 'button';
}

/* ------------------------------------------------------------------ */
/* Style predicates                                                      */
/* ------------------------------------------------------------------ */

function numZero(value: string): boolean {
  if (!value) return false;
  const n = parseFloat(value);
  return Number.isFinite(n) && n === 0;
}

/** Hidden by the element's own computed style (attribute-only `hidden` is skipped as intentional). */
function selfHiddenEvidence(style: ComputedStyleSnapshot): string | null {
  if (style.display === 'none') return 'display: none';
  if (style.visibility === 'hidden' || style.visibility === 'collapse') return `visibility: ${style.visibility}`;
  if (numZero(style.opacity)) return 'opacity: 0';
  return null;
}

/** display:none / opacity:0 on an ancestor hides the element even when its own style looks fine. */
function ancestorHidingEvidence(el: Element, dom: CheckerDom): string | null {
  let parent = el.parentElement;
  let depth = 0;
  while (parent && depth < 25) {
    const tag = parent.tagName.toLowerCase();
    if (tag === 'html') break;
    let style: ComputedStyleSnapshot;
    try {
      style = dom.styleOf(parent);
    } catch {
      break;
    }
    if (style.display === 'none') return `ancestor <${tag}> has display: none`;
    if (numZero(style.opacity)) return `ancestor <${tag}> has opacity: 0`;
    parent = parent.parentElement;
    depth++;
  }
  return null;
}

function zeroSizeEvidence(style: ComputedStyleSnapshot): string | null {
  if (numZero(style.width)) return `width: ${style.width}`;
  if (numZero(style.height)) return `height: ${style.height}`;
  return null;
}

function isZeroSize(style: ComputedStyleSnapshot): boolean {
  return zeroSizeEvidence(style) !== null;
}

const OVERLAY_SKIP_TAGS = new Set([
  'html',
  'head',
  'body',
  'script',
  'style',
  'link',
  'meta',
  'noscript',
  'template',
  'title',
  'base',
]);

/** Fixed, fullscreen, very-high-z, click-swallowing layer. */
export function isFullscreenOverlay(el: Element, style: ComputedStyleSnapshot): boolean {
  if (OVERLAY_SKIP_TAGS.has(el.tagName.toLowerCase())) return false;
  if (style.position !== 'fixed') return false;
  if (style.display === 'none') return false;
  if (style.pointerEvents === 'none') return false;
  const inset = (style.inset ?? '').trim();
  const fullscreen = inset === '0px' || inset === '0' || (numZero(style.top) && numZero(style.left));
  if (!fullscreen) return false;
  const z = parseInt(style.zIndex ?? '', 10);
  if (!Number.isFinite(z) || z < 9999) return false;
  // Fullscreen dialogs (login modals, lightboxes) contain interactive nodes —
  // breaking those is covered by the other rules, so only flag pure overlays.
  try {
    if (el.querySelector('form,input,button,a,select,textarea,video,audio')) return false;
  } catch {
    /* query failed — fall through and flag */
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Selector generalizer                                                  */
/* ------------------------------------------------------------------ */

const MAX_GENERALIZED_LENGTH = 160;

const GENERATED_CLASS_RES = [
  /^css-[a-z0-9]{3,}$/i, // emotion / styled-components
  /^[a-z]{1,4}-[a-f0-9]{5,}$/i, // css-module hashes
  /^[a-f0-9]{6,}$/i, // bare hashes
  /^ember(view|-|_)/i,
];

function isStableClass(cls: string): boolean {
  if (cls.startsWith('rs-') || cls.startsWith('restyle')) return false;
  if (!/^[a-zA-Z_][a-zA-Z0-9_-]{1,40}$/.test(cls)) return false;
  return !GENERATED_CLASS_RES.some((re) => re.test(cls));
}

function isStableId(id: string): boolean {
  if (!id || !/^[A-Za-z][A-Za-z0-9_.:-]{0,48}$/.test(id)) return false;
  // Hex/hash-like ids (uuids, hashes) change between deploys.
  if (/^[a-f0-9-]{8,}$/i.test(id) && !/[g-z_]/i.test(id)) return false;
  return true;
}

function stableClasses(el: Element, max = 2): string[] {
  const out: string[] = [];
  for (const cls of el.classList) {
    if (isStableClass(cls)) out.push(cls);
    if (out.length >= max) break;
  }
  return out;
}

function globalDocument(): ParentNode | null {
  return (globalThis as { document?: ParentNode }).document ?? null;
}

function matchesScope(scope: ParentNode | null, selector: string, el: Element): boolean {
  if (!scope) return true; // unverifiable without a root — trust construction
  try {
    if (scope.querySelector(selector) === el) return true;
  } catch {
    return false;
  }
  try {
    return el.matches(selector);
  } catch {
    return false;
  }
}

function nthOfType(el: Element): number | null {
  const parent = el.parentElement;
  if (!parent) return null;
  const tag = el.tagName.toLowerCase();
  const kids = parent.children;
  let same = 0;
  let index = 0;
  for (let i = 0; i < kids.length; i++) {
    if (kids[i].tagName.toLowerCase() === tag) {
      same++;
      if (kids[i] === el) index = same;
    }
  }
  return same > 1 ? index : null;
}

function segmentFor(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = (el.getAttribute('id') ?? '').trim();
  if (isStableId(id)) return `#${cssEscape(id)}`;
  for (const attr of ANCHOR_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value && value.trim()) return `${tag}[${attr}="${cssEscape(value.trim())}"]`;
  }
  const classes = stableClasses(el);
  if (classes.length > 0) return `${tag}.${classes.map((c) => cssEscape(c)).join('.')}`;
  const nth = nthOfType(el);
  return nth === null ? tag : `${tag}:nth-of-type(${nth})`;
}

function chainSelector(el: Element, depth: number): string {
  const segments: string[] = [];
  let node: Element | null = el;
  while (node && segments.length < depth) {
    segments.unshift(segmentFor(node));
    if (node.tagName.toLowerCase() === 'html') break;
    node = node.parentElement;
  }
  return segments.join(' > ');
}

/**
 * Build a short, human-stable selector for an element: stable #id, then a
 * test-anchor attribute, then tag + stable classes (generated hashes are
 * dropped), then a capped ancestor chain. Unlike buildSelector() this does
 * not require uniqueness — it is a scoping hint for reports and autofix,
 * verified to still match the element whenever a root is available.
 */
export function generalizeSelector(el: Element, root?: ParentNode): string {
  const scope: ParentNode | null = root ?? el.ownerDocument ?? globalDocument();
  const tag = el.tagName.toLowerCase();

  const id = (el.getAttribute('id') ?? '').trim();
  if (isStableId(id)) {
    const sel = `#${cssEscape(id)}`;
    if (matchesScope(scope, sel, el)) return sel;
  }

  for (const attr of ANCHOR_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value && value.trim()) {
      const sel = `${tag}[${attr}="${cssEscape(value.trim())}"]`;
      if (matchesScope(scope, sel, el)) return sel;
    }
  }

  const classes = stableClasses(el);
  if (classes.length > 0) {
    const sel = `${tag}.${classes.map((c) => cssEscape(c)).join('.')}`;
    if (matchesScope(scope, sel, el)) return sel;
  }

  for (const depth of [3, 2, 1]) {
    const sel = chainSelector(el, depth);
    if (sel.length <= MAX_GENERALIZED_LENGTH && matchesScope(scope, sel, el)) return sel;
  }
  return tag;
}

/* ------------------------------------------------------------------ */
/* The check                                                             */
/* ------------------------------------------------------------------ */

const CRITICAL_CANDIDATES = 'form,input,select,textarea,button,a,video,audio,iframe,[role="button"]';

function query(root: ParentNode, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

interface RuleMatch {
  el: Element;
  evidence: string;
}

function impactFor(desc: SafetyRuleDescriptor, count: number): string {
  return count > 1 ? `${desc.title} — ${count} elements affected.` : `${desc.title}.`;
}

/**
 * Run every breakage rule against the live DOM. Findings are grouped: one
 * finding per triggered rule with `totalAffected` counting the rest.
 */
export function checkForBreakage(url: string, dom: CheckerDom = browserDom()): SafetyCheckResult {
  const checkedAt = Date.now();
  const matches = new Map<string, RuleMatch[]>();
  const push = (ruleId: string, el: Element, evidence: string): void => {
    const list = matches.get(ruleId);
    if (list) list.push({ el, evidence });
    else matches.set(ruleId, [{ el, evidence }]);
  };

  for (const el of query(dom.root, CRITICAL_CANDIDATES)) {
    if (isOwnUi(el) || isSkippedContext(el)) continue;
    const tag = el.tagName.toLowerCase();
    // <input type="hidden"> (CSRF tokens etc.) is display:none by design.
    if (tag === 'input' && (el.getAttribute('type') ?? '').toLowerCase() === 'hidden') continue;
    // The `hidden` attribute (self or ancestor) is the page's own intentional
    // hiding — never flag it, or autofix would unhide what the page hid.
    try {
      if (typeof el.closest === 'function' && el.closest('[hidden]')) continue;
    } catch {
      /* selector engine without :closest support — fall through to style checks */
    }

    let style: ComputedStyleSnapshot;
    try {
      style = dom.styleOf(el);
    } catch {
      continue;
    }

    const auth = isAuthElement(el);
    const commerce = !auth && isCommerceElement(el);
    const media = !auth && !commerce && isMediaElement(el);

    const selfHidden = selfHiddenEvidence(style);
    const ancestorHidden = selfHidden ? null : ancestorHidingEvidence(el, dom);
    const zeroSize = !selfHidden && !ancestorHidden ? zeroSizeEvidence(style) : null;
    const goneEvidence = selfHidden ?? ancestorHidden ?? zeroSize;
    if (goneEvidence) {
      if (auth) push('auth-hidden', el, goneEvidence);
      else if (commerce) push('checkout-hidden', el, goneEvidence);
      else if (media) push('media-hidden', el, goneEvidence);
      else if (zeroSize && isControlElement(el)) {
        // Zero-size controls fall through to button-zero-size below.
      } else {
        // Non-critical hidden elements (menus, tabs) are normal — ignore.
        continue;
      }
    }

    if (style.pointerEvents === 'none') {
      if (auth) push('auth-unclickable', el, 'pointer-events: none');
      else if (commerce) push('checkout-unclickable', el, 'pointer-events: none');
      else if (media) push('media-controls-blocked', el, 'pointer-events: none');
      else if (isControlElement(el) && !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true') {
        push('button-unclickable', el, 'pointer-events: none');
      }
      continue;
    }

    if (media && isZeroSize(style)) {
      push('media-hidden', el, zeroSizeEvidence(style) ?? 'zero size');
    } else if (!auth && !commerce && !media && isControlElement(el) && isZeroSize(style)) {
      if (!el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true') {
        push('button-zero-size', el, zeroSizeEvidence(style) ?? 'zero size');
      }
    }
  }

  for (const el of query(dom.root, '*')) {
    if (isOwnUi(el) || isSkippedContext(el)) continue;
    let style: ComputedStyleSnapshot;
    try {
      style = dom.styleOf(el);
    } catch {
      continue;
    }
    if (isFullscreenOverlay(el, style)) {
      push('fullscreen-overlay', el, `position: fixed, fullscreen, z-index: ${style.zIndex}`);
    }
  }

  const findings: BreakageFinding[] = [];
  for (const desc of SAFETY_RULES) {
    const list = matches.get(desc.id);
    if (!list || list.length === 0) continue;
    const evidence = [...new Set(list.map((m) => m.evidence))].join('; ');
    findings.push({
      ruleId: desc.id,
      category: desc.category,
      severity: desc.severity,
      selector: generalizeSelector(list[0].el, dom.root),
      impact: impactFor(desc, list.length),
      evidence,
      totalAffected: list.length,
    });
  }

  const broken = findings.some((f) => f.severity === 'broken');
  const result: SafetyCheckResult = {
    url,
    domain: domainOf(url),
    checkedAt,
    findings,
    broken,
    summary: '',
  };
  result.summary = summarizeSafety(result);
  return result;
}

export function summarizeSafety(result: SafetyCheckResult): string {
  if (result.findings.length === 0) return 'No breakage detected — critical elements are visible and clickable.';
  const breaking = result.findings.filter((f) => f.severity === 'broken').length;
  const degraded = result.findings.length - breaking;
  const parts: string[] = [];
  if (breaking > 0) parts.push(`${breaking} breaking`);
  if (degraded > 0) parts.push(`${degraded} degraded`);
  const titles = result.findings.map((f) => f.impact).join(' ');
  return `${parts.join(' + ')} issue${result.findings.length === 1 ? '' : 's'}: ${titles}`;
}
