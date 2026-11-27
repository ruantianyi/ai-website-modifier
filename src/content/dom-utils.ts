/**
 * AI Website Modifier — content-script DOM utilities.
 *
 * Shadow-DOM-aware traversal, visibility checks, stable-attribute helpers,
 * and hashed-class detection shared by the picker, snapshot, generalizer,
 * heal probe, and clutter hider. Dependency-free, MV3-safe.
 */

export interface ElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** data-* attributes stable enough to anchor selectors, by preference. */
export const STABLE_DATA_ATTRS = [
  'data-testid',
  'data-test',
  'data-cy',
  'data-qa',
  'data-component',
  'data-action',
  'data-role',
  'data-id',
  'data-name',
] as const;

/** Semantic attributes used for generalization and fingerprints. */
export const SEMANTIC_ATTRS = [
  'role',
  'aria-label',
  'aria-roledescription',
  'name',
  'type',
  'title',
  'alt',
  'placeholder',
] as const;

/** CSS.escape with a fallback for older engines. */
export function cssEscapeLocal(value: string): string {
  try {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(value);
    }
  } catch {
    /* fall through to the manual escape */
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

/** Open shadow root of an element, or null (closed roots are unreachable by design). */
export function getShadowRoot(el: Element): ShadowRoot | null {
  try {
    return el.shadowRoot ?? null;
  } catch {
    return null;
  }
}

/**
 * querySelectorAll across the light DOM and every open shadow root.
 * Results are capped so giant pages cannot freeze the content script.
 */
export function deepQuerySelectorAll(root: ParentNode, selector: string, cap = 200): Element[] {
  const out: Element[] = [];
  const visit = (node: ParentNode): void => {
    if (out.length >= cap) return;
    let found: NodeListOf<Element>;
    try {
      found = node.querySelectorAll(selector);
    } catch {
      return;
    }
    for (const el of found) {
      if (out.length >= cap) break;
      out.push(el);
    }
    if (out.length >= cap) return;
    let all: NodeListOf<Element>;
    try {
      all = node.querySelectorAll('*');
    } catch {
      return;
    }
    for (const el of all) {
      if (out.length >= cap) break;
      const shadow = getShadowRoot(el);
      if (shadow) visit(shadow);
    }
  };
  visit(root);
  return out;
}

/** elementFromPoint that drills into open shadow roots. */
export function deepElementFromPoint(x: number, y: number): Element | null {
  let el: Element | null;
  try {
    el = document.elementFromPoint(x, y);
  } catch {
    return null;
  }
  const seen = new Set<Element>();
  while (el && !seen.has(el)) {
    seen.add(el);
    const shadow = getShadowRoot(el);
    if (!shadow) break;
    let inner: Element | null = null;
    try {
      inner = shadow.elementFromPoint(x, y);
    } catch {
      break;
    }
    if (!inner || inner === el) break;
    el = inner;
  }
  return el;
}

/** True event target, un-retargeted across shadow boundaries when possible. */
export function realEventTarget(event: Event): Element | null {
  try {
    const path = event.composedPath();
    if (path.length > 0 && path[0] instanceof Element) return path[0];
  } catch {
    /* composedPath unsupported; fall back to target */
  }
  return event.target instanceof Element ? event.target : null;
}

/** Chain of shadow hosts containing `el`, outermost first. Empty for light-DOM nodes. */
export function shadowHostChain(el: Element): Element[] {
  const chain: Element[] = [];
  let node: Node | null = el;
  while (node) {
    let root: Node;
    try {
      root = node.getRootNode();
    } catch {
      break;
    }
    if (root instanceof ShadowRoot) {
      chain.unshift(root.host);
      node = root.host;
    } else {
      break;
    }
  }
  return chain;
}

/** False for zero-size, display:none, visibility:hidden, or fully transparent elements. */
export function isVisible(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  let style: CSSStyleDeclaration;
  try {
    style = window.getComputedStyle(el);
  } catch {
    return true;
  }
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  if (style.opacity === '0') return false;
  return true;
}

export function elementRect(el: Element): ElementRect {
  const rect = el.getBoundingClientRect();
  const round = (value: number): number => Math.round(value * 10) / 10;
  return { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) };
}

export function normalizeSpace(text: string, max = 200): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > max ? collapsed.slice(0, max) : collapsed;
}

/**
 * Heuristic: does this class/id token look machine-generated (CSS modules,
 * styled-components, build hashes)? Conservative on purpose — short and
 * readable tokens are never flagged.
 */
export function looksHashed(token: string): boolean {
  const text = token.trim();
  if (!text || text.length < 6) return false;
  if (/^(css|sc|jss|ssr|emotion|vanilla)-[a-z0-9]{3,}$/i.test(text)) return true;
  if (/__[a-z0-9]{4,}$/i.test(text) && /[0-9]/.test(text)) return true;
  if (/^[a-f0-9]{7,}$/i.test(text)) return true;
  if (text.length >= 12 && /[0-9]/.test(text) && /[a-z]/.test(text) && /[A-Z]/.test(text)) return true;
  if (text.length >= 16 && /[0-9]/.test(text) && /[a-z]/i.test(text)) return true;
  return false;
}

/** True for classes safe and stable enough to use inside a selector. */
export function isSelectorSafeClass(token: string): boolean {
  if (token.startsWith('awm-')) return false;
  if (!/^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(token)) return false;
  return !looksHashed(token);
}

/** Stable attributes (data-*, semantic, id, href) captured for AI context and healing. */
export function stableAttributes(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  const names: readonly string[] = [...STABLE_DATA_ATTRS, ...SEMANTIC_ATTRS, 'id', 'href'];
  for (const name of names) {
    const value = el.getAttribute(name);
    if (value !== null && value.trim()) out[name] = value.trim().slice(0, 200);
  }
  return out;
}

/** One-line human label for an element, e.g. `button#save` or `nav[Main]`. */
export function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.getAttribute('id');
  if (id && id.trim() && !looksHashed(id.trim())) return `${tag}#${id.trim().slice(0, 40)}`;
  const aria = el.getAttribute('aria-label');
  if (aria && aria.trim()) return `${tag}[${normalizeSpace(aria, 24)}]`;
  const cls = [...el.classList].find((c) => isSelectorSafeClass(c));
  if (cls) return `${tag}.${cls}`;
  const role = el.getAttribute('role');
  if (role && role.trim()) return `${tag}[role=${role.trim().slice(0, 24)}]`;
  return tag;
}
