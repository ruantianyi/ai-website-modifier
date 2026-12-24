/**
 * AI Website Modifier — safety autofix scoping.
 *
 * Takes live breakage findings from `src/safety/checker.ts` and decides the
 * MINIMAL repair: prefer stripping the offending hiding declarations out of
 * the implicated rule, disable the rule when stripping cannot help, restore
 * the last good version only when breakage is widespread, and report (change
 * nothing) for degraded findings or breakage no stored rule can explain.
 *
 * Every mutating apply pushes a "Before safety autofix" version first, so an
 * autofix is always undoable from the popup's version history.
 */

import { parseCssRules } from '../ai/cssSafety.js';
import { extractSelectors } from '../heal/detect.js';
import {
  loadDomainRules,
  setRuleEnabled,
  upsertRule,
  type DomainRules,
  type StyleRule,
  type UpsertRuleInput,
} from '../storage/rules.js';
import {
  listVersions,
  pushVersion,
  restoreVersion,
  type VersionEntry,
  type VersionSource,
} from '../storage/versions.js';
import type { BreakageFinding } from './checker.js';

export type AutofixActionType = 'strip-declarations' | 'disable-rule' | 'restore-version' | 'report-only';

export interface AutofixAction {
  type: AutofixActionType;
  ruleId?: string;
  ruleName?: string;
  /** Safety rule ids that motivated this action (e.g. ["auth-hidden"]). */
  findingRuleIds: string[];
  /** Finding selectors used to attribute (and, for strips, to scope) the fix. */
  findingSelectors: string[];
  reason: string;
  /** Declarations removed, filled at plan time by a dry-run strip. */
  stripped?: string[];
  /** Restored version id, filled at apply time for restore-version. */
  versionId?: string;
}

export interface AutofixPlan {
  url: string;
  domain: string;
  createdAt: number;
  actions: AutofixAction[];
  breakingCount: number;
  summary: string;
}

export interface AppliedAutofix {
  action: AutofixAction;
  ok: boolean;
  detail: string;
}

/** Escalate to full-version restore at/above these thresholds. */
export const RESTORE_MIN_BREAKING = 6;
export const RESTORE_MIN_RULES = 3;

export interface PlanAutofixOptions {
  /** Allow the restore-version escalation. Default: true. */
  allowRestore?: boolean;
  /** Max mutating actions; extras collapse into one report-only. Default: 10. */
  maxActions?: number;
}

/* ------------------------------------------------------------------ */
/* Declaration stripping                                                 */
/* ------------------------------------------------------------------ */

const HIDING_DECLS: Array<{ re: RegExp; label: string }> = [
  { re: /display\s*:\s*none/i, label: 'display: none' },
  { re: /visibility\s*:\s*(hidden|collapse)/i, label: 'visibility: hidden' },
  { re: /opacity\s*:\s*0(\.0+)?(?!\d)/i, label: 'opacity: 0' },
  { re: /pointer-events\s*:\s*none/i, label: 'pointer-events: none' },
  // (^|[;\s]) guard keeps border-width/max-width/min-width (harmless) intact.
  { re: /(^|[;\s])(width|height)\s*:\s*0(px|%)?(\s|;|$|!)/i, label: 'zero width/height' },
  { re: /transform\s*:[^;]*scale\(\s*0(?!\d)/i, label: 'transform: scale(0)' },
  { re: /(^|[;\s])(left|top)\s*:\s*-9999/i, label: 'off-screen position' },
  { re: /clip-path\s*:\s*inset\(\s*100%/i, label: 'clip-path: inset(100%)' },
];

const SELECTOR_STOPWORDS = new Set([
  'html',
  'body',
  'div',
  'span',
  'form',
  'input',
  'button',
  'page',
  'content',
  'main',
  'wrapper',
  'container',
  'nth-of-type',
]);

/**
 * Does rule selector `a` plausibly target finding selector `b`? Matches on
 * substring overlap or a shared id/class token (generic tags ignored).
 */
export function selectorOverlaps(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  const tokens = (s: string): string[] =>
    s.split(/[^a-z0-9_-]+/).filter((t) => t.length >= 3 && !SELECTOR_STOPWORDS.has(t));
  const xs = new Set(tokens(x));
  return tokens(y).some((t) => xs.has(t));
}

/** Split a rule body on top-level ';' (string/paren aware). Parts with '{' are kept verbatim. */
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

function stripFromRule(
  prelude: string,
  body: string,
  implicated: string[],
  removed: string[],
): string | null {
  const parts = prelude.split(',').map((s) => s.trim());
  const hit = parts.some((p) => implicated.some((t) => selectorOverlaps(p, t)));
  if (!hit) return `${prelude} {${body}}`;
  const kept: string[] = [];
  for (const part of splitDeclarations(body)) {
    const decl = part.trim();
    if (!decl) continue;
    if (decl.includes('{') || decl.includes('}')) {
      kept.push(decl); // nested rule — keep verbatim
      continue;
    }
    const vector = HIDING_DECLS.find((v) => v.re.test(`${decl};`));
    if (vector) {
      removed.push(`Removed "${decl}" from "${prelude}" (${vector.label}).`);
      continue;
    }
    kept.push(decl);
  }
  if (kept.length === 0) {
    removed.push(`Dropped emptied rule "${prelude}".`);
    return null;
  }
  return `${prelude} { /* autofix: hiding declarations removed */ ${kept.join('; ')}; }`;
}

export interface StripResult {
  css: string;
  removed: string[];
}

/**
 * Remove hiding declarations from rules whose selectors overlap the
 * implicated finding selectors. Non-implicated rules pass through untouched.
 */
export function stripHidingDeclarations(css: string, implicated: string[]): StripResult {
  const removed: string[] = [];
  if (!css.trim() || implicated.length === 0) return { css, removed };
  const out: string[] = [];
  for (const rule of parseCssRules(css)) {
    if (rule.atRule) {
      if (/^@media/i.test(rule.prelude) && rule.body) {
        const inner: string[] = [];
        for (const nested of parseCssRules(rule.body)) {
          if (nested.atRule) {
            inner.push(nested.body ? `${nested.prelude} {${nested.body}}` : `${nested.prelude};`);
            continue;
          }
          const processed = stripFromRule(nested.prelude, nested.body, implicated, removed);
          if (processed !== null) inner.push(processed);
        }
        if (inner.length === 0) {
          removed.push(`Dropped emptied rule "${rule.prelude}".`);
          continue;
        }
        out.push(`${rule.prelude} { ${inner.join('\n')} }`);
      } else {
        out.push(rule.body ? `${rule.prelude} {${rule.body}}` : `${rule.prelude};`);
      }
      continue;
    }
    const processed = stripFromRule(rule.prelude, rule.body, implicated, removed);
    if (processed !== null) out.push(processed);
  }
  return { css: out.join('\n\n'), removed };
}

/* ------------------------------------------------------------------ */
/* Attribution + planning                                                */
/* ------------------------------------------------------------------ */

/**
 * Attribute findings to stored rules: a rule is implicated when one of its
 * selectors overlaps a finding's selector. Disabled rules cannot cause live
 * breakage and are skipped. Returns ruleId -> findings (breaking or not).
 */
export function attributeFindingsToRules(
  findings: BreakageFinding[],
  rules: StyleRule[],
): Map<string, BreakageFinding[]> {
  const out = new Map<string, BreakageFinding[]>();
  for (const finding of findings) {
    for (const rule of rules) {
      if (!rule.enabled) continue;
      const selectors = extractSelectors(rule.css);
      if (selectors.some((s) => selectorOverlaps(s, finding.selector))) {
        const list = out.get(rule.id);
        if (list) {
          if (!list.includes(finding)) list.push(finding);
        } else {
          out.set(rule.id, [finding]);
        }
      }
    }
  }
  return out;
}

function summarizePlan(actions: AutofixAction[], breakingCount: number, degradedCount: number): string {
  if (breakingCount === 0 && degradedCount === 0) return 'No findings — nothing to fix.';
  if (breakingCount === 0) {
    return `${degradedCount} degraded finding${degradedCount === 1 ? '' : 's'} need${degradedCount === 1 ? 's' : ''} review; no automatic changes proposed.`;
  }
  const counts = new Map<AutofixActionType, number>();
  for (const a of actions) counts.set(a.type, (counts.get(a.type) ?? 0) + 1);
  const bits = [...counts.entries()].map(([t, n]) => `${n}× ${t}`);
  return `${actions.length} action${actions.length === 1 ? '' : 's'} for ${breakingCount} breaking finding${breakingCount === 1 ? '' : 's'}: ${bits.join(',')}.`;
}

export function planAutofix(
  findings: BreakageFinding[],
  domain: DomainRules,
  url: string,
  options: PlanAutofixOptions = {},
): AutofixPlan {
  const allowRestore = options.allowRestore ?? true;
  const maxActions = options.maxActions ?? 10;
  const breaking = findings.filter((f) => f.severity === 'broken');
  const degraded = findings.filter((f) => f.severity !== 'broken');
  const actions: AutofixAction[] = [];

  const attributed = attributeFindingsToRules(breaking, domain.rules);

  // Escalation: widespread breakage across many rules -> restore last good version.
  if (allowRestore && breaking.length >= RESTORE_MIN_BREAKING && attributed.size >= RESTORE_MIN_RULES) {
    actions.push({
      type: 'restore-version',
      findingRuleIds: [...new Set(breaking.map((f) => f.ruleId))],
      findingSelectors: [...new Set(breaking.map((f) => f.selector))],
      reason:
        `Breakage is widespread (${breaking.length} breaking findings across ${attributed.size} rules); ` +
        'restoring the newest saved version is safer than patching rules one by one.',
    });
    return finishPlan(url, domain.domain, actions, breaking.length, degraded.length);
  }

  // Per-rule minimal fixes, worst rule first.
  const entries = [...attributed.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const [ruleId, ruleFindings] of entries) {
    const rule = domain.rules.find((r) => r.id === ruleId);
    if (!rule) continue;
    const selectors = [...new Set(ruleFindings.map((f) => f.selector))];
    const ruleIds = [...new Set(ruleFindings.map((f) => f.ruleId))];
    const dry = stripHidingDeclarations(rule.css, selectors);
    if (dry.removed.length > 0 && dry.css.trim()) {
      actions.push({
        type: 'strip-declarations',
        ruleId: rule.id,
        ruleName: rule.name,
        findingRuleIds: ruleIds,
        findingSelectors: selectors,
        reason: `Rule "${rule.name}" hides or blocks critical elements; removing ${dry.removed.length} offending declaration${dry.removed.length === 1 ? '' : 's'} keeps the rest of the restyle.`,
        stripped: dry.removed,
      });
    } else {
      actions.push({
        type: 'disable-rule',
        ruleId: rule.id,
        ruleName: rule.name,
        findingRuleIds: ruleIds,
        findingSelectors: selectors,
        reason:
          dry.removed.length > 0
            ? `Rule "${rule.name}" consists only of breakage-causing declarations; disabling it.`
            : `Rule "${rule.name}" matches broken elements but carries no strippable hiding declarations; disabling it.`,
      });
    }
  }

  // Breaking findings no stored rule explains (page's own CSS, another extension, …).
  const explained = new Set<string>();
  for (const list of attributed.values()) for (const f of list) explained.add(f.selector + f.ruleId);
  const unexplained = breaking.filter((f) => !explained.has(f.selector + f.ruleId));
  if (unexplained.length > 0) {
    actions.push({
      type: 'report-only',
      findingRuleIds: [...new Set(unexplained.map((f) => f.ruleId))],
      findingSelectors: [...new Set(unexplained.map((f) => f.selector))],
      reason:
        `${unexplained.length} breaking finding${unexplained.length === 1 ? '' : 's'} match${unexplained.length === 1 ? 'es' : ''} no stored rule — likely the page's own CSS or another extension. No automatic change proposed.`,
    });
  }

  if (breaking.length === 0 && degraded.length > 0) {
    actions.push({
      type: 'report-only',
      findingRuleIds: [...new Set(degraded.map((f) => f.ruleId))],
      findingSelectors: [...new Set(degraded.map((f) => f.selector))],
      reason: `${degraded.length} degraded finding${degraded.length === 1 ? '' : 's'} need${degraded.length === 1 ? 's' : ''} human review; autofix changes nothing.`,
    });
  }

  // Cap mutating actions; extras collapse into a single report-only.
  const mutating = actions.filter((a) => a.type !== 'report-only');
  let finalActions = actions;
  if (mutating.length > maxActions) {
    const kept = mutating.slice(0, maxActions);
    const dropped = mutating.slice(maxActions);
    finalActions = [
      ...kept,
      ...actions.filter((a) => a.type === 'report-only'),
      {
        type: 'report-only',
        findingRuleIds: [...new Set(dropped.flatMap((a) => a.findingRuleIds))],
        findingSelectors: [...new Set(dropped.flatMap((a) => a.findingSelectors))],
        reason: `${dropped.length} further fix${dropped.length === 1 ? '' : 'es'} deferred (max ${maxActions} per run); re-run autofix after reviewing.`,
      },
    ];
  }

  return finishPlan(url, domain.domain, finalActions, breaking.length, degraded.length);
}

function finishPlan(
  url: string,
  domain: string,
  actions: AutofixAction[],
  breakingCount: number,
  degradedCount: number,
): AutofixPlan {
  const plan: AutofixPlan = { url, domain, createdAt: Date.now(), actions, breakingCount, summary: '' };
  plan.summary = summarizePlan(actions, breakingCount, degradedCount);
  return plan;
}

/* ------------------------------------------------------------------ */
/* Apply                                                                 */
/* ------------------------------------------------------------------ */

export interface AutofixDeps {
  loadDomainRules(d: string): Promise<DomainRules>;
  listVersions(d: string): Promise<VersionEntry[]>;
  pushVersion(d: string, label: string, source: VersionSource): Promise<VersionEntry>;
  restoreVersion(d: string, id: string): Promise<DomainRules>;
  setRuleEnabled(d: string, id: string, enabled: boolean): Promise<StyleRule | undefined>;
  upsertRule(d: string, input: UpsertRuleInput): Promise<StyleRule>;
}

export const defaultAutofixDeps: AutofixDeps = {
  loadDomainRules,
  listVersions,
  pushVersion,
  restoreVersion,
  setRuleEnabled,
  upsertRule,
};

/**
 * Execute a plan against storage. Pushes a "Before safety autofix" version
 * first when any mutating action exists; when that safety snapshot fails,
 * NOTHING is applied. Returns one result per action, in plan order.
 */
export async function applyAutofixPlan(
  domainOrUrl: string,
  plan: AutofixPlan,
  deps: AutofixDeps = defaultAutofixDeps,
): Promise<AppliedAutofix[]> {
  const results: AppliedAutofix[] = [];
  const mutating = plan.actions.filter((a) => a.type !== 'report-only');
  // Versions that existed before this call: a restore-version action must
  // target one of these, never the "Before safety autofix" snapshot pushed
  // below (that snapshot is the broken state being repaired).
  const preExistingVersionIds = new Set(
    mutating.length > 0 ? (await deps.listVersions(domainOrUrl)).map((v) => v.id) : [],
  );

  if (mutating.length > 0) {
    try {
      await deps.pushVersion(domainOrUrl, 'Before safety autofix', 'heal');
    } catch (error) {
      const detail = `Aborted: safety snapshot failed (${error instanceof Error ? error.message : String(error)}); no changes applied.`;
      for (const action of plan.actions) {
        results.push(action.type === 'report-only' ? { action, ok: true, detail: action.reason } : { action, ok: false, detail });
      }
      return results;
    }
  }

  for (const action of plan.actions) {
    if (action.type === 'report-only') {
      results.push({ action, ok: true, detail: action.reason });
      continue;
    }
    if (action.type === 'disable-rule') {
      if (!action.ruleId) {
        results.push({ action, ok: false, detail: 'disable-rule action is missing ruleId.' });
        continue;
      }
      const rule = await deps.setRuleEnabled(domainOrUrl, action.ruleId, false);
      results.push(
        rule
          ? { action, ok: true, detail: `Disabled rule "${rule.name}".` }
          : { action, ok: false, detail: `Rule ${action.ruleId} no longer exists.` },
      );
      continue;
    }
    if (action.type === 'strip-declarations') {
      if (!action.ruleId) {
        results.push({ action, ok: false, detail: 'strip-declarations action is missing ruleId.' });
        continue;
      }
      const current = await deps.loadDomainRules(domainOrUrl);
      const rule = current.rules.find((r) => r.id === action.ruleId);
      if (!rule) {
        results.push({ action, ok: false, detail: `Rule ${action.ruleId} no longer exists.` });
        continue;
      }
      const stripped = stripHidingDeclarations(rule.css, action.findingSelectors);
      if (stripped.removed.length === 0) {
        results.push({ action, ok: false, detail: `Rule "${rule.name}" changed since planning; nothing left to strip.` });
        continue;
      }
      if (!stripped.css.trim()) {
        await deps.setRuleEnabled(domainOrUrl, rule.id, false);
        results.push({ action, ok: true, detail: `Rule "${rule.name}" emptied by stripping; disabled instead.` });
        continue;
      }
      await deps.upsertRule(domainOrUrl, {
        id: rule.id,
        name: rule.name,
        pathPattern: rule.pathPattern,
        css: stripped.css,
        enabled: rule.enabled,
        priority: rule.priority,
      });
      results.push({ action, ok: true, detail: `Stripped ${stripped.removed.length} declaration${stripped.removed.length === 1 ? '' : 's'} from "${rule.name}".` });
      continue;
    }
    // restore-version
    const versions = await deps.listVersions(domainOrUrl);
    const target = versions.find((v) => preExistingVersionIds.has(v.id));
    if (!target) {
      results.push({
        action,
        ok: false,
        detail:
          versions.length === 0
            ? 'No saved versions to restore; resolve findings manually.'
            : 'No earlier saved version to restore (only the pre-autofix snapshot exists); resolve findings manually.',
      });
      continue;
    }
    await deps.restoreVersion(domainOrUrl, target.id);
    action.versionId = target.id;
    results.push({ action, ok: true, detail: `Restored version "${target.label}".` });
  }
  return results;
}
