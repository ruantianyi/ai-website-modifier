/**
 * AI Website Modifier — auto-heal probe (content-script side).
 *
 * Lightweight selector health checks: each stored selector is reported as
 * ok (matches, unambiguous), missing (no match — needs healing), or
 * ambiguous (matches too many — too broad). Deep `>>` chains that pierce
 * open shadow roots are supported. Pair with createHealWatcher() to notice
 * breakage as the page mutates.
 */

import { deepQuerySelectorAll } from './dom-utils.js';
import { countDeep } from './generalize.js';

export type ProbeStatus = 'ok' | 'missing' | 'ambiguous';

export interface ProbeOutcome {
  selector: string;
  status: ProbeStatus;
  matchCount: number;
}

export interface ProbeOptions {
  /** Match counts above this are flagged 'ambiguous'. Default 5. */
  ambiguityThreshold?: number;
  /** Search inside open shadow roots too. Default true. */
  includeShadow?: boolean;
}

export interface HealWatcher {
  dispose: () => void;
  checkNow: () => ProbeOutcome[];
}

const DEFAULT_AMBIGUITY = 5;
const DEEP_COUNT_CAP = 500;

function countMatches(selector: string, includeShadow: boolean): number {
  const trimmed = selector.trim();
  if (!trimmed) return 0;
  if (trimmed.includes('>>')) return countDeep(trimmed);
  try {
    document.createDocumentFragment().querySelector(trimmed);
  } catch {
    return 0;
  }
  if (!includeShadow) {
    try {
      return document.querySelectorAll(trimmed).length;
    } catch {
      return 0;
    }
  }
  return deepQuerySelectorAll(document, trimmed, DEEP_COUNT_CAP).length;
}

export function probeSelectors(selectors: string[], options: ProbeOptions = {}): ProbeOutcome[] {
  const { ambiguityThreshold = DEFAULT_AMBIGUITY, includeShadow = true } = options;
  return selectors.map((selector) => {
    const matchCount = countMatches(selector, includeShadow);
    const status: ProbeStatus =
      matchCount === 0 ? 'missing' : matchCount > ambiguityThreshold ? 'ambiguous' : 'ok';
    return { selector, status, matchCount };
  });
}

export function summarizeProbes(outcomes: ProbeOutcome[]): { ok: number; missing: number; ambiguous: number } {
  const summary = { ok: 0, missing: 0, ambiguous: 0 };
  for (const outcome of outcomes) summary[outcome.status] += 1;
  return summary;
}

/** Watch selectors across DOM mutations; calls onChange only when health changes. */
export function createHealWatcher(
  selectors: string[],
  onChange: (outcomes: ProbeOutcome[]) => void,
  options: ProbeOptions & { debounceMs?: number } = {},
): HealWatcher {
  const { debounceMs = 400, ...probeOptions } = options;
  let lastKey = JSON.stringify(probeSelectors(selectors, probeOptions));
  let timer: number | undefined;
  let disposed = false;
  const checkNow = (): ProbeOutcome[] => probeSelectors(selectors, probeOptions);
  const observer = new MutationObserver(() => {
    if (disposed) return;
    if (timer !== undefined) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = undefined;
      if (disposed) return;
      const outcomes = checkNow();
      const key = JSON.stringify(outcomes);
      if (key !== lastKey) {
        lastKey = key;
        onChange(outcomes);
      }
    }, debounceMs);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['id', 'class'],
  });
  return {
    checkNow,
    dispose: () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      observer.disconnect();
    },
  };
}
