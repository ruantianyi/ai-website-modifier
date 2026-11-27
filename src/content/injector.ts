/**
 * ReStyle AI — page style injector.
 *
 * Owns <style data-restyle-id="..."> tags in the page. Each site gets one tag
 * (`site:<site>`); transient previews use their own ids. Content is sanitized
 * so generated CSS can never break out of the <style> element, and an
 * optional MutationObserver re-appends tags if the page wipes its <head>.
 */

export const STYLE_ATTR = 'data-restyle-id';

export function siteStyleId(site: string): string {
  return `site:${site}`;
}

/**
 * Neutralize `</style` sequences (any casing) which would otherwise terminate
 * the style element early (raw-text parsing has no escapes). A "<" in CSS is
 * a parse error anyway, so this only touches already-broken input.
 */
export function sanitizeCss(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

export class StyleInjector {
  private readonly doc: Document;
  private observer: MutationObserver | null = null;
  private onReinject: ((id: string) => void) | null = null;

  constructor(doc: Document = document) {
    this.doc = doc;
  }

  /** All style ids currently injected by ReStyle. */
  ids(): string[] {
    const out: string[] = [];
    const tags = this.doc.querySelectorAll(`style[${STYLE_ATTR}]`);
    for (const tag of tags) {
      const id = tag.getAttribute(STYLE_ATTR);
      if (id) out.push(id);
    }
    return out;
  }

  has(id: string): boolean {
    return this.tagFor(id) !== null;
  }

  get(id: string): string | undefined {
    const tag = this.tagFor(id);
    return tag ? tag.textContent ?? '' : undefined;
  }

  /** Create or replace the stylesheet for `id`. Empty CSS removes the tag. */
  apply(id: string, css: string): void {
    if (!css.trim()) {
      this.remove(id);
      return;
    }
    let tag = this.tagFor(id);
    if (!tag) {
      tag = this.doc.createElement('style');
      tag.setAttribute(STYLE_ATTR, id);
      tag.setAttribute('type', 'text/css');
      this.mount(tag);
    }
    if (tag.textContent !== css) {
      tag.textContent = sanitizeCss(css);
    }
  }

  remove(id: string): void {
    this.tagFor(id)?.remove();
  }

  /** Remove every ReStyle style tag. */
  clear(): void {
    for (const id of this.ids()) this.remove(id);
  }

  applySite(site: string, css: string): void {
    this.apply(siteStyleId(site), css);
  }

  removeSite(site: string): void {
    this.remove(siteStyleId(site));
  }

  /**
   * Watch for page scripts removing our tags (SPA head wipes) and re-append
   * them with identical content. Call disconnect() on teardown.
   */
  watch(onReinject?: (id: string) => void): void {
    if (this.observer) return;
    this.onReinject = onReinject ?? null;
    const known = new Map<string, string>();
    const snapshot = (): void => {
      known.clear();
      for (const id of this.ids()) {
        known.set(id, this.get(id) ?? '');
      }
    };
    snapshot();
    this.observer = new MutationObserver(() => {
      for (const [id, css] of known) {
        if (!this.has(id) && css) {
          this.apply(id, css);
          this.onReinject?.(id);
        }
      }
      snapshot();
    });
    const target = this.doc.documentElement ?? this.doc;
    this.observer.observe(target, { childList: true, subtree: true });
  }

  disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  private tagFor(id: string): HTMLStyleElement | null {
    // Attribute scan instead of querySelector-with-value to avoid any
    // escaping pitfalls with ':' and other characters in ids.
    const tags = this.doc.querySelectorAll(`style[${STYLE_ATTR}]`);
    for (const tag of tags) {
      if (tag.getAttribute(STYLE_ATTR) === id) return tag as HTMLStyleElement;
    }
    return null;
  }

  private mount(tag: HTMLStyleElement): void {
    // Prefer <head> so page stylesheets keep normal cascade order ahead of us
    // (our tag comes later => our rules win on equal specificity).
    const head = this.doc.head ?? this.doc.querySelector('head');
    if (head) {
      head.appendChild(tag);
      return;
    }
    // Early injection before <head> exists: park on <html>, move later.
    const root = this.doc.documentElement;
    if (root) {
      root.appendChild(tag);
      queueMicrotask(() => {
        const lateHead = this.doc.head;
        if (lateHead && tag.parentElement !== lateHead) lateHead.appendChild(tag);
      });
    }
  }
}
