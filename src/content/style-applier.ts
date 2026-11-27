/**
 * AI Website Modifier — style applier.
 *
 * Injects user/AI CSS through `<style data-awm="style">` tags in cascade
 * order: global < site-wide < path-scoped (later tags win on equal
 * specificity). A separate preview tag layers on top for before/apply
 * previews. Every stylesheet passes through a dependency-free sanitizer
 * (no remote @import hosts, no script vectors) before it touches the DOM,
 * and persisted layers are restored on page load via refresh().
 *
 * CANONICAL STORE: per-domain records (`restyle:rules:<domain>`, see
 * src/storage/rules.ts) shared with the background worker, heal runner,
 * and safety autofix. Each cascade layer maps to one fixed rule id; every
 * save replaces its layer (previous states live in version history).
 * Domain '*' holds the global layer. The per-site master switch comes
 * from the v1 settings blob (shared/settings.ts).
 */

import { effectiveRestyleEnabled, loadSettings } from '../shared/settings.js';
import {
  deleteRule,
  loadDomainRules,
  resolveRules,
  upsertRule,
  type DomainRules,
  type StyleRule,
} from '../storage/rules.js';

export type CssScope = 'global' | 'site' | 'path';

export interface SanitizeResult {
  css: string;
  warnings: string[];
  blocked: string[];
  ok: boolean;
}

export interface ActiveLayers {
  global: string;
  site: string;
  path: string;
}

const TAG_ATTR = 'data-awm';
const SCOPE_ATTR = 'data-awm-scope';
const GLOBAL_DOMAIN = '*';
const MAX_CSS_BYTES = 200_000;

/** Fixed rule ids — one live rule per cascade layer. */
const LAYER_GLOBAL_ID = 'awm-layer-global';
const LAYER_SITE_ID = 'awm-layer-site';
const layerPathId = (path: string): string => `awm-layer-path:${path}`;

const BUILTIN_FONT_HOSTS = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
];

/** Wholesale-reject patterns: style-context escape or script execution. */
const FATAL_PATTERNS: Array<{ re: RegExp; code: string }> = [
  { re: /<\/\s*style/i, code: 'style-breakout' },
  { re: /<\s*script/i, code: 'script-tag' },
  { re: /javascript\s*:/i, code: 'javascript-url' },
  { re: /vbscript\s*:/i, code: 'vbscript-url' },
  { re: /data\s*:\s*text\/html/i, code: 'html-data-url' },
];

export function hostOfUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Normalized pathname for path scoping (no trailing slash, no query/hash). */
export function pathOfUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const raw = parsed.pathname || '/';
    if (raw.length <= 1) return '/';
    return raw.replace(/\/+$/, '') || '/';
  } catch {
    return '/';
  }
}

function importHost(target: string): string {
  const trimmed = target.trim();
  try {
    if (/^https?:\/\//i.test(trimmed)) return new URL(trimmed).hostname.toLowerCase();
    if (/^\/\//.test(trimmed)) return new URL(`https:${trimmed}`).hostname.toLowerCase();
  } catch {
    return 'invalid';
  }
  return '';
}

/**
 * Dependency-free CSS sanitizer. Rejects stylesheet breakouts and script
 * vectors wholesale; strips remote @imports to non-allow-listed hosts and
 * legacy dynamic-CSS declarations, reporting everything removed.
 */
export function sanitizeCss(input: string, extraHosts: string[] = []): SanitizeResult {
  const warnings: string[] = [];
  const blocked: string[] = [];
  if (input.length > MAX_CSS_BYTES) {
    return { css: '', warnings, blocked: ['oversize'], ok: false };
  }
  for (const { re, code } of FATAL_PATTERNS) {
    if (re.test(input)) {
      return { css: '', warnings, blocked: [...blocked, code], ok: false };
    }
  }
  const allowed = new Set([...BUILTIN_FONT_HOSTS, ...extraHosts.map((h) => h.toLowerCase())]);
  const hostAllowed = (host: string): boolean => {
    if (!host) return true;
    if (allowed.has(host)) return true;
    for (const base of allowed) {
      if (host.endsWith(`.${base}`)) return true;
    }
    return false;
  };
  let css = input.replace(
    /@import\s+(?:url\(\s*['"]?([^'")]+)['"]?\s*\)|['"]([^'"]+)['"])\s*;/gi,
    (full: string, urlTarget: string, quotedTarget: string) => {
      const target = (urlTarget ?? quotedTarget ?? '').trim();
      const host = importHost(target);
      if (hostAllowed(host)) return full;
      blocked.push(`import:${host || 'unknown'}`);
      warnings.push(`Removed @import from non-allow-listed host "${host || target.slice(0, 60)}".`);
      return '/* awm: blocked @import */';
    },
  );
  css = css.replace(
    /[^;{}]*?(?:expression\s*\([^;{}]*|behavior\s*:[^;{}]*|-moz-binding[^;{}]*);?/gi,
    (match: string) => {
      blocked.push('dynamic-css-vector');
      warnings.push(`Removed dynamic-CSS declaration: ${match.replace(/\s+/g, ' ').trim().slice(0, 80)}.`);
      return '';
    },
  );
  return { css: css.trim(), warnings, blocked, ok: true };
}

/** Concatenate matching rules for one layer tag (least-specific first). */
function cssForLayer(rules: StyleRule[], url: string, pick: (r: StyleRule) => boolean): string {
  const domain: DomainRules = { domain: '', rules, updatedAt: 0 };
  return resolveRules(domain, url)
    .filter(pick)
    .slice()
    .reverse()
    .map((r) => `/* awm:${r.id} [${r.pathPattern}] */\n${r.css}`)
    .join('\n\n');
}

const isSiteWide = (r: StyleRule): boolean => (r.pathPattern || '*').trim() === '*';
const isPathScoped = (r: StyleRule): boolean => !isSiteWide(r);

export class StyleApplier {
  private previewTag: HTMLStyleElement | null = null;
  /**
   * Automation mode (anonymous auto-browse): when true, no extension CSS
   * is injected at all, so driven pages carry zero DOM artifacts.
   * Storage is untouched — refresh() after unsuspend restores everything.
   */
  suspended = false;

  private layerRule(
    scope: CssScope,
    url: string,
  ): { domain: string; id: string; name: string; pathPattern: string } | null {
    if (scope === 'global') {
      return { domain: GLOBAL_DOMAIN, id: LAYER_GLOBAL_ID, name: 'Global style', pathPattern: '*' };
    }
    const host = hostOfUrl(url);
    if (!host) return null;
    if (scope === 'site') {
      return { domain: host, id: LAYER_SITE_ID, name: 'Site style', pathPattern: '*' };
    }
    const path = pathOfUrl(url);
    return {
      domain: host,
      id: layerPathId(path),
      name: `Page style (${path})`,
      pathPattern: path,
    };
  }

  private tagFor(scope: CssScope): HTMLStyleElement {
    const existing = document.querySelector<HTMLStyleElement>(
      `style[${TAG_ATTR}="style"][${SCOPE_ATTR}="${scope}"]`,
    );
    if (existing) return existing;
    const tag = document.createElement('style');
    tag.setAttribute(TAG_ATTR, 'style');
    tag.setAttribute(SCOPE_ATTR, scope);
    this.insertInOrder(tag, scope);
    return tag;
  }

  private insertInOrder(tag: HTMLStyleElement, scope: CssScope): void {
    const order: CssScope[] = ['global', 'site', 'path'];
    const root = document.documentElement;
    const index = order.indexOf(scope);
    for (let i = index + 1; i < order.length; i++) {
      const later = root.querySelector(`style[${TAG_ATTR}="style"][${SCOPE_ATTR}="${order[i]}"]`);
      if (later) {
        root.insertBefore(tag, later);
        return;
      }
    }
    root.appendChild(tag);
  }

  /** Sanitize, persist (replacing the layer rule), and inject CSS for one cascade layer. */
  async apply(scope: CssScope, css: string, url = window.location.href): Promise<SanitizeResult> {
    const result = sanitizeCss(css);
    if (!result.ok) return result;
    const layer = this.layerRule(scope, url);
    if (!layer) return { css: '', warnings: [], blocked: ['unsupported-url'], ok: false };
    await upsertRule(layer.domain, {
      id: layer.id,
      name: layer.name,
      pathPattern: layer.pathPattern,
      css: result.css,
      enabled: true,
    });
    this.tagFor(scope).textContent = result.css;
    return result;
  }

  /** Inject CSS into the topmost preview tag without persisting it. */
  preview(css: string): SanitizeResult {
    const result = sanitizeCss(css);
    if (!result.ok) return result;
    if (!this.previewTag || !this.previewTag.isConnected) {
      this.previewTag = document.createElement('style');
      this.previewTag.setAttribute(TAG_ATTR, 'preview');
      document.documentElement.appendChild(this.previewTag);
    } else {
      document.documentElement.appendChild(this.previewTag);
    }
    this.previewTag.textContent = result.css;
    return result;
  }

  clearPreview(): void {
    this.previewTag?.remove();
    this.previewTag = null;
  }

  async remove(scope: CssScope, url = window.location.href): Promise<void> {
    const layer = this.layerRule(scope, url);
    if (layer) await deleteRule(layer.domain, layer.id);
    document.querySelector(`style[${TAG_ATTR}="style"][${SCOPE_ATTR}="${scope}"]`)?.remove();
  }

  /**
   * Re-read persisted rules for this URL and rewrite the style tags.
   * Honors the per-site master switch: disabled sites render no tags.
   */
  async refresh(url = window.location.href): Promise<ActiveLayers> {
    const layers: ActiveLayers = { global: '', site: '', path: '' };
    if (this.suspended) {
      this.writeLayer('global', '');
      this.writeLayer('site', '');
      this.writeLayer('path', '');
      this.clearPreview();
      return layers;
    }
    const host = hostOfUrl(url);
    try {
      const settings = await loadSettings();
      if (host && !effectiveRestyleEnabled(settings, host)) {
        this.writeLayer('global', '');
        this.writeLayer('site', '');
        this.writeLayer('path', '');
        return layers;
      }
    } catch {
      /* settings unreachable — fall through and apply stored rules */
    }
    try {
      const global = await loadDomainRules(GLOBAL_DOMAIN);
      layers.global = cssForLayer(global.rules, url, () => true);
    } catch {
      layers.global = '';
    }
    if (host) {
      try {
        const site = await loadDomainRules(host);
        layers.site = cssForLayer(site.rules, url, isSiteWide);
        layers.path = cssForLayer(site.rules, url, isPathScoped);
      } catch {
        layers.site = '';
        layers.path = '';
      }
    }
    this.writeLayer('global', layers.global);
    this.writeLayer('site', layers.site);
    this.writeLayer('path', layers.path);
    return layers;
  }

  /** CSS currently injected in each layer (read back from the DOM). */
  getActive(): ActiveLayers {
    const read = (scope: CssScope): string =>
      document.querySelector<HTMLStyleElement>(`style[${TAG_ATTR}="style"][${SCOPE_ATTR}="${scope}"]`)
        ?.textContent ?? '';
    return { global: read('global'), site: read('site'), path: read('path') };
  }

  private writeLayer(scope: CssScope, css: string): void {
    if (!css) {
      document.querySelector(`style[${TAG_ATTR}="style"][${SCOPE_ATTR}="${scope}"]`)?.remove();
      return;
    }
    this.tagFor(scope).textContent = css;
  }
}
