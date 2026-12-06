/**
 * AI Website Modifier — model JSON output parsing + repair.
 *
 * Small and cloud models alike return malformed JSON: fenced blocks with
 * prose around them, trailing commas, literal newlines inside strings,
 * smart quotes, or truncated tails. This module repairs all of that with
 * pure string surgery plus `JSON.parse` — MV3-safe, no eval, no Function.
 */

import { MAX_CSS_LEN, MAX_JS_LEN } from './promptBuilder';

/** Raw shape the model is asked to produce (`riskFlags` is an accepted alias). */
export interface FixJson {
  css: string;
  js?: string;
  explanation?: string;
  warnings?: string[];
  riskFlags?: string[];
}

export interface ParsedFix {
  css: string;
  js?: string;
  explanation: string;
  warnings: string[];
  riskFlags: string[];
  /** Human-readable list of repairs that were applied. */
  repairs: string[];
}

export class FixJsonError extends Error {
  readonly raw: string;
  readonly repairs: string[];
  constructor(message: string, raw: string, repairs: string[]) {
    super(message);
    this.name = 'FixJsonError';
    this.raw = raw;
    this.repairs = repairs;
  }
}

const MAX_EXPLANATION_LEN = 2000;
const MAX_FLAG_LEN = 500;
const MAX_FLAGS = 50;

/**
 * JSON.parse can never legitimately return undefined (it is not valid JSON),
 * so undefined is a safe "parse failed" sentinel.
 */
function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Return the first balanced `{ ... }` object in `s` (string-aware, so CSS
 * braces inside the "css" value don't count), or null when none closes.
 * Tiny models often emit a valid object followed by an echo, a second
 * object, or trailing prose — `extractJsonCandidate` keeps all of that
 * (first `{` to last `}`), which strict JSON.parse rejects.
 */
export function firstBalancedObject(s: string): string | null {
  const start = s.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Extract the JSON candidate: prefer a fenced ```json block, then slice to
 * the outermost `{ ... }` to drop leading/trailing prose.
 */
export function extractJsonCandidate(text: string): { candidate: string; repairs: string[] } {
  const repairs: string[] = [];
  let s = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fenced && fenced[1].trim()) {
    s = fenced[1].trim();
    repairs.push('extracted fenced code block');
  }
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first !== -1 && last !== -1 && last > first) {
    if (first > 0 || last < s.length - 1) {
      s = s.slice(first, last + 1);
      repairs.push('stripped prose around JSON object');
    }
  }
  return { candidate: s, repairs };
}

function normalizeQuotes(s: string): string {
  return s.replace(/[“”„]/g, '"').replace(/[‘’‚‛]/g, "'");
}

/** Drop `,}` / `,]` trailing commas, string-aware (CSS content is untouched). */
function removeTrailingCommas(s: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === '}' || s[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

const VALID_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't', 'u']);

/**
 * Escape literal control characters inside strings (models emit real
 * newlines/tabs in the "css" value) and neutralize invalid `\x` escapes by
 * escaping the backslash. Content outside strings is copied verbatim.
 */
function escapeStringControls(s: string): string {
  let out = '';
  let inString = false;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (!inString) {
      out += ch;
      if (ch === '"') inString = true;
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = s[i + 1];
      if (next === undefined) {
        out += '\\\\';
        i++;
        continue;
      }
      if (VALID_ESCAPES.has(next)) {
        out += ch + next;
      } else {
        out += '\\\\' + next;
      }
      i += 2;
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      i++;
      continue;
    }
    if (ch === '\n') {
      out += '\\n';
      i++;
      continue;
    }
    if (ch === '\r') {
      i++;
      continue;
    }
    if (ch === '\t') {
      out += '\\t';
      i++;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 0x20) {
      out += '\\u' + code.toString(16).padStart(4, '0');
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Close an unterminated string, drop dangling `,`/`:` tails, balance closers. */
function closeWithStack(s: string): string {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const ch of s) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') stack.pop();
  }
  let out = inString ? s + '"' : s;
  out = out.replace(/[,:\s]+$/, '');
  while (stack.length > 0) out += stack.pop();
  return out;
}

/** Index of the last comma at root-object depth (outside strings), or -1. */
function lastTopLevelComma(s: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let last = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 1) last = i;
  }
  return last;
}

/**
 * Progressively repair model output, returning after the first stage that
 * parses. Stages: extract → smart quotes → trailing commas → string
 * escapes → truncation close (with incomplete-tail drops).
 */
export function repairJsonText(text: string): { text: string; repairs: string[] } {
  const { candidate, repairs } = extractJsonCandidate(text);
  let s = candidate;
  if (tryParseJson(s) !== undefined) return { text: s, repairs };

  // Valid object with trailing junk (echo, second object, prose): keep the
  // first balanced object, running the light repair stages on the truncated
  // form too — tiny models emit fixable string escapes (literal newlines)
  // inside the object AND trailing junk after it, and neither variant
  // parses without the other half of the treatment.
  const balanced = firstBalancedObject(s);
  if (balanced !== null && balanced !== s) {
    // Stage notes accumulate locally: pushing into the shared array before
    // knowing this variant parses would duplicate/mislead on fallthrough.
    const altRepairs: string[] = [];
    let alt = balanced;
    const dequotedAlt = normalizeQuotes(alt);
    if (dequotedAlt !== alt) {
      altRepairs.push('normalized smart quotes');
      alt = dequotedAlt;
    }
    const uncommaAlt = removeTrailingCommas(alt);
    if (uncommaAlt !== alt) {
      altRepairs.push('removed trailing commas');
      alt = uncommaAlt;
    }
    const escapedAlt = escapeStringControls(alt);
    if (escapedAlt !== alt) {
      altRepairs.push('escaped control characters inside strings');
      alt = escapedAlt;
    }
    if (tryParseJson(alt) !== undefined) {
      return {
        text: alt,
        repairs: [...repairs, ...altRepairs, 'truncated trailing content after JSON object'],
      };
    }
  }

  const dequoted = normalizeQuotes(s);
  if (dequoted !== s) {
    repairs.push('normalized smart quotes');
    s = dequoted;
    if (tryParseJson(s) !== undefined) return { text: s, repairs };
  }

  const uncomma = removeTrailingCommas(s);
  if (uncomma !== s) {
    repairs.push('removed trailing commas');
    s = uncomma;
    if (tryParseJson(s) !== undefined) return { text: s, repairs };
  }

  const escaped = escapeStringControls(s);
  if (escaped !== s) {
    repairs.push('escaped control characters inside strings');
    s = escaped;
    if (tryParseJson(s) !== undefined) return { text: s, repairs };
  }

  let attempt = s;
  for (let round = 0; round < 4; round++) {
    const closed = closeWithStack(attempt);
    if (tryParseJson(closed) !== undefined) {
      repairs.push(round === 0 ? 'closed truncated JSON' : 'dropped incomplete tail + closed JSON');
      return { text: closed, repairs };
    }
    const cut = lastTopLevelComma(attempt);
    if (cut === -1) break;
    attempt = attempt.slice(0, cut);
  }
  return { text: s, repairs };
}

function asFlagArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((flag) => flag.slice(0, MAX_FLAG_LEN))
    .slice(0, MAX_FLAGS);
}

/**
 * Parse + validate model output into a ParsedFix. Throws FixJsonError on any
 * shape or size violation so callers can retry or fall back.
 */
export function parseFixJson(text: string): ParsedFix {
  const { text: repaired, repairs } = repairJsonText(text);
  let json: unknown;
  try {
    json = JSON.parse(repaired) as unknown;
  } catch (err) {
    throw new FixJsonError(`Model output is not valid JSON (${String(err)}).`, text, repairs);
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new FixJsonError('Model JSON must be an object with a "css" field.', text, repairs);
  }
  const obj = json as Record<string, unknown>;

  const cssRaw: unknown = obj['css'];
  if (typeof cssRaw !== 'string') {
    throw new FixJsonError('Model JSON is missing the required string field "css".', text, repairs);
  }
  if (!cssRaw.trim()) {
    // Empty CSS with trailing raw rules is the classic tiny-model hedge:
    // reject so parseLocalFix falls through to the raw-CSS extractor
    // instead of shipping an empty fix with a clean parse.
    throw new FixJsonError('Model JSON has an empty "css" field.', text, repairs);
  }
  if (cssRaw.length > MAX_CSS_LEN) {
    throw new FixJsonError(`Field "css" exceeds ${MAX_CSS_LEN} chars.`, text, repairs);
  }

  const jsRaw: unknown = obj['js'];
  if (jsRaw !== undefined && typeof jsRaw !== 'string') {
    throw new FixJsonError('Field "js" must be a string when present.', text, repairs);
  }
  const jsStr = typeof jsRaw === 'string' ? jsRaw : '';
  if (jsStr.length > MAX_JS_LEN) {
    throw new FixJsonError(`Field "js" exceeds ${MAX_JS_LEN} chars.`, text, repairs);
  }

  const explanationRaw: unknown = obj['explanation'];
  const explanation =
    typeof explanationRaw === 'string' ? explanationRaw.slice(0, MAX_EXPLANATION_LEN) : '';

  return {
    css: cssRaw,
    js: jsStr.trim() ? jsStr : undefined,
    explanation,
    warnings: asFlagArray(obj['warnings']),
    riskFlags: asFlagArray(obj['riskFlags']),
    repairs,
  };
}

/**
 * Candidate rule shape: single-line selector, brace on the same or next
 * line (Allman style), no nesting. Shared by the extractor and the
 * rule-content check so they agree on what a rule is.
 */
const BLOCK_RE = /([^\n{};"]{1,200})\s*\{([^{}]{1,4000})\}/g;

/**
 * True when a matched "selector" is really JS or prose, not CSS: leading
 * JS keywords (`if (…)`), or an empty/bracket-only stub (JSON
 * `{ "action": … }` echoes). CSS never starts a rule with these.
 */
function isBogusSelector(selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed || trimmed === '[' || trimmed === '(') return true;
  return /^(if|else|for|while|do|switch|case|catch|function|return|var|let|const|class|new|typeof|await|async|yield)\b/.test(
    trimmed,
  );
}

/**
 * True when a rule body is really a JSON object (`{ "action": … }`), not
 * CSS declarations: a quoted key directly before a colon never appears in
 * valid CSS (quotes come after the colon: `content: "x"`).
 */
function isJsonBody(body: string): boolean {
  return /"[^"\n]+"\s*:/.test(body);
}

/** True when `css` contains at least one genuine `selector { … }` rule. */
function containsCssRule(css: string): boolean {
  BLOCK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BLOCK_RE.exec(css)) !== null) {
    if (isBogusSelector(m[1])) continue;
    if (isJsonBody(m[2])) continue;
    if (!m[2].includes(':')) continue;
    return true;
  }
  return false;
}

/**
 * Local-model parse: strict JSON first, raw-CSS fallback for tiny models.
 *
 * Small on-device models (1B) reliably emit raw CSS but fumble strict JSON.
 * When JSON parsing fails, lift `selector { declarations }` blocks verbatim
 * instead of failing outright. When JSON parsing *succeeds* but the "css"
 * field holds prose with no actual rules (the classic tiny-model hedge next
 * to trailing raw CSS), swap in the extracted raw rules instead of shipping
 * an empty fix. The CSS sanitizer + don't-break-the-site gate downstream
 * still vet every rule, so this widens recall without widening risk.
 * Cloud models stay on strict parseFixJson (they follow JSON).
 */
export function parseLocalFix(text: string): ParsedFix {
  try {
    const parsed = parseFixJson(text);
    if (!parsed.css.trim() || !containsCssRule(parsed.css)) {
      const raw = extractRawCss(text);
      if (raw) {
        return {
          ...parsed,
          css: raw,
          repairs: [...parsed.repairs, 'parsed css had no rules; used raw CSS blocks'],
        };
      }
      // Rule-less css (JS statements, JSON echoes) with no raw fallback is
      // unusable: throw so the router retries with the other prompt instead
      // of shipping dead CSS that "parses" but styles nothing.
      throw new FixJsonError(
        'Model output holds no CSS rules (parsed css is prose/JS/JSON without rule blocks).',
        text,
        [...parsed.repairs, 'rejected rule-less css'],
      );
    }
    return parsed;
  } catch (jsonErr) {
    const css = extractRawCss(text);
    if (!css) throw jsonErr;
    return {
      css,
      js: undefined,
      explanation: '',
      warnings: [],
      riskFlags: [],
      repairs: ['accepted raw CSS without JSON (tiny-model fallback)'],
    };
  }
}

function extractRawCss(text: string): string | null {
  // Fenced blocks contribute their contents (```css ... ``` or bare ```).
  const unfenced = text.replace(/```(?:css|json)?\s*([\s\S]*?)```/gi, '$1');
  // Selectors stay on one line (never absorb preceding prose); the brace may
  // sit on the next line (Allman style). JS statements and JSON objects
  // that happen to match the shape are rejected, not lifted.
  BLOCK_RE.lastIndex = 0;
  const blocks = [...unfenced.matchAll(BLOCK_RE)]
    .filter(
      (m) =>
        m[2].includes(':') &&
        m[1].trim().length > 0 &&
        !isBogusSelector(m[1]) &&
        !isJsonBody(m[2]),
    )
    .map((m) => `${m[1].trim()} {${m[2].trim()}}`);
  if (blocks.length === 0) return null;
  const css = blocks.join('\n').slice(0, MAX_CSS_LEN);
  return css.trim() ? css : null;
}
