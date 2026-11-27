/**
 * ReStyle AI — stable selector generation, resolution, and fingerprinting.
 *
 * buildSelector() prefers human-stable hooks (#id, data-testid, ...) and
 * falls back to a bounded tag/class/nth-of-type path. Every candidate is
 * verified unique against the live document before use.
 */

import type { ElementFingerprint } from './types.js';

/** Attributes stable enough to anchor selectors and healing. Ordered by preference. */
export const ANCHOR_ATTRIBUTES = [
  'data-testid',
  'data-test',
  'data-cy',
  'data-qa',
  'data-component',
  'data-action',
] as const;

/** Extra attributes captured in fingerprints (matched loosely during healing). */
export const FINGERPRINT_ATTRIBUTES = [
  'aria-label',
  'aria-roledescription',
  'role',
  'name',
  'type',
  'placeholder',
  'title',
  'alt',
  'href',
  'for',
  'value',
] as const;

const MAX_PATH_DEPTH = 7;
const MAX_CLASSES_PER_PART = 3;
const MAX_TEXT_SNIPPET = 200;

export function cssEscape(value: string): string {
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

export function isValidSelector(selector: string): boolean {
  if (!selector.trim()) return false;
  try {
    // querySelector validates without needing a match; use an inert fragment.
    const frag = document.createDocumentFragment();
    frag.querySelector(selector);
    return true;
  } catch {
    return false;
  }
}

/** Resolve a selector to its first match, or null when invalid/unmatched. */
export function resolveSelector(
  selector: string,
  root: ParentNode = document,
): Element | null {
  try {
    return root.querySelector(selector);
  } catch {
    return null;
  }
}

/** Count matches; -1 when the selector itself is invalid. */
export function countMatches(selector: string, root: ParentNode = document): number {
  try {
    return root.querySelectorAll(selector).length;
  } catch {
    return -1;
  }
}

function isUnique(selector: string, root: ParentNode): boolean {
  try {
    return root.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

function tagOf(el: Element): string {
  return el.tagName.toLowerCase();
}

function stableClasses(el: Element): string[] {
  const out: string[] = [];
  for (const cls of el.classList) {
    // Skip ReStyle's own markers and obviously generated hashes.
    if (cls.startsWith('rs-') || cls.startsWith('restyle')) continue;
    if (/^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(cls)) out.push(cls);
    if (out.length >= MAX_CLASSES_PER_PART) break;
  }
  return out;
}

/**
 * Append :nth-of-type to `base` when it matches siblings beyond `el`
 * itself, so every segment resolves back to its own element.
 */
function withNthIfNeeded(el: Element, base: string): string {
  const parent = el.parentElement;
  if (!parent) return base;
  try {
    const matches = parent.querySelectorAll(`:scope > ${base}`);
    if (matches.length === 1 && matches[0] === el) return base;
    if (matches.length === 0) return base;
  } catch {
    return base;
  }
  const tag = tagOf(el);
  let index = 0;
  let sameTag = 0;
  for (const sib of parent.children) {
    if (tagOf(sib) === tag) {
      sameTag++;
      if (sib === el) index = sameTag;
    }
  }
  return sameTag > 1 && index > 0 ? `${base}:nth-of-type(${index})` : base;
}

/**
 * Build a selector for one path segment, preferring id-less stable hooks.
 * Appends :nth-of-type only when needed for uniqueness within the parent.
 */
function segmentFor(el: Element): string {
  const tag = tagOf(el);
  for (const attr of ANCHOR_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value && value.trim()) {
      return `${tag}[${attr}="${cssEscape(value.trim())}"]`;
    }
  }
  const id = el.getAttribute('id');
  if (id && id.trim() && /^[a-zA-Z_-][a-zA-Z0-9:_.\\-]*$/.test(id.trim())) {
    return `#${cssEscape(id.trim())}`;
  }
  const classes = stableClasses(el);
  if (classes.length > 0) {
    return withNthIfNeeded(el, `${tag}.${classes.map((c) => cssEscape(c)).join('.')}`);
  }
  const parent = el.parentElement;
  if (parent) {
    const siblings = parent.children;
    let index = 0;
    let sameTag = 0;
    for (let i = 0; i < siblings.length; i++) {
      if (tagOf(siblings[i]) === tag) {
        sameTag++;
        if (siblings[i] === el) index = sameTag;
      }
    }
    if (sameTag > 1) return `${tag}:nth-of-type(${index})`;
  }
  return tag;
}

/** Collapse whitespace and cap length for stable text snippets. */
export function textSnippet(el: Element, max = MAX_TEXT_SNIPPET): string | undefined {
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > max ? text.slice(0, max) : text;
}

export function fingerprintElement(el: Element): ElementFingerprint {
  const attributes: Record<string, string> = {};
  const names: readonly string[] = [...ANCHOR_ATTRIBUTES, ...FINGERPRINT_ATTRIBUTES];
  for (const name of names) {
    const value = el.getAttribute(name);
    if (value !== null && value.trim()) attributes[name] = value.trim().slice(0, 300);
  }
  const parentPath: string[] = [];
  let parent = el.parentElement;
  while (parent && parentPath.length < 4) {
    parentPath.push(tagOf(parent));
    parent = parent.parentElement;
  }
  const id = el.getAttribute('id')?.trim();
  return {
    tag: tagOf(el),
    ...(id ? { id } : {}),
    classes: [...el.classList].slice(0, 12),
    attributes,
    ...(textSnippet(el) ? { textSnippet: textSnippet(el) as string } : {}),
    parentPath,
  };
}

/**
 * Build a unique selector for `el`. Strategy:
 *  1. #id when unique document-wide.
 *  2. tag[anchor-attr] when unique document-wide.
 *  3. Bottom-up path of stable segments, shortest unique prefix wins.
 *  4. Full path with :nth-of-type fallback (always unique when attached).
 */
export function buildSelector(el: Element, root: ParentNode = document): string {
  const doc = el.ownerDocument ?? (root instanceof Document ? root : document);

  const id = el.getAttribute('id');
  if (id && id.trim()) {
    const sel = `#${cssEscape(id.trim())}`;
    if (isUnique(sel, root)) return sel;
  }

  const tag = tagOf(el);
  for (const attr of ANCHOR_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value && value.trim()) {
      const sel = `${tag}[${attr}="${cssEscape(value.trim())}"]`;
      if (isUnique(sel, root)) return sel;
    }
  }

  // Bottom-up path: collect segments from el up toward root.
  const chain: Element[] = [];
  let node: Element | null = el;
  while (node && node !== doc.documentElement && chain.length < MAX_PATH_DEPTH) {
    chain.push(node);
    node = node.parentElement;
  }
  chain.push(doc.documentElement);

  const segments = chain.map((n) => segmentFor(n));
  // Try progressively longer suffixes (el-anchored) for uniqueness.
  for (let len = 1; len <= segments.length; len++) {
    const sel = segments.slice(0, len).reverse().join(' > ');
    if (isUnique(sel, root)) return sel;
  }

  // Absolute fallback: full path from <html> with nth-of-type everywhere needed.
  const absolute: string[] = [];
  let cursor: Element | null = el;
  while (cursor && cursor !== doc.documentElement) {
    absolute.unshift(segmentFor(cursor));
    cursor = cursor.parentElement;
  }
  absolute.unshift('html');
  return absolute.join(' > ');
}
