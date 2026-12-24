/**
 * AI Website Modifier — visual element picker.
 *
 * Hover any element to highlight it, click to select, Esc or right-click to
 * cancel. Shadow-DOM aware: hover and click resolve through open shadow
 * roots via composed paths and deep hit-testing. While active the picker
 * swallows clicks in the capture phase so the page never navigates.
 */

import {
  deepElementFromPoint,
  describeElement,
  elementRect,
  isSelectorSafeClass,
  normalizeSpace,
  realEventTarget,
  stableAttributes,
} from './dom-utils.js';
import { buildStableSelector, generalizeSelector } from './generalize.js';
import { sendToBackground, type PickedElementPayload } from './messages.js';

export interface PickerCallbacks {
  onPick: (result: PickedElementPayload) => void;
  onCancel: () => void;
  onError?: (message: string) => void;
}

const HIGHLIGHT_ID = 'awm-picker-highlight';
const LABEL_ID = 'awm-picker-label';

/** Build the serializable pick result for a live element. */
export function buildPickResult(el: Element): PickedElementPayload {
  const specific = buildStableSelector(el);
  const generalized = generalizeSelector(el, specific);
  const text = normalizeSpace(el.textContent ?? '', 200);
  return {
    selector: specific,
    generalized: generalized.siteWide,
    piercesShadow: generalized.piercesShadow,
    tag: el.tagName.toLowerCase(),
    classes: [...el.classList].filter(isSelectorSafeClass).slice(0, 8),
    attributes: stableAttributes(el),
    ...(text ? { text } : {}),
    rect: elementRect(el),
    url: window.location.href,
  };
}

export class ElementPicker {
  private running = false;
  private current: Element | null = null;
  private highlight: HTMLDivElement | null = null;
  private label: HTMLDivElement | null = null;

  private readonly onMove = (event: MouseEvent): void => this.handleMove(event);
  private readonly onClick = (event: MouseEvent): void => this.handleClick(event);
  private readonly onKey = (event: KeyboardEvent): void => this.handleKey(event);
  private readonly onMenu = (event: MouseEvent): void => this.handleMenu(event);
  private readonly onScroll = (): void => {
    // A scroll moves every element: drop the hovered target so a later click
    // resolves the live event target instead of a stale element.
    this.current = null;
    this.hideBox();
  };

  constructor(private readonly callbacks: PickerCallbacks) {}

  get active(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      this.callbacks.onError?.('No document available for picking.');
      return;
    }
    this.running = true;
    this.ensureOverlay();
    window.addEventListener('mousemove', this.onMove, true);
    window.addEventListener('click', this.onClick, true);
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('contextmenu', this.onMenu, true);
    window.addEventListener('scroll', this.onScroll, true);
    document.documentElement.style.cursor = 'crosshair';
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    window.removeEventListener('mousemove', this.onMove, true);
    window.removeEventListener('click', this.onClick, true);
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('contextmenu', this.onMenu, true);
    window.removeEventListener('scroll', this.onScroll, true);
    document.documentElement.style.cursor = '';
    this.current = null;
    this.highlight?.remove();
    this.highlight = null;
    this.label?.remove();
    this.label = null;
  }

  cancel(): void {
    if (!this.running) return;
    this.stop();
    this.callbacks.onCancel();
    // Tell the background to drop any stored pending target, so reopening
    // the popup does not resurrect a target the user just cancelled.
    sendToBackground({ type: 'AWM_PICK_CANCELLED', url: window.location.href }).catch(() => undefined);
  }

  private ensureOverlay(): void {
    this.highlight = document.createElement('div');
    this.highlight.id = HIGHLIGHT_ID;
    this.highlight.setAttribute('data-awm', 'picker-highlight');
    document.documentElement.appendChild(this.highlight);
    this.label = document.createElement('div');
    this.label.id = LABEL_ID;
    this.label.setAttribute('data-awm', 'picker-label');
    this.label.textContent = 'Click an element to pick it - Esc or right-click to cancel';
    this.label.style.display = 'block';
    this.label.style.left = '12px';
    this.label.style.top = '12px';
    document.documentElement.appendChild(this.label);
  }

  private isPickable(el: Element): boolean {
    if (el === this.highlight || el === this.label) return false;
    if (el.closest('[data-awm="picker-highlight"],[data-awm="picker-label"]')) return false;
    if (el.closest('style[data-awm]')) return false;
    if (!el.isConnected) return false;
    if (el.tagName.toLowerCase() === 'html') return false;
    return true;
  }

  private handleMove(event: MouseEvent): void {
    if (!this.running) return;
    let el: Element | null = null;
    const fromEvent = realEventTarget(event);
    if (fromEvent && this.isPickable(fromEvent)) {
      el = fromEvent;
    } else {
      const deep = deepElementFromPoint(event.clientX, event.clientY);
      if (deep && this.isPickable(deep)) el = deep;
    }
    this.current = el;
    this.paintBox(el);
  }

  private paintBox(el: Element | null): void {
    if (!this.highlight || !this.label) return;
    if (!el) {
      this.hideBox();
      return;
    }
    const rect = el.getBoundingClientRect();
    this.highlight.style.display = 'block';
    this.highlight.style.left = `${Math.max(0, rect.left - 2)}px`;
    this.highlight.style.top = `${Math.max(0, rect.top - 2)}px`;
    this.highlight.style.width = `${rect.width + 4}px`;
    this.highlight.style.height = `${rect.height + 4}px`;
    this.label.style.display = 'block';
    this.label.textContent = describeElement(el);
    const above = rect.top - 26;
    this.label.style.left = `${Math.max(0, rect.left)}px`;
    this.label.style.top = `${above < 0 ? rect.bottom + 6 : above}px`;
  }

  private hideBox(): void {
    if (this.highlight) this.highlight.style.display = 'none';
    if (this.label) this.label.style.display = 'none';
  }

  private handleClick(event: MouseEvent): void {
    if (!this.running) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.button !== 0) return;
    const el = this.current ?? realEventTarget(event);
    if (!el || !this.isPickable(el)) return;
    try {
      const result = buildPickResult(el);
      this.stop();
      this.callbacks.onPick(result);
      sendToBackground({ type: 'AWM_PICKED', result }).catch(() => undefined);
    } catch (err) {
      this.callbacks.onError?.(err instanceof Error ? err.message : String(err));
    }
  }

  private handleKey(event: KeyboardEvent): void {
    if (!this.running) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
    }
  }

  private handleMenu(event: MouseEvent): void {
    if (!this.running) return;
    event.preventDefault();
    event.stopPropagation();
    this.cancel();
  }
}
