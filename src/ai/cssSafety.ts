/**
 * ReStyle AI — CSS sanitizer.
 *
 * Dependency-free scan + clean of model-generated CSS before it is injected:
 *  - rejects outright-malicious input (style breakouts, script tags, JS URLs)
 *  - blocks @import / url() to unknown hosts and known tracking hosts
 *  - strips legacy dynamic-CSS vectors (expression(), behavior:, -moz-binding)
 *  - reports every removal so the UI can show what was neutralized
 */

export type CssSeverity = 'info' | 'warn' | 'blocked';

export interface CssWarning {
  reason: string;
  severity: CssSeverity;
  /** The selector or at-rule the issue was found in, when known. */
  rule?: string;
  /** The offending declaration or URL snippet (truncated). */
  evidence?: string;
}

export interface SanitizeOptions {
  /** Extra hosts allowed in @import / url() beyond the built-ins. */
  allowedImportHosts?: string[];
  /** How to treat non-tracker third-party http(s) URLs. Default: 'warn'. */
  externalUrls?: 'allow' | 'warn' | 'block';
  /** Allow data:image/* URLs (inline images). Default: true. */
  allowDataImages?: boolean;
  /** Reject stylesheets larger than this. Default: 100_000 chars. */
  maxBytes?: number;
  /** When true, also drop `position: fixed/absolute` full-viewport overlays. */
  blockOverlays?: boolean;
}

export interface SanitizeResult {
  css: string;
  warnings: CssWarning[];
  /** Short machine-readable codes for everything removed/blocked. */
  blocked: string[];
  modified: boolean;
  /** False only when the input was rejected wholesale (see `rejected`). */
  ok: boolean;
  rejected?: string;
}

export class CssSafetyError extends Error {
  readonly reasons: string[];
  constructor(message: string, reasons: string[]) {
    super(message);
    this.name = 'CssSafetyError';
    this.reasons = reasons;
  }
}

/** Hosts always allowed in @import / @font-face / url(). */
export const BUILTIN_SAFE_HOSTS = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
] as const;

/** Known analytics / tracking hosts — always blocked in CSS URLs. */
export const TRACKER_HOSTS = [
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  'doubleclick.net',
  'facebook.net',
  'facebook.com',
  'hotjar.com',
  'mixpanel.com',
  'segment.io',
  'segment.com',
  'amplitude.com',
  'fullstory.com',
  'newrelic.com',
  'nr-data.net',
  'matomo.',
  'plausible.io',
  'pixel.',
] as const;

const MAX_BYTES_DEFAULT = 100_000;

/** Unconditionally fatal: style-context escape or script injection. */
const FATAL_PATTERNS: Array<{ re: RegExp; code: string; reason: string }> = [
  { re: /<\/\s*style/i, code: 'style-breakout', reason: 'Closing </style> tag inside CSS.' },
  { re: /<\s*script/i, code: 'script-tag', reason: 'Script tag inside CSS.' },
  { re: /javascript\s*:/i, code: 'javascript-url', reason: 'javascript: URL.' },
  { re: /vbscript\s*:/i, code: 'vbscript-url', reason: 'vbscript: URL.' },
  { re: /data\s*:\s*text\/html/i, code: 'html-data-url', reason: 'data:text/html URL.' },
];

/** Per-declaration vectors: the declaration is dropped, the rest survives. */
const DECLARATION_VECTORS: Array<{ re: RegExp; code: string; reason: string }> = [
  { re: /expression\s*\(/i, code: 'css-expression', reason: 'IE expression() runs script.' },
  { re: /-moz-binding/i, code: 'moz-binding', reason: '-moz-binding loads remote XBL.' },
  { re: /behavior\s*:/i, code: 'css-behavior', reason: 'IE behavior: loads remote HTC script.' },
];

export function isTrackerUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return TRACKER_HOSTS.some((h) => lower.includes(h.toLowerCase()));
}

function hostOf(url: string): string | undefined {
  try {
    if (/^data:/i.test(url) || /^blob:/i.test(url)) return undefined;
    if (/^\/\//.test(url)) return new URL('https:' + url).hostname.toLowerCase();
    if (/^https?:/i.test(url)) return new URL(url).hostname.toLowerCase();
    return undefined; // relative URL — same origin, safe
  } catch {
    return undefined;
  }
}

function isAllowedHost(host: string | undefined, extra: string[]): boolean {
  if (!host) return true; // relative URL
  const all = [...BUILTIN_SAFE_HOSTS.map((h) => h.toLowerCase()), ...extra.map((h) => h.toLowerCase())];
  return all.some((h) => host === h || host.endsWith('.' + h));
}

/** All raw url(...) targets in a CSS string, unquoted. */
export function extractUrls(css: string): string[] {
  const out: string[] = [];
  const re = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) out.push(m[2].trim());
  return out;
}

/* ------------------------------------------------------------------ */
/* Minimal top-level rule splitter (string/paren/comment aware)          */
/* ------------------------------------------------------------------ */

export interface CssRule {
  /** Selector or at-rule prelude, e.g. ".a, .b" or '@media (min-width: 1px)'. */
  prelude: string;
  /** Raw body between braces ('' for @import-style rules ending in ';'). */
  body: string;
  /** True for at-rules (@media, @import, @font-face, …). */
  atRule: boolean;
}

/** Split a stylesheet into top-level rules without external deps. */
export function parseCssRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  let i = 0;
  const n = css.length;
  const skipWsAndComments = (): void => {
    while (i < n) {
      if (/\s/.test(css[i])) {
        i++;
        continue;
      }
      if (css[i] === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2);
        i = end === -1 ? n : end + 2;
        continue;
      }
      break;
    }
  };
  while (i < n) {
    skipWsAndComments();
    if (i >= n) break;
    const preludeStart = i;
    let quote: string | null = null;
    let depth = 0;
    let endIdx = -1;
    let endedBy: 'brace' | 'semi' | null = null;
    for (; i < n; i++) {
      const ch = css[i];
      if (quote) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2);
        i = end === -1 ? n - 1 : end + 1;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && ch === '{') {
        endIdx = i;
        endedBy = 'brace';
        break;
      } else if (depth === 0 && ch === ';') {
        endIdx = i;
        endedBy = 'semi';
        break;
      }
    }
    if (endIdx === -1 || !endedBy) break;
    const prelude = css.slice(preludeStart, endIdx).trim();
    if (endedBy === 'semi') {
      if (prelude) rules.push({ prelude, body: '', atRule: prelude.startsWith('@') });
      i = endIdx + 1;
      continue;
    }
    // Consume balanced {...} body.
    i = endIdx + 1;
    const bodyStart = i;
    let braceDepth = 1;
    quote = null;
    for (; i < n && braceDepth > 0; i++) {
      const ch = css[i];
      if (quote) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth--;
    }
    const body = css.slice(bodyStart, Math.max(bodyStart, i - 1));
    if (prelude || body.trim()) {
      rules.push({ prelude, body, atRule: prelude.startsWith('@') });
    }
  }
  return rules;
}

/* ------------------------------------------------------------------ */
/* Sanitize                                                              */
/* ------------------------------------------------------------------ */

/** Quick reject-scan for wholesale-malicious input. Returns fatal reasons. */
export function scanFatal(css: string): string[] {
  return FATAL_PATTERNS.filter((p) => p.re.test(css)).map((p) => p.reason);
}

function short(s: string, max = 120): string {
  const oneLine = s.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? oneLine.slice(0, max - 1) + '…' : oneLine;
}

/** Balance check that ignores braces inside strings/comments. */
function bracesBalanced(css: string): boolean {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) return false;
      i = end + 1;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

export function sanitizeCSS(input: string, options: SanitizeOptions = {}): SanitizeResult {
  const warnings: CssWarning[] = [];
  const blocked: string[] = [];
  const {
    allowedImportHosts = [],
    externalUrls = 'warn',
    allowDataImages = true,
    maxBytes = MAX_BYTES_DEFAULT,
    blockOverlays = false,
  } = options;

  if (input.length > maxBytes) {
    return {
      css: '',
      warnings: [],
      blocked: ['oversize'],
      modified: true,
      ok: false,
      rejected: `Stylesheet exceeds ${maxBytes} chars (${input.length}).`,
    };
  }

  const fatal = scanFatal(input);
  if (fatal.length > 0) {
    return {
      css: '',
      warnings: fatal.map((reason) => ({ reason, severity: 'blocked' as const })),
      blocked: ['malicious-input'],
      modified: true,
      ok: false,
      rejected: `Rejected malicious CSS: ${fatal.join(' ')}`,
    };
  }

  if (!bracesBalanced(input)) {
    warnings.push({
      reason: 'Unbalanced braces — stylesheet may be truncated; kept as-is for review.',
      severity: 'warn',
    });
  }

  const kept: string[] = [];
  let modified = false;

  for (const rule of parseCssRules(input)) {
    // ---- @import: only allow-listed / relative targets ----
    if (/^@import\b/i.test(rule.prelude)) {
      const urls = extractUrls(rule.prelude);
      const quoted = /^@import\s+['"]([^'"]+)['"]/i.exec(rule.prelude);
      const target = urls[0] ?? quoted?.[1] ?? '';
      const host = hostOf(target);
      if (target && isTrackerUrl(target)) {
        blocked.push('tracker-import');
        warnings.push({
          reason: `Blocked @import to tracking host: ${short(target)}.`,
          severity: 'blocked',
          rule: '@import',
          evidence: short(target),
        });
        modified = true;
        continue;
      }
      if (target && !isAllowedHost(host, allowedImportHosts)) {
        blocked.push('unknown-import-host');
        warnings.push({
          reason: `Blocked @import from unknown host "${host ?? target}" — allow-list it to permit.`,
          severity: 'blocked',
          rule: '@import',
          evidence: short(target),
        });
        modified = true;
        continue;
      }
      kept.push(`@import ${rule.prelude.slice('@import'.length).trim()};`);
      continue;
    }

    // ---- @font-face and friends: scan body URLs ----
    if (rule.atRule && rule.body === '' && rule.prelude) {
      kept.push(`${rule.prelude};`); // @charset, @namespace — harmless
      continue;
    }

    const cleanBody = sanitizeDeclarations(rule, warnings, blocked, {
      externalUrls,
      allowDataImages,
      allowedImportHosts,
      blockOverlays,
    });
    if (cleanBody === null) {
      modified = true; // whole rule dropped
      continue;
    }
    if (cleanBody !== rule.body) modified = true;
    kept.push(rule.body === '' && !rule.atRule ? rule.prelude : `${rule.prelude} {${cleanBody}}`);
  }

  return { css: kept.join('\n\n'), warnings, blocked, modified, ok: true };
}

interface DeclOptions {
  externalUrls: 'allow' | 'warn' | 'block';
  allowDataImages: boolean;
  allowedImportHosts: string[];
  blockOverlays: boolean;
}

function sanitizeDeclarations(
  rule: CssRule,
  warnings: CssWarning[],
  blocked: string[],
  opts: DeclOptions,
): string | null {
  const decls = splitDeclarations(rule.body);
  const kept: string[] = [];
  let droppedAll = decls.length > 0;

  for (const decl of decls) {
    const trimmed = decl.trim();
    if (!trimmed) continue;
    // Nested rule inside @media/@supports — recurse.
    if (trimmed.endsWith('}') || /{\s*[^}]*}\s*$/.test(trimmed)) {
      const nested = sanitizeCSS(trimmed, {
        allowedImportHosts: opts.allowedImportHosts,
        externalUrls: opts.externalUrls,
        allowDataImages: opts.allowDataImages,
        blockOverlays: opts.blockOverlays,
      });
      warnings.push(...nested.warnings);
      blocked.push(...nested.blocked);
      if (nested.ok && nested.css.trim()) {
        kept.push(nested.css);
        droppedAll = false;
      }
      continue;
    }
    const vector = DECLARATION_VECTORS.find((v) => v.re.test(trimmed));
    if (vector) {
      blocked.push(vector.code);
      warnings.push({
        reason: `Removed declaration: ${vector.reason}`,
        severity: 'blocked',
        rule: short(rule.prelude, 80),
        evidence: short(trimmed),
      });
      continue;
    }
    const urlVerdict = checkDeclarationUrls(trimmed, rule.prelude, warnings, blocked, opts);
    if (urlVerdict === 'drop') continue;
    if (opts.blockOverlays && isOverlayDeclaration(trimmed)) {
      blocked.push('overlay');
      warnings.push({
        reason: 'Removed full-viewport overlay positioning (blockOverlays).',
        severity: 'blocked',
        rule: short(rule.prelude, 80),
        evidence: short(trimmed),
      });
      continue;
    }
    kept.push(trimmed);
    droppedAll = false;
  }

  if (droppedAll) {
    warnings.push({
      reason: 'Rule removed: every declaration was unsafe.',
      severity: 'info',
      rule: short(rule.prelude, 80),
    });
    return null;
  }
  return kept.length ? ' ' + kept.join('; ') + (kept.length ? '; ' : '') : ' ';
}

/** Split a rule body on top-level ';' (string/paren aware). */
function splitDeclarations(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      out.push(body.slice(start, i));
      start = i + 1;
    }
  }
  const tail = body.slice(start);
  if (tail.trim()) out.push(tail);
  return out;
}

function checkDeclarationUrls(
  decl: string,
  prelude: string,
  warnings: CssWarning[],
  blocked: string[],
  opts: DeclOptions,
): 'keep' | 'drop' {
  for (const url of extractUrls(decl)) {
    if (/^data:/i.test(url)) {
      if (/^data:image\//i.test(url)) {
        if (!opts.allowDataImages) {
          blocked.push('data-image');
          warnings.push({
            reason: 'Removed data:image URL (allowDataImages=false).',
            severity: 'blocked',
            rule: short(prelude, 80),
            evidence: short(url),
          });
          return 'drop';
        }
        continue;
      }
      // Non-image data: URLs (fonts bundled as data: are ok-ish but noisy).
      if (!/^data:font\//i.test(url) && !/^data:application\/font/i.test(url)) {
        blocked.push('data-url');
        warnings.push({
          reason: `Removed non-image data: URL (${short(url.split(',')[0])}).`,
          severity: 'blocked',
          rule: short(prelude, 80),
          evidence: short(url),
        });
        return 'drop';
      }
      continue;
    }
    if (isTrackerUrl(url)) {
      blocked.push('tracking-pixel');
      warnings.push({
        reason: `Removed URL to tracking host: ${short(url)}.`,
        severity: 'blocked',
        rule: short(prelude, 80),
        evidence: short(url),
      });
      return 'drop';
    }
    const host = hostOf(url);
    if (host && !isAllowedHost(host, opts.allowedImportHosts)) {
      if (opts.externalUrls === 'block') {
        blocked.push('external-url');
        warnings.push({
          reason: `Removed third-party URL "${host}" (externalUrls=block).`,
          severity: 'blocked',
          rule: short(prelude, 80),
          evidence: short(url),
        });
        return 'drop';
      }
      if (opts.externalUrls === 'warn') {
        warnings.push({
          reason: `Third-party URL "${host}" kept — verify you trust it.`,
          severity: 'warn',
          rule: short(prelude, 80),
          evidence: short(url),
        });
      }
    }
  }
  return 'keep';
}

function isOverlayDeclaration(_decl: string): boolean {
  // Overlay detection needs the full rule context; handled per-rule in
  // siteSafety.ts. Conservatively never triggers here.
  return false;
}

/**
 * Strict gate: throws CssSafetyError when anything was blocked or the input
 * was rejected. Use before injecting model CSS into a live page.
 */
export function assertSafeCSS(css: string, options: SanitizeOptions = {}): string {
  const result = sanitizeCSS(css, options);
  if (!result.ok) {
    throw new CssSafetyError(result.rejected ?? 'CSS rejected.', result.blocked);
  }
  if (result.blocked.length > 0) {
    const reasons = result.warnings
      .filter((w) => w.severity === 'blocked')
      .map((w) => w.reason);
    throw new CssSafetyError(
      `CSS contained ${result.blocked.length} blocked item(s): ${reasons.join(' ')}`,
      result.blocked,
    );
  }
  return result.css;
}
