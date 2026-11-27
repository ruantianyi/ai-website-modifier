/**
 * ReStyle AI — don't-break-the-site check.
 *
 * Static analysis of generated CSS/JS against the page's critical elements
 * (login, checkout, media players, …). Produces a risk report, warns, and
 * auto-fixes what it safely can (e.g. strips hiding declarations targeting
 * critical selectors). Dangerous JS is blocked, not repaired.
 */

import { parseCssRules } from './cssSafety';

export type RiskLevel = 'safe' | 'caution' | 'dangerous';
export type CriticalCategory = 'auth' | 'commerce' | 'media' | 'consent' | 'interactive';

export interface CriticalPattern {
  category: CriticalCategory;
  label: string;
  /** Selector fragments matched case-insensitively against page selectors. */
  matchers: RegExp[];
  description: string;
}

export interface SiteFinding {
  category: CriticalCategory;
  /** Page selector that is at risk. */
  selector: string;
  /** The generated CSS rule or JS snippet responsible. */
  source: string;
  impact: string;
  severity: RiskLevel;
  autofixed?: boolean;
}

export interface RiskReport {
  level: RiskLevel;
  findings: SiteFinding[];
  /** Human-readable one-liners for the review UI. */
  warnings: string[];
  autofixApplied: boolean;
  summary: string;
}

export interface CheckInput {
  css?: string;
  js?: string;
  /** Selectors known to exist on the page (from the DOM snapshot). */
  presentSelectors: string[];
}

export interface CheckOutput {
  report: RiskReport;
  fixedCss: string;
  fixedJs: string;
  /** True when dangerous JS was found and neutralized (fixedJs emptied). */
  blocked: boolean;
}

/* ------------------------------------------------------------------ */
/* Critical element patterns                                             */
/* ------------------------------------------------------------------ */

export const CRITICAL_PATTERNS: CriticalPattern[] = [
  {
    category: 'auth',
    label: 'Login / signup',
    matchers: [
      /login/i, /sign-?in/i, /sign-?up/i, /register/i, /password/i,
      /auth/i, /credential/i, /otp/i, /two-?factor/i, /2fa/i,
    ],
    description: 'Login, signup, password, and 2FA elements.',
  },
  {
    category: 'commerce',
    label: 'Cart / checkout / payment',
    matchers: [
      /check-?out/i, /\bcart\b/i, /payment/i, /pay-?now/i, /add-to-cart/i,
      /buy-?now/i, /order/i, /billing/i, /credit-?card/i, /\bcvv\b/i,
    ],
    description: 'Cart, checkout, order, and payment elements.',
  },
  {
    category: 'media',
    label: 'Video / audio players',
    matchers: [
      /^video$/i, /^audio$/i, /video-?player/i, /audio-?player/i,
      /youtube|vimeo|jwplayer|videojs/i, /\.player\b/i, /media-?controls/i,
    ],
    description: 'Video, audio, and embedded players.',
  },
  {
    category: 'consent',
    label: 'Consent / cookie dialogs',
    matchers: [/cookie/i, /consent/i, /gdpr/i, /privacy-?notice/i, /opt-?in/i],
    description: 'Cookie and consent dialogs (hiding them can violate policy).',
  },
  {
    category: 'interactive',
    label: 'Core interactive elements',
    matchers: [/^form$/i, /^button$/i, /^input$/i, /^select$/i, /^textarea$/i, /^a$/i],
    description: 'Bare interactive tags — broad rules here break clicks/typing.',
  },
];

export interface CriticalHit {
  pattern: CriticalPattern;
  selector: string;
}

/** Which present selectors are critical, and why. */
export function findCriticalOnPage(presentSelectors: string[]): CriticalHit[] {
  const hits: CriticalHit[] = [];
  for (const sel of presentSelectors) {
    for (const pattern of CRITICAL_PATTERNS) {
      if (pattern.matchers.some((re) => re.test(sel))) {
        hits.push({ pattern, selector: sel });
        break;
      }
    }
  }
  return hits;
}

/* ------------------------------------------------------------------ */
/* CSS risk analysis                                                     */
/* ------------------------------------------------------------------ */

/** Declaration-level breakage vectors: [pattern, impact]. */
const CSS_HIDING_VECTORS: Array<{ re: RegExp; impact: string }> = [
  { re: /display\s*:\s*none/i, impact: 'removes the element from layout' },
  { re: /visibility\s*:\s*(hidden|collapse)/i, impact: 'makes the element invisible' },
  { re: /opacity\s*:\s*0(?!\d)/i, impact: 'makes the element fully transparent' },
  { re: /pointer-events\s*:\s*none/i, impact: 'makes the element unclickable' },
  { re: /(width|height)\s*:\s*0(px)?\s*(;|!|$)/i, impact: 'collapses the element to zero size' },
  { re: /transform\s*:[^;]*scale\(\s*0/i, impact: 'scales the element to zero' },
  { re: /clip-path\s*:\s*inset\(\s*100%/i, impact: 'clips the element away entirely' },
  { re: /(left|top)\s*:\s*-9999/i, impact: 'moves the element off-screen' },
];

const OVERLAY_HINTS = [
  /position\s*:\s*fixed/i,
  /inset\s*:\s*0/i,
  /z-index\s*:\s*(9999|\d{5,})/i,
];

/** Broad selectors that match far more than intended. */
const BROAD_SELECTORS = ['*', 'div', 'span', 'form', 'input', 'button', 'a', 'video', 'img', 'body *'];

function normalizeSelector(sel: string): string {
  return sel.trim().toLowerCase();
}

/**
 * Does a CSS rule selector plausibly target a critical page selector?
 * Matches on substring overlap, shared id/class tokens, or broad selectors.
 */
export function selectorTargetsCritical(ruleSelector: string, criticalSelector: string): boolean {
  const rule = normalizeSelector(ruleSelector);
  const crit = normalizeSelector(criticalSelector);
  if (!rule || !crit) return false;
  if (rule === crit || rule.includes(crit) || crit.includes(rule)) return true;
  const tokens = (s: string): string[] =>
    s.split(/[^a-z0-9_-]+/i).filter((t) => t.length >= 3);
  const ruleTokens = new Set(tokens(rule));
  const critTokens = tokens(crit).filter((t) => !['form', 'input', 'button', 'div'].includes(t));
  if (critTokens.length > 0 && critTokens.every((t) => ruleTokens.has(t))) return true;
  if (BROAD_SELECTORS.includes(rule)) return true;
  return false;
}

export function analyzeCssRisk(css: string, presentSelectors: string[]): SiteFinding[] {
  const findings: SiteFinding[] = [];
  const critical = findCriticalOnPage(presentSelectors);
  if (!css.trim() || critical.length === 0) return findings;

  for (const rule of parseCssRules(css)) {
    if (rule.atRule && /^@(import|charset|namespace|font-face)/i.test(rule.prelude)) continue;
    const bodies: Array<{ selector: string; body: string }> =
      rule.atRule && rule.body
        ? parseCssRules(rule.body)
            .filter((r) => !r.atRule)
            .map((r) => ({ selector: r.prelude, body: r.body }))
        : [{ selector: rule.prelude, body: rule.body }];

    for (const { selector, body } of bodies) {
      const hit = critical.find((c) => selectorTargetsCritical(selector, c.selector));
      if (!hit) continue;
      for (const vector of CSS_HIDING_VECTORS) {
        if (vector.re.test(body)) {
          findings.push({
            category: hit.pattern.category,
            selector: hit.selector,
            source: `${selector} { … }`,
            impact: `Rule ${vector.impact} (${hit.pattern.label} "${hit.selector}").`,
            severity: 'dangerous',
          });
          break; // one finding per rule is enough
        }
      }
      const overlayHits = OVERLAY_HINTS.filter((re) => re.test(body)).length;
      if (overlayHits >= 2 && !/opacity\s*:\s*0/i.test(body)) {
        findings.push({
          category: hit.pattern.category,
          selector: hit.selector,
          source: `${selector} { … }`,
          impact: `Rule looks like a fullscreen overlay over ${hit.pattern.label} "${hit.selector}".`,
          severity: 'caution',
        });
      }
    }
  }
  return findings;
}

/* ------------------------------------------------------------------ */
/* JS risk analysis                                                      */
/* ------------------------------------------------------------------ */

interface JsVector {
  re: RegExp;
  impact: string;
  severity: RiskLevel;
  /** When true, the whole snippet is blocked rather than warned about. */
  block: boolean;
}

const JS_VECTORS: JsVector[] = [
  { re: /\beval\s*\(/, impact: 'eval() executes arbitrary code.', severity: 'dangerous', block: true },
  { re: /new\s+Function\s*\(/, impact: 'new Function() executes arbitrary code.', severity: 'dangerous', block: true },
  { re: /\.submit\s*\(/, impact: 'Programmatic form submission can trigger unwanted logins/orders.', severity: 'dangerous', block: true },
  { re: /\.click\s*\(\s*\)/, impact: 'Programmatic .click() can trigger unwanted purchases or logins.', severity: 'dangerous', block: true },
  {
    re: /password|credit-?card|card-?number|\bcvv\b/i,
    impact: 'Touches credential/payment fields.',
    severity: 'dangerous',
    block: true,
  },
  {
    re: /document\.cookie|localStorage|sessionStorage/i,
    impact: 'Reads or writes cookies/storage (session theft risk).',
    severity: 'dangerous',
    block: true,
  },
  {
    re: /fetch\s*\(|XMLHttpRequest|WebSocket\s*\(|navigator\.sendBeacon/i,
    impact: 'Network call — possible data exfiltration.',
    severity: 'dangerous',
    block: true,
  },
  {
    re: /location\s*(\.\w+\s*=|=)|location\.(assign|replace)\s*\(/i,
    impact: 'Navigates the page away.',
    severity: 'dangerous',
    block: true,
  },
  { re: /document\.write|document\.writeln/i, impact: 'document.write wipes the page.', severity: 'dangerous', block: true },
  {
    re: /innerHTML\s*=\s*[^;]*(fetch|response|location|data:|http)/i,
    impact: 'Injects remote/untrusted HTML.',
    severity: 'dangerous',
    block: true,
  },
  {
    re: /innerHTML|outerHTML/i,
    impact: 'Rewrites element HTML — may detach event listeners on critical forms.',
    severity: 'caution',
    block: false,
  },
  {
    re: /\.(remove|replaceWith|replaceChildren)\s*\(/,
    impact: 'Removes page elements — may delete critical forms or players.',
    severity: 'caution',
    block: false,
  },
  {
    re: /video|audio/i,
    impact: 'Touches media elements — may interrupt playback.',
    severity: 'caution',
    block: false,
  },
];

export function analyzeJsRisk(js: string): SiteFinding[] {
  const findings: SiteFinding[] = [];
  if (!js.trim()) return findings;
  for (const vector of JS_VECTORS) {
    if (!vector.re.test(js)) continue;
    const m = vector.re.exec(js);
    findings.push({
      category: /video|audio/i.test(js.slice(Math.max(0, (m?.index ?? 0) - 40), (m?.index ?? 0) + 40))
        ? 'media'
        : 'interactive',
      selector: '(page script)',
      source: js.length > 160 ? js.slice(0, 157) + '…' : js,
      impact: vector.impact,
      severity: vector.severity,
    });
  }
  return findings;
}

/* ------------------------------------------------------------------ */
/* Report + autofix                                                      */
/* ------------------------------------------------------------------ */

export function computeRiskLevel(findings: SiteFinding[]): RiskLevel {
  if (findings.some((f) => f.severity === 'dangerous')) return 'dangerous';
  if (findings.some((f) => f.severity === 'caution')) return 'caution';
  return 'safe';
}

export function summarizeReport(report: RiskReport): string {
  if (report.level === 'safe') return 'No risks detected — safe to apply.';
  const n = report.findings.length;
  const what = n === 1 ? '1 issue' : `${n} issues`;
  const fix = report.autofixApplied ? ' Auto-fix applied.' : '';
  return report.level === 'dangerous'
    ? `Dangerous: ${what} could break the site.${fix}`
    : `Caution: ${what} needs review.${fix}`;
}

/**
 * Strip hiding declarations from rules that target critical selectors,
 * leaving a comment trail. Returns the repaired CSS + applied fix notes.
 */
export function autofixCss(css: string, findings: SiteFinding[]): { css: string; applied: string[] } {
  const applied: string[] = [];
  if (!css.trim()) return { css, applied };
  const dangerousSources = new Set(
    findings.filter((f) => f.severity === 'dangerous').map((f) => f.source),
  );
  if (dangerousSources.size === 0) return { css, applied };

  const out: string[] = [];
  for (const rule of parseCssRules(css)) {
    const key = `${rule.prelude} { … }`;
    if (rule.atRule || !dangerousSources.has(key)) {
      out.push(rule.body ? `${rule.prelude} {${rule.body}}` : `${rule.prelude};`);
      continue;
    }
    const kept: string[] = [];
    for (const part of rule.body.split(';')) {
      const decl = part.trim();
      if (!decl) continue;
      const hit = CSS_HIDING_VECTORS.find((v) => v.re.test(decl + ';'));
      if (hit) {
        applied.push(`Removed "${decl}" from "${rule.prelude}" (${hit.impact}).`);
        continue;
      }
      kept.push(decl);
    }
    if (kept.length === 0) {
      applied.push(`Dropped emptied rule "${rule.prelude}".`);
      continue;
    }
    out.push(
      `${rule.prelude} { /* ReStyle autofix: hiding declarations removed */ ${kept.join('; ')}; }`,
    );
  }
  return { css: out.join('\n\n'), applied };
}

/**
 * Full gate: analyze CSS + JS, warn, autofix CSS, block dangerous JS.
 * `fixedJs` is '' when blocked (caller must not inject it).
 */
export function checkAndFix(input: CheckInput): CheckOutput {
  const css = input.css ?? '';
  const js = input.js ?? '';
  const cssFindings = analyzeCssRisk(css, input.presentSelectors);
  const jsFindings = analyzeJsRisk(js);

  const { css: fixedCss, applied } = autofixCss(css, cssFindings);
  for (const f of cssFindings) {
    if (f.severity === 'dangerous') f.autofixed = applied.length > 0;
  }

  const blocked = jsFindings.some(
    (f) => f.severity === 'dangerous' && JS_VECTORS.some((v) => v.block && f.impact === v.impact),
  );

  const findings = [...cssFindings, ...jsFindings];
  const level = blocked ? 'dangerous' : computeRiskLevel(findings);
  const warnings = findings.map(
    (f) => `[${f.severity.toUpperCase()}] ${f.impact}${f.autofixed ? ' (auto-fixed)' : ''}`,
  );
  if (blocked) {
    warnings.push('[BLOCKED] Dangerous JS was neutralized and will not be injected.');
  }
  for (const a of applied) warnings.push(`[AUTOFIX] ${a}`);

  const report: RiskReport = {
    level,
    findings,
    warnings,
    autofixApplied: applied.length > 0,
    summary: '',
  };
  report.summary = summarizeReport(report);

  return { report, fixedCss, fixedJs: blocked ? '' : js, blocked };
}
