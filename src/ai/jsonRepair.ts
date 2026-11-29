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
 * Local-model parse: strict JSON first, raw-CSS fallback for tiny models.
 *
 * Small on-device models (1B) reliably emit raw CSS but fumble strict JSON.
 * When JSON parsing fails, lift `selector { declarations }` blocks verbatim
 * instead of failing outright. The CSS sanitizer + don't-break-the-site gate
 * downstream still vet every rule, so this widens recall without widening
 * risk. Cloud models stay on strict parseFixJson (they follow JSON).
 */
export function parseLocalFix(text: string): ParsedFix {
  try {
    return parseFixJson(text);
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
  // sit on the next line (Allman style).
  const blocks = [...unfenced.matchAll(/([^\n{};"]{1,200})\s*\{([^{}]{1,4000})\}/g)]
    .filter((m) => m[2].includes(':') && m[1].trim().length > 0)
    .map((m) => `${m[1].trim()} {${m[2].trim()}}`);
  if (blocks.length === 0) return null;
  const css = blocks.join('\n').slice(0, MAX_CSS_LEN);
  return css.trim() ? css : null;
}
