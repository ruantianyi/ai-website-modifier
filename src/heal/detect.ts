/**
 * ReStyle AI — broken-style detection.
 *
 * Runs in the content script: extracts the selectors from the applied CSS,
 * probes how many still match live DOM nodes, and reports a mismatch ratio.
 * A high ratio means the site redesigned and the stored rules are stale.
 *
 * Also defines the `report-broken` message contract so the popup (or a
 * context-menu item owned by another builder) can flag a page manually.
 */

export interface SelectorProbe {
  selector: string;
  matched: number;
}

export interface HealCheckResult {
  url: string;
  domain: string;
  totalSelectors: number;
  matchedSelectors: number;
  mismatchedSelectors: string[];
  /** 0–1 share of selectors matching nothing. */
  mismatchRatio: number;
  /** Heuristic verdict: ratio above threshold with enough samples. */
  broken: boolean;
  checkedAt: number;
}

export const BROKEN_RATIO_THRESHOLD = 0.5;
export const BROKEN_MIN_SELECTORS = 4;

/** Message contract: content script -> service worker. */
export const MSG_HEAL_CHECK = 'restyle:heal:check';
export const MSG_REPORT_BROKEN = 'restyle:report-broken';

export interface ReportBrokenPayload {
  url: string;
  /** Optional user note ("header lost its styling after redesign"). */
  note?: string;
  /** Optional automatic check attached to the manual report. */
  auto?: HealCheckResult;
}

const UNSAFE_PSEUDOS = /::?(before|after|first-line|first-letter|selection|placeholder|marker)\b/;

/**
 * Pull candidate selectors out of a CSS string. Best-effort: strips
 * comments and at-rule preludes, splits rule preludes on commas, and
 * drops pseudo-element selectors that never match via querySelectorAll.
 */
export function extractSelectors(css: string): string[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  const blocks = clean.split('}');
  for (const block of blocks) {
    const idx = block.lastIndexOf('{');
    if (idx === -1) continue;
    const prelude = block.slice(0, idx).trim();
    if (!prelude || prelude.startsWith('@')) continue;
    for (const sel of prelude.split(',')) {
      const s = sel.trim();
      if (!s || s.startsWith('@')) continue;
      if (UNSAFE_PSEUDOS.test(s)) continue;
      if (s.length > 200) continue;
      out.push(s);
    }
  }
  return [...new Set(out)];
}

/** Probe selectors against a root (defaults to `document`). Returns per-selector match counts. */
export function probeSelectors(
  selectors: string[],
  root?: { querySelectorAll(sel: string): { length: number } },
): SelectorProbe[] {
  const doc =
    root ?? (globalThis as unknown as { document?: { querySelectorAll(s: string): { length: number } } }).document;
  return selectors.map((selector) => {
    let matched = 0;
    try {
      matched = doc?.querySelectorAll(selector)?.length ?? 0;
    } catch {
      matched = 0; // invalid selector for this engine — counts as mismatch
    }
    return { selector, matched };
  });
}

/** Full check: extract -> probe -> verdict. Pure except for DOM probing. */
export function checkStylesHealth(
  css: string,
  url: string,
  root?: { querySelectorAll(sel: string): { length: number } },
): HealCheckResult {
  let domain = '';
  try {
    domain = new URL(url).hostname.toLowerCase();
  } catch {
    domain = '';
  }
  const selectors = extractSelectors(css);
  const probes = probeSelectors(selectors, root);
  const mismatched = probes.filter((p) => p.matched === 0).map((p) => p.selector);
  const ratio = selectors.length === 0 ? 0 : mismatched.length / selectors.length;
  return {
    url,
    domain,
    totalSelectors: selectors.length,
    matchedSelectors: selectors.length - mismatched.length,
    mismatchedSelectors: mismatched.slice(0, 50),
    mismatchRatio: ratio,
    broken:
      selectors.length >= BROKEN_MIN_SELECTORS && ratio >= BROKEN_RATIO_THRESHOLD,
    checkedAt: Date.now(),
  };
}

/**
 * Fire-and-forget manual report from popup/content script to the worker.
 * Falls back to a window event when `chrome.runtime` is unavailable.
 */
export function reportBroken(payload: ReportBrokenPayload): void {
  try {
    const rt = (
      globalThis as unknown as { chrome?: { runtime?: { sendMessage(m: unknown): void } } }
    ).chrome?.runtime;
    if (rt?.sendMessage) {
      rt.sendMessage({ type: MSG_REPORT_BROKEN, payload });
      return;
    }
  } catch {
    /* fall through to window event */
  }
  try {
    globalThis.dispatchEvent(new CustomEvent(MSG_REPORT_BROKEN, { detail: payload }));
  } catch {
    /* no DOM either — ignore */
  }
}
