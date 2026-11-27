/**
 * ReStyle AI — shared core types and protocol.
 *
 * Single source of truth for the style model, the content <-> background
 * message protocol, and chrome.storage.local key layout. Every module
 * (background, content, popup, options) imports these instead of
 * re-declaring shapes, so the protocol cannot drift between entry points.
 *
 * Storage layout (chrome.storage.local):
 *   restyle_settings            -> ExtensionSettings
 *   restyle_site_<site>         -> SiteStyle (canonical site key, see domains.ts)
 *   restyle_last_selection      -> PersistedSelection (latest picker result)
 *   restyle_key_<provider>      -> BYOK API keys (owned by src/ai/providers.ts)
 */

/** Canonical site key: lowercased hostname, no scheme/port/path. E.g. "github.com". */
export type SiteKey = string;

/** Extension version shared by all entry points (keep in sync with manifest + package.json). */
export const RESTYLE_VERSION = '0.1.0';

export const SETTINGS_KEY = 'restyle_settings';
export const LAST_SELECTION_KEY = 'restyle_last_selection';
export const SITE_STYLE_PREFIX = 'restyle_site_';

export const siteStorageKey = (site: SiteKey): string => `${SITE_STYLE_PREFIX}${site}`;

/* ------------------------------------------------------------------ */
/* Style model                                                          */
/* ------------------------------------------------------------------ */

/** Where a rule came from. 'healed' = selector auto-repaired by heal-detector. */
export type RuleOrigin = 'ai' | 'user' | 'import' | 'healed';

export interface StyleRule {
  id: string;
  /**
   * Full CSS rule text, e.g. "a.nav { color: red; }" or an at-rule block.
   * Raw imported CSS is stored the same way (possibly multi-rule).
   */
  css: string;
  /**
   * Primary target selector for health checks / healing.
   * Undefined for at-rules and raw multi-rule imports (skipped by healer).
   */
  selector?: string;
  enabled: boolean;
  origin: RuleOrigin;
  createdAt: number;
  updatedAt: number;
  note?: string;
}

export interface SiteStyle {
  site: SiteKey;
  rules: StyleRule[];
  /** Master switch for this site. When false, nothing is injected. */
  enabled: boolean;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface ExtensionSettings {
  /** Global kill switch. When false, no styles apply anywhere. */
  globalEnabled: boolean;
  /** Apply stored site styles automatically on page load. */
  autoApply: boolean;
  /** Automatically apply high-confidence healed selectors (else report only). */
  autoHeal: boolean;
  /** Show ON/OFF badge on the toolbar icon per tab. */
  badgeEnabled: boolean;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  globalEnabled: true,
  autoApply: true,
  autoHeal: false,
  badgeEnabled: true,
};

export function newRuleId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') {
    try {
      return c.randomUUID();
    } catch {
      /* fall through to Math.random */
    }
  }
  return `r-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0')}`;
}

export function createRule(init: {
  css: string;
  selector?: string;
  enabled?: boolean;
  origin?: RuleOrigin;
  note?: string;
}): StyleRule {
  const now = Date.now();
  return {
    id: newRuleId(),
    css: init.css,
    selector: init.selector,
    enabled: init.enabled ?? true,
    origin: init.origin ?? 'user',
    createdAt: now,
    updatedAt: now,
    ...(init.note ? { note: init.note } : {}),
  };
}

export function createSiteStyle(site: SiteKey): SiteStyle {
  const now = Date.now();
  return { site, rules: [], enabled: true, version: 1, createdAt: now, updatedAt: now };
}

/** Compile enabled rules of a site style into one stylesheet. Returns '' when disabled/empty. */
export function compileSiteCss(style: SiteStyle): string {
  if (!style.enabled) return '';
  const parts: string[] = [];
  for (const rule of style.rules) {
    if (!rule.enabled) continue;
    const css = rule.css.trim();
    if (!css) continue;
    parts.push(`/* restyle:${rule.id} */\n${css}`);
  }
  return parts.length > 0 ? `${parts.join('\n\n')}\n` : '';
}

/* ------------------------------------------------------------------ */
/* Element identity (picker + healer)                                   */
/* ------------------------------------------------------------------ */

export interface ElementFingerprint {
  tag: string;
  id?: string;
  classes: string[];
  /** Stable attributes only (data-*, aria-*, role, name, type...). */
  attributes: Record<string, string>;
  /** First ~200 chars of visible text, whitespace-collapsed. */
  textSnippet?: string;
  /** Parent tag names bottom-up, up to 4 levels. */
  parentPath: string[];
}

export interface ElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementSelection {
  selector: string;
  fingerprint: ElementFingerprint;
  text?: string;
  rect: ElementRect;
}

export interface PersistedSelection extends ElementSelection {
  site: SiteKey;
  url: string;
  pickedAt: number;
}

/* ------------------------------------------------------------------ */
/* Health + healing                                                     */
/* ------------------------------------------------------------------ */

export type SelectorStatus = 'ok' | 'missing' | 'ambiguous';

export interface HealRequestItem {
  selector: string;
  fingerprint?: ElementFingerprint;
}

export interface HealCandidate {
  selector: string;
  /** 0..1 similarity score. */
  score: number;
  fingerprint: ElementFingerprint;
}

export interface HealOutcome {
  selector: string;
  status: SelectorStatus;
  matchCount: number;
  /** Replacement selector when a high-confidence candidate was found. */
  healedTo?: string;
  candidates: HealCandidate[];
}

export interface HealReport {
  site: SiteKey;
  url: string;
  checkedAt: number;
  outcomes: HealOutcome[];
}

export interface PageContext {
  url: string;
  site: SiteKey | null;
  title: string;
  /** Number of ReStyle style tags currently injected. */
  injectedStyleIds: string[];
  stylesEnabled: boolean;
}

/* ------------------------------------------------------------------ */
/* Message protocol                                                     */
/* ------------------------------------------------------------------ */

/** Messages understood by the content script (sent to a tab). */
export type ContentMessage =
  | { kind: 'restyle:ping' }
  | { kind: 'restyle:apply-site-style' }
  | { kind: 'restyle:clear-site-style' }
  | { kind: 'restyle:start-picker' }
  | { kind: 'restyle:stop-picker' }
  | { kind: 'restyle:toggle-picker' }
  | { kind: 'restyle:get-page-context' }
  | { kind: 'restyle:check-health'; selectors: string[] }
  | { kind: 'restyle:heal'; items: HealRequestItem[] };

/** Messages understood by the service worker (sent via runtime). */
export type BackgroundMessage =
  | { kind: 'restyle:forward-to-tab'; tabId: number; message: ContentMessage }
  | { kind: 'restyle:get-tab-site'; tabId: number }
  | { kind: 'restyle:set-site-enabled'; site: SiteKey; enabled: boolean }
  | { kind: 'restyle:ensure-content-script'; tabId: number };

/** Broadcast by the content script after a picker selection (popup may listen). */
export interface PickerResultBroadcast {
  kind: 'restyle:picker-result';
  selection: PersistedSelection;
}

export type ExtensionMessage = ContentMessage | BackgroundMessage | PickerResultBroadcast;

export type MessageResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export const ok = <T>(data: T): MessageResponse<T> => ({ ok: true, data });
export const err = (error: string): MessageResponse<never> => ({ ok: false, error });

export function isMessageResponse(value: unknown): value is MessageResponse<unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return v['ok'] === true || v['ok'] === false;
}

export function assertNever(value: never, what: string): Error {
  return new Error(`Unhandled ${what}: ${JSON.stringify(value)}`);
}
