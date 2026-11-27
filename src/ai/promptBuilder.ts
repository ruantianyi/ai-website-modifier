/**
 * ReStyle AI — prompt builder.
 *
 * Turns (user instruction + cleaned DOM snapshot + optional screenshot) into
 * model messages that demand a CSS-first restyle with only limited, safe JS.
 * Also parses the model's structured JSON reply back into usable parts.
 */

import type { ChatMessage } from './providers';

/* ------------------------------------------------------------------ */
/* Snapshot types (produced by the content-script cleaner)               */
/* ------------------------------------------------------------------ */

export interface SnapshotElement {
  /** Unique selector usable in generated CSS, e.g. "#main .hero h1". */
  selector: string;
  tag: string;
  id?: string;
  classes?: string[];
  /** Visible text, already truncated/PII-scrubbed by the snapshot cleaner. */
  text?: string;
  role?: string;
  interactive?: boolean;
  visible?: boolean;
  /** Rounded layout box: [x, y, width, height]. */
  box?: [number, number, number, number];
}

export interface SnapshotForm {
  selector: string;
  action?: string;
  method?: string;
  fields: string[];
}

export interface PageSnapshot {
  url: string;
  title: string;
  viewport: { width: number; height: number };
  elements: SnapshotElement[];
  forms?: SnapshotForm[];
  colors?: string[];
  fonts?: string[];
}

export interface PromptBuildInput {
  instruction: string;
  snapshot: PageSnapshot;
  /** Screenshot as a data URL (PNG/JPEG). Sent as a vision part. */
  screenshotDataUrl?: string;
  /** Previously applied custom CSS, for iterative refinement. */
  previousCss?: string;
  /** Extra hard constraints appended verbatim ("must …" / "must NOT …"). */
  constraints?: string[];
  /** Rough input token budget for the snapshot portion. */
  tokenBudget?: number;
}

export interface BuiltPrompt {
  system: string;
  user: string;
  messages: ChatMessage[];
  stats: {
    elementCount: number;
    elementsIncluded: number;
    estimatedTokens: number;
    screenshotIncluded: boolean;
  };
}

export interface ParsedRestyle {
  css: string;
  js?: string;
  explanation?: string;
  warnings?: string[];
}

export class PromptParseError extends Error {
  readonly raw: string;
  constructor(message: string, raw: string) {
    super(message);
    this.name = 'PromptParseError';
    this.raw = raw;
  }
}

/* ------------------------------------------------------------------ */
/* Limits                                                                */
/* ------------------------------------------------------------------ */

export const MAX_ELEMENTS = 300;
export const MAX_TEXT_LEN = 120;
export const MAX_CSS_LEN = 20000;
export const MAX_JS_LEN = 4000;
const DEFAULT_TOKEN_BUDGET = 6000;

/** ~4 chars/token heuristic for English + code. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 1).trimEnd() + '…';
}

/* ------------------------------------------------------------------ */
/* System prompt: CSS-first, limited safe JS                             */
/* ------------------------------------------------------------------ */

export const RESTYLE_SYSTEM_PROMPT = `You restyle web pages. Given a user instruction, a cleaned DOM snapshot, and optionally a screenshot, output restyle code.

RULES — CSS FIRST:
1. Solve the request with CSS whenever possible. Prefer selectors from the snapshot; they are verified to exist.
2. Scope every rule to the page: never use bare "*" or resets that touch the whole document unless asked.
3. Never hide, disable, or overlay login forms, checkout/cart/payment elements, media players, or cookie-consent dialogs. Do not set display:none, visibility:hidden, opacity:0, pointer-events:none, or zero size on them.
4. Do not exfiltrate or phone home: no @import from unknown hosts, no url() to third-party trackers, no 1px tracking tricks.
5. Keep the CSS under 200 lines. Prefer custom properties for repeated colors.

LIMITED SAFE JS (only when CSS cannot do it — e.g. text changes, reordering, time-based themes):
- Allowed: querySelector(All), classList, setAttribute (class/style/data-* only), style props, textContent, addEventListener (click only, on existing elements), matchMedia, MutationObserver (read-only reactions).
- Forbidden: fetch/XHR/WebSocket, eval/Function, innerHTML/outerHTML with remote or untrusted strings, document.write, form.submit(), .click() on checkout/payment buttons, password/credit-card field access, localStorage/cookies, location/navigation, timers that spam the DOM.
- Keep JS under 60 lines. If no JS is needed, return an empty string for "js".

OUTPUT FORMAT — reply with exactly one fenced JSON block, no prose outside it:
\`\`\`json
{ "css": "…", "js": "…", "explanation": "1-3 sentences", "warnings": ["…"] }
\`\`\`
- "css": the full stylesheet (may be ""). "js": safe snippet or "". "warnings": anything you could not do safely, or [].`;

/* ------------------------------------------------------------------ */
/* Snapshot rendering                                                    */
/* ------------------------------------------------------------------ */

function renderElement(el: SnapshotElement): string {
  const bits = [`- ${el.selector} <${el.tag}>`];
  if (el.role) bits.push(`role=${el.role}`);
  if (el.interactive) bits.push('[interactive]');
  if (el.visible === false) bits.push('[hidden]');
  if (el.text) bits.push(`"${truncate(el.text.replace(/\s+/g, ' '), MAX_TEXT_LEN)}"`);
  if (el.box) bits.push(`@${el.box.join(',')}`);
  return bits.join(' ');
}

function renderSnapshot(snapshot: PageSnapshot, maxElements: number): string {
  const lines: string[] = [
    `PAGE: ${snapshot.title} <${snapshot.url}>`,
    `VIEWPORT: ${snapshot.viewport.width}x${snapshot.viewport.height}`,
  ];
  if (snapshot.colors?.length) lines.push(`COLORS: ${snapshot.colors.slice(0, 12).join(', ')}`);
  if (snapshot.fonts?.length) lines.push(`FONTS: ${snapshot.fonts.slice(0, 8).join(', ')}`);
  if (snapshot.forms?.length) {
    lines.push('FORMS (do NOT break these):');
    for (const f of snapshot.forms.slice(0, 12)) {
      lines.push(`  - ${f.selector} action=${f.action ?? '(same page)'} fields=[${f.fields.join(', ')}]`);
    }
  }
  const els = snapshot.elements.slice(0, maxElements);
  lines.push(`ELEMENTS (${els.length}/${snapshot.elements.length} shown):`);
  for (const el of els) lines.push(renderElement(el));
  return lines.join('\n');
}

/** Shrink the snapshot until it fits the token budget (drops tail elements). */
export function trimSnapshotToBudget(snapshot: PageSnapshot, tokenBudget: number): PageSnapshot {
  let included = Math.min(snapshot.elements.length, MAX_ELEMENTS);
  while (included > 10) {
    const probe = renderSnapshot({ ...snapshot, elements: snapshot.elements.slice(0, included) }, included);
    if (estimateTokens(probe) <= tokenBudget) break;
    included = Math.max(10, Math.floor(included * 0.7));
  }
  return { ...snapshot, elements: snapshot.elements.slice(0, included) };
}

/* ------------------------------------------------------------------ */
/* Build                                                                 */
/* ------------------------------------------------------------------ */

export function buildRestylePrompt(input: PromptBuildInput): BuiltPrompt {
  const instruction = input.instruction.trim();
  if (!instruction) throw new Error('buildRestylePrompt: instruction must not be empty.');

  const budget = input.tokenBudget ?? DEFAULT_TOKEN_BUDGET;
  const trimmed = trimSnapshotToBudget(input.snapshot, budget);
  const snapshotText = renderSnapshot(trimmed, trimmed.elements.length);

  const parts = [
    `USER REQUEST:\n${instruction}`,
    '',
    'DOM SNAPSHOT (cleaned; selectors are verified, text truncated):',
    snapshotText,
  ];
  if (input.screenshotDataUrl) {
    parts.push('', 'A current screenshot is attached as an image. Match its layout when scoping selectors.');
  } else {
    parts.push('', 'No screenshot attached: rely on the snapshot selectors and boxes.');
  }
  if (input.previousCss?.trim()) {
    parts.push('', 'PREVIOUS CUSTOM CSS (refine it, do not duplicate rules):', truncate(input.previousCss.trim(), 4000));
  }
  if (input.constraints?.length) {
    parts.push('', 'HARD CONSTRAINTS:');
    for (const c of input.constraints) parts.push(`- ${c}`);
  }
  parts.push('', 'Reply with exactly one fenced ```json block: { css, js, explanation, warnings }.');

  const user = parts.join('\n');
  const message: ChatMessage = input.screenshotDataUrl
    ? { role: 'user', content: user, images: [input.screenshotDataUrl] }
    : { role: 'user', content: user };
  const messages: ChatMessage[] = [
    { role: 'system', content: RESTYLE_SYSTEM_PROMPT },
    message,
  ];

  return {
    system: RESTYLE_SYSTEM_PROMPT,
    user,
    messages,
    stats: {
      elementCount: input.snapshot.elements.length,
      elementsIncluded: trimmed.elements.length,
      estimatedTokens: estimateTokens(RESTYLE_SYSTEM_PROMPT) + estimateTokens(user),
      screenshotIncluded: Boolean(input.screenshotDataUrl),
    },
  };
}

/** Plain-text variant for local models without a chat/vision interface. */
export function buildLocalPromptText(input: PromptBuildInput): string {
  const built = buildRestylePrompt({ ...input, screenshotDataUrl: undefined });
  return `${built.system}\n\n${built.user}`;
}

/* ------------------------------------------------------------------ */
/* Parse the model's structured reply                                    */
/* ------------------------------------------------------------------ */

/** Extract the first fenced ```json (or bare {...}) block from model output. */
export function extractJsonBlock(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) return fenced[1].trim();
  const bare = /(\{[\s\S]*\})/.exec(text);
  if (bare) return bare[1].trim();
  throw new PromptParseError('No JSON block found in model output.', text);
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.filter((v): v is string => typeof v === 'string').map((s) => s.slice(0, 500));
  return out;
}

/**
 * Parse + validate the restyle JSON. Throws PromptParseError on any shape or
 * size violation so callers can retry or fall back to cloud.
 */
export function parseModelResponse(text: string): ParsedRestyle {
  const block = extractJsonBlock(text);
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(block) as Record<string, unknown>;
  } catch (err) {
    throw new PromptParseError(`Model output is not valid JSON: ${String(err)}`, text);
  }
  if (typeof json.css !== 'string') {
    throw new PromptParseError('Model JSON is missing the required string field "css".', text);
  }
  if (json.css.length > MAX_CSS_LEN) {
    throw new PromptParseError(`Field "css" exceeds ${MAX_CSS_LEN} chars.`, text);
  }
  if (json.js !== undefined && typeof json.js !== 'string') {
    throw new PromptParseError('Field "js" must be a string when present.', text);
  }
  if (typeof json.js === 'string' && json.js.length > MAX_JS_LEN) {
    throw new PromptParseError(`Field "js" exceeds ${MAX_JS_LEN} chars.`, text);
  }
  return {
    css: json.css,
    js: typeof json.js === 'string' && json.js.trim() ? json.js : undefined,
    explanation: typeof json.explanation === 'string' ? json.explanation.slice(0, 2000) : undefined,
    warnings: asStringArray(json.warnings),
  };
}
