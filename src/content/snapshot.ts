/**
 * AI Website Modifier — cleaned DOM snapshot for AI context.
 *
 * Captures semantic HTML with scripts, styles, trackers, and boilerplate
 * removed: event handlers stripped, long attributes and text nodes
 * truncated, iframes/canvases replaced by placeholders, SVG guts dropped,
 * and the total size capped. Also builds a heading/landmark outline and,
 * when a picked element is given, its cleaned fragment plus ancestor chain.
 */

import { describeElement, normalizeSpace } from './dom-utils.js';

export interface SnapshotOptions {
  /** Max characters of serialized HTML. Default 60000. */
  maxChars?: number;
  /** Max characters per text node. Default 300. */
  maxTextNode?: number;
  /** Max characters per attribute value. Default 120. */
  maxAttrValue?: number;
  /** Focus element whose fragment and ancestor chain are captured. */
  picked?: Element | null;
}

export interface OutlineEntry {
  level: number;
  tag: string;
  text: string;
}

export interface PageSnapshot {
  url: string;
  title: string;
  html: string;
  outline: OutlineEntry[];
  pickedHtml: string | null;
  pickedChain: string[];
  truncated: boolean;
}

const DROP_SELECTORS = [
  'script',
  'style',
  'noscript',
  'template',
  'object',
  'embed',
  'link',
  'meta',
  '[data-awm]',
];

export function captureSnapshot(options: SnapshotOptions = {}): PageSnapshot {
  const { maxChars = 60000, maxTextNode = 300, maxAttrValue = 120, picked = null } = options;
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { url: '', title: '', html: '', outline: [], pickedHtml: null, pickedChain: [], truncated: false };
  }
  const url = window.location.href;
  const title = document.title;
  const outline = buildOutline();
  const clone = document.documentElement.cloneNode(true) as HTMLElement;
  cleanClone(clone, maxAttrValue);
  truncateTextNodes(clone, maxTextNode);
  const raw = clone.outerHTML;
  let html = raw;
  let truncated = false;
  if (raw.length > maxChars) {
    const cutAt = raw.lastIndexOf('><', maxChars);
    html = `${raw.slice(0, cutAt > 0 ? cutAt + 1 : maxChars)}\n<!-- awm:snapshot-truncated -->`;
    truncated = true;
  }
  let pickedHtml: string | null = null;
  const pickedChain: string[] = [];
  if (picked && picked.isConnected) {
    pickedChain.push(...ancestorChain(picked));
    const pickedClone = picked.cloneNode(true) as Element;
    cleanClone(pickedClone, maxAttrValue);
    truncateTextNodes(pickedClone, maxTextNode);
    pickedHtml = pickedClone.outerHTML.slice(0, 4000);
  }
  return { url, title, html, outline, pickedHtml, pickedChain, truncated };
}

/** Strip volatile, dangerous, or noisy content from a detached clone. Operates in place. */
function cleanClone(root: Element, maxAttrValue: number): void {
  const doc = root.ownerDocument;
  for (const selector of DROP_SELECTORS) {
    root.querySelectorAll(selector).forEach((node) => node.remove());
  }
  root.querySelectorAll('iframe').forEach((node) => {
    const src = node.getAttribute('src') ?? '';
    let host = '';
    try {
      host = src ? new URL(src, doc.baseURI).hostname : '';
    } catch {
      host = '';
    }
    const placeholder = doc.createElement('div');
    placeholder.setAttribute('data-awm-iframe', host || 'inline');
    placeholder.textContent = `[iframe${host ? `: ${host}` : ''}]`;
    node.replaceWith(placeholder);
  });
  root.querySelectorAll('canvas').forEach((node) => {
    const placeholder = doc.createElement('div');
    placeholder.setAttribute('data-awm-canvas', 'true');
    placeholder.textContent = '[canvas]';
    node.replaceWith(placeholder);
  });
  root.querySelectorAll('svg').forEach((node) => {
    node.textContent = '';
    node.setAttribute('data-awm-svg', 'stripped');
  });
  const commentWalker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const comments: Comment[] = [];
  let comment: Node | null = commentWalker.nextNode();
  while (comment) {
    comments.push(comment as Comment);
    comment = commentWalker.nextNode();
  }
  for (const node of comments) node.remove();

  const elementWalker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  const elements: Element[] = [root];
  let next: Node | null = elementWalker.nextNode();
  while (next) {
    elements.push(next as Element);
    next = elementWalker.nextNode();
  }
  for (const el of elements) {
    for (const attr of [...el.attributes]) {
      if (attr.name.toLowerCase().startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (attr.value.length > maxAttrValue) {
        el.setAttribute(attr.name, `${attr.value.slice(0, maxAttrValue)}…`);
      }
    }
    if (el.tagName.toLowerCase() === 'input' && (el.getAttribute('type') ?? '').toLowerCase() === 'password') {
      el.removeAttribute('value');
    }
  }
}

function truncateTextNodes(root: Element, maxTextNode: number): void {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node) {
    const text = node as Text;
    if (text.data.length > maxTextNode) {
      text.data = `${text.data.slice(0, maxTextNode)}…`;
    }
    node = walker.nextNode();
  }
}

function buildOutline(): OutlineEntry[] {
  const out: OutlineEntry[] = [];
  const nodes = document.querySelectorAll(
    'h1,h2,h3,main,nav,header,footer,article,[role="main"],[role="navigation"],[role="banner"],[role="contentinfo"]',
  );
  for (const el of nodes) {
    if (out.length >= 60) break;
    const tag = el.tagName.toLowerCase();
    const level = tag === 'h1' ? 1 : tag === 'h2' ? 2 : tag === 'h3' ? 3 : 4;
    let text: string;
    if (level <= 3) {
      text = normalizeSpace(el.textContent ?? '', 120);
      if (!text) continue;
    } else {
      const labelled = el.getAttribute('aria-label')?.trim() ?? '';
      const heading = el.querySelector('h1,h2,h3');
      text = labelled || normalizeSpace(heading?.textContent ?? '', 80) || tag;
    }
    out.push({ level, tag, text });
  }
  return out;
}

/** Readable ancestor chain for the picked element, outermost first. */
function ancestorChain(el: Element): string[] {
  const chain: string[] = [];
  let node: Element | null = el;
  while (node && chain.length < 7) {
    chain.unshift(describeElement(node));
    const parent: Element | null = node.parentElement;
    if (!parent || parent.tagName.toLowerCase() === 'html') break;
    node = parent;
  }
  return chain;
}
