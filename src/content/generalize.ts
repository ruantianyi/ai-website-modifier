/**
 * AI Website Modifier — stable selector builder and site-wide generalizer.
 *
 * buildStableSelector() returns a verified-unique selector for one element.
 * generalizeSelector() derives site-wide and path-scoped variants that avoid
 * hashed classes and positional chains, preferring semantic hooks
 * (tag + data-*, roles, aria labels, readable classes). Never emits XPath.
 *
 * Elements inside open shadow roots get `>>`-joined chains
 * (`#host >> .inner`) resolvable with resolveDeepSelector().
 */

import {
  cssEscapeLocal,
  getShadowRoot,
  isSelectorSafeClass,
  looksHashed,
  shadowHostChain,
  STABLE_DATA_ATTRS,
} from './dom-utils.js';

export interface GeneralizedSelector {
  /** Unique selector for this exact element (`>>` pierces open shadow roots). */
  specific: string;
  /** Broad semantic hook, e.g. `button[data-action]` or `.card`. */
  siteWide: string;
  /** Middle ground: nearest stable ancestor + semantic leaf. */
  pathScoped: string;
  piercesShadow: boolean;
  matchCounts: { specific: number; siteWide: number; pathScoped: number };
}

/** Cap on shadow-host branches expanded while counting (bounds the work). */
const MAX_HOST_BRANCHES = 25;

function rootOf(el: Element): ParentNode {
  try {
    const root = el.getRootNode();
    if (root instanceof Document || root instanceof ShadowRoot) return root;
  } catch {
    /* fall through */
  }
  return el.ownerDocument ?? document;
}

function isUniqueIn(root: ParentNode, selector: string): boolean {
  try {
    return root.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

/** One path segment: stable data attr > role > non-hashed id > safe classes > tag. */
function semanticSegment(el: Element): string {
  const tag = el.tagName.toLowerCase();
  for (const attr of STABLE_DATA_ATTRS) {
    const value = el.getAttribute(attr);
    if (value && value.trim()) return `${tag}[${attr}="${cssEscapeLocal(value.trim())}"]`;
  }
  const role = el.getAttribute('role');
  if (role && role.trim()) {
    const label = el.getAttribute('aria-label');
    if (label && label.trim()) {
      return `${tag}[role="${cssEscapeLocal(role.trim())}"][aria-label="${cssEscapeLocal(label.trim())}"]`;
    }
    return `${tag}[role="${cssEscapeLocal(role.trim())}"]`;
  }
  const id = el.getAttribute('id');
  if (id && id.trim() && !looksHashed(id.trim())) return `#${cssEscapeLocal(id.trim())}`;
  const safe = [...el.classList].filter(isSelectorSafeClass).slice(0, 2);
  if (safe.length > 0) return `${tag}.${safe.map((c) => cssEscapeLocal(c)).join('.')}`;
  return tag;
}

function withNth(el: Element): string {
  const base = semanticSegment(el);
  if (base.startsWith('#')) return base;
  const parent = el.parentElement;
  if (!parent) return base;
  const tag = el.tagName.toLowerCase();
  let sameTag = 0;
  let index = 0;
  for (const child of parent.children) {
    if (child.tagName.toLowerCase() === tag) {
      sameTag += 1;
      if (child === el) index = sameTag;
    }
  }
  if (sameTag > 1) return `${base}:nth-of-type(${index})`;
  return base;
}

/** Unique selector within the element's own root (document or shadow root). */
function buildLightSelector(el: Element): string {
  const root = rootOf(el);
  const tag = el.tagName.toLowerCase();

  const id = el.getAttribute('id');
  if (id && id.trim()) {
    const sel = `#${cssEscapeLocal(id.trim())}`;
    if (isUniqueIn(root, sel)) return sel;
  }
  for (const attr of STABLE_DATA_ATTRS) {
    const value = el.getAttribute(attr);
    if (value && value.trim()) {
      const sel = `${tag}[${attr}="${cssEscapeLocal(value.trim())}"]`;
      if (isUniqueIn(root, sel)) return sel;
    }
  }
  const role = el.getAttribute('role');
  if (role && role.trim()) {
    for (const attr of ['aria-label', 'name', 'title'] as const) {
      const value = el.getAttribute(attr);
      if (value && value.trim()) {
        const sel = `${tag}[role="${cssEscapeLocal(role.trim())}"][${attr}="${cssEscapeLocal(value.trim())}"]`;
        if (isUniqueIn(root, sel)) return sel;
      }
    }
  }

  const chain: Element[] = [];
  const doc = el.ownerDocument;
  let node: Element | null = el;
  while (node && chain.length < 8) {
    chain.push(node);
    if (doc && node === doc.documentElement) break;
    node = node.parentElement;
  }
  const segments = chain.map((entry) => withNth(entry));
  for (let len = 1; len <= segments.length; len++) {
    const sel = segments.slice(0, len).reverse().join(' > ');
    if (isUniqueIn(root, sel)) return sel;
  }
  return segments.reverse().join(' > ');
}

/**
 * Unique selector for `el`. Light-DOM elements get a plain CSS selector;
 * elements inside open shadow roots get a `>>`-joined chain
 * (`#host >> .inner`) resolvable with resolveDeepSelector().
 */
export function buildStableSelector(el: Element): string {
  const hosts = shadowHostChain(el);
  const inner = buildLightSelector(el);
  if (hosts.length === 0) return inner;
  return [...hosts.map((host) => buildLightSelector(host)), inner].join(' >> ');
}

/** Resolve a `>>`-chained selector across open shadow roots. */
export function resolveDeepSelector(chain: string): Element | null {
  const parts = chain
    .split('>>')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  let scope: ParentNode = document;
  let current: Element | null = null;
  for (let index = 0; index < parts.length; index++) {
    let found: Element | null;
    try {
      found = scope.querySelector(parts[index]);
    } catch {
      return null;
    }
    if (!found) return null;
    current = found;
    if (index < parts.length - 1) {
      const shadow = getShadowRoot(found);
      if (!shadow) return null;
      scope = shadow;
    }
  }
  return current;
}

/** Count matches of a plain or `>>`-chained selector (exact count). */
export function countDeep(chain: string): number {
  const parts = chain
    .split('>>')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return 0;
  if (parts.length === 1) {
    try {
      return document.querySelectorAll(parts[0]).length;
    } catch {
      return 0;
    }
  }
  let scopes: ParentNode[] = [document];
  for (let index = 0; index < parts.length - 1; index++) {
    const next: ParentNode[] = [];
    for (const scope of scopes) {
      let found: NodeListOf<Element>;
      try {
        found = scope.querySelectorAll(parts[index]);
      } catch {
        continue;
      }
      for (const host of found) {
        if (next.length >= MAX_HOST_BRANCHES) break;
        const shadow = getShadowRoot(host);
        if (shadow) next.push(shadow);
      }
      if (next.length >= MAX_HOST_BRANCHES) break;
    }
    scopes = next;
    if (scopes.length === 0) return 0;
  }
  const last = parts[parts.length - 1];
  let total = 0;
  for (const scope of scopes) {
    try {
      total += scope.querySelectorAll(last).length;
    } catch {
      /* ignore an invalid tail in one branch */
    }
  }
  return total;
}

/** Broadest semantic hook for `el` (drops values that look like unique ids). */
function broadSelector(el: Element): string {
  const tag = el.tagName.toLowerCase();
  for (const attr of STABLE_DATA_ATTRS) {
    const value = el.getAttribute(attr);
    if (value && value.trim()) {
      if (looksHashed(value.trim()) || /^\d+$/.test(value.trim())) return `${tag}[${attr}]`;
      return `${tag}[${attr}="${cssEscapeLocal(value.trim())}"]`;
    }
  }
  const role = el.getAttribute('role');
  if (role && role.trim()) return `${tag}[role="${cssEscapeLocal(role.trim())}"]`;
  const semantic = [...el.classList].filter(isSelectorSafeClass).filter((cls) => /[a-z]{3,}/i.test(cls));
  if (semantic.length > 0) return `.${cssEscapeLocal(semantic[0])}`;
  return tag;
}

function anchorOf(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  const id = el.getAttribute('id');
  if (id && id.trim() && !looksHashed(id.trim())) return `#${cssEscapeLocal(id.trim())}`;
  for (const attr of STABLE_DATA_ATTRS) {
    const value = el.getAttribute(attr);
    if (value && value.trim() && !looksHashed(value.trim())) {
      return `${tag}[${attr}="${cssEscapeLocal(value.trim())}"]`;
    }
  }
  const role = el.getAttribute('role');
  if (role && role.trim()) return `${tag}[role="${cssEscapeLocal(role.trim())}"]`;
  if (['main', 'nav', 'header', 'footer', 'article', 'section', 'aside'].includes(tag)) return tag;
  return null;
}

function scopedSelector(el: Element): string {
  const leaf = broadSelector(el);
  let ancestor = el.parentElement;
  for (let depth = 0; depth < 4 && ancestor; depth++) {
    const hook = anchorOf(ancestor);
    if (hook) return `${hook} ${leaf}`;
    ancestor = ancestor.parentElement;
  }
  return leaf;
}

export function generalizeSelector(el: Element, specific?: string): GeneralizedSelector {
  const spec = specific ?? buildStableSelector(el);
  const siteWide = broadSelector(el);
  const pathScoped = scopedSelector(el);
  return {
    specific: spec,
    siteWide,
    pathScoped,
    piercesShadow: spec.includes('>>'),
    matchCounts: {
      specific: countDeep(spec),
      siteWide: countDeep(siteWide),
      pathScoped: countDeep(pathScoped),
    },
  };
}
