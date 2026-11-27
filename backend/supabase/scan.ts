/**
 * ReStyle AI — publish-time stylesheet scan.
 *
 * Sharing rule: CSS-ONLY is shared. JavaScript a user writes is private-only
 * and must never leave the device. This scan runs before every publish /
 * update that touches `css` (backend client + dashboard share this module)
 * and rejects anything that is not a plain stylesheet.
 *
 * It is a defense-in-depth allowlist-ish check, not a full CSS parser:
 *  - strips comments, then rejects HTML/script tags, JS URLs/handlers,
 *    IE `expression()`, `@import` of non-CSS, `@charset`-smuggling, and
 *    obvious JS syntax (function bodies, `=>`, `;{` code patterns are NOT
 *    flagged — plain declarations are fine).
 *  - enforces a sane size cap matching the DB constraint.
 *
 * Returns `{ ok: true }` or `{ ok: false, reasons }`.
 */

export interface ScanResult {
  ok: boolean;
  reasons: string[];
}

export const MAX_CSS_BYTES = 200_000;

const RULES: { test: RegExp; reason: string }[] = [
  { test: /<\s*script/i, reason: 'contains <script> tag' },
  { test: /<\s*style/i, reason: 'contains <style> tag (paste raw CSS only)' },
  { test: /<\s*iframe/i, reason: 'contains <iframe> tag' },
  { test: /<\s*link/i, reason: 'contains <link> tag' },
  { test: /<\s*meta/i, reason: 'contains <meta> tag' },
  {
    test: /javascript\s*:/i,
    reason: 'contains javascript: URL (JS is private-only, never shared)',
  },
  {
    test: /\bexpression\s*\(/i,
    reason: 'contains expression() (dynamic code is not allowed)',
  },
  {
    test: /vbscript\s*:/i,
    reason: 'contains vbscript: URL',
  },
  {
    test: /\bon\w+\s*=/i,
    reason: 'contains an HTML event handler attribute (on*)',
  },
  {
    test: /-moz-binding\s*:/i,
    reason: 'contains -moz-binding (binds external code)',
  },
  {
    test: /behavior\s*:\s*url\s*\(/i,
    reason: 'contains behavior:url() (binds external code)',
  },
  {
    test: /@import\s+(?!url\(\s*["']?[^"')]*\.css["']?\s*\)|["'][^"']*\.css["'])/i,
    reason: '@import must reference a .css file only',
  },
];

const JS_PATTERNS: { test: RegExp; reason: string }[] = [
  { test: /\bfunction\s+[A-Za-z_$][\w$]*\s*\(/, reason: 'looks like JavaScript (function declaration)' },
  { test: /=>/, reason: 'looks like JavaScript (arrow function)' },
  { test: /\b(const|let|var)\s+[A-Za-z_$]/, reason: 'looks like JavaScript (variable declaration)' },
  { test: /\b(document|window|chrome|browser)\s*\./, reason: 'looks like JavaScript (DOM/browser API)' },
  { test: /\brequire\s*\(/, reason: 'looks like JavaScript (require())' },
  { test: /(?<!@)\bimport\s+[\w${*]/, reason: 'looks like JavaScript (import statement)' },
  { test: /\bconsole\s*\./, reason: 'looks like JavaScript (console.*)' },
  { test: /;\s*(if|for|while|switch)\s*\(/, reason: 'looks like JavaScript (control flow)' },
];

export function stripCssComments(css: string): string {
  // Remove /* ... */ comments (non-nested, per CSS spec).
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

export function scanCssForPublish(css: string): ScanResult {
  const reasons: string[] = [];

  if (typeof css !== 'string' || !css.trim()) {
    return { ok: false, reasons: ['stylesheet is empty'] };
  }
  if (css.length > MAX_CSS_BYTES) {
    reasons.push(`stylesheet exceeds ${MAX_CSS_BYTES} characters`);
  }

  const clean = stripCssComments(css);

  // Unclosed comment = smuggling attempt (rest of file hidden from scanners).
  if (/\/\*/.test(clean)) {
    reasons.push('contains an unclosed comment');
  }

  for (const rule of RULES) {
    if (rule.test.test(clean)) reasons.push(rule.reason);
  }

  // data: URLs are allowed only for images/fonts, never text/html.
  const dataUrls = clean.match(/url\(\s*["']?data:[^)"']+/gi) ?? [];
  for (const u of dataUrls) {
    if (!/^url\(\s*["']?data:(image|font|application\/font)/i.test(u)) {
      reasons.push('data: URL must be an image or font');
      break;
    }
  }

  // Balance check: wildly unbalanced braces suggest pasted JS/code.
  const open = (clean.match(/\{/g) ?? []).length;
  const close = (clean.match(/\}/g) ?? []).length;
  if (open === 0) {
    reasons.push('no CSS rules found (expected selector { ... } blocks)');
  } else if (Math.abs(open - close) > 2) {
    reasons.push('unbalanced braces — is this valid CSS?');
  }

  // Always run JS heuristics: every pattern above is impossible in valid
  // CSS (function declarations, arrows, DOM APIs, ...), so a balanced
  // `function f() { ... }` paste is still caught. One verdict is enough.
  for (const rule of JS_PATTERNS) {
    if (rule.test.test(clean)) {
      reasons.push(rule.reason);
      break;
    }
  }

  return { ok: reasons.length === 0, reasons };
}
