/**
 * ReStyle AI — heal runner (service-worker side).
 *
 * Flow:
 *   1. `maybeHeal()` gates on settings + cadence (`shouldCheckNow`).
 *   2. Caller supplies the latest `HealCheckResult` (from the content
 *      script via `MSG_HEAL_CHECK`) or a manual `ReportBrokenPayload`.
 *   3. When broken: back up current rules to version history, re-run the
 *      AI regenerate callback, store the fresh CSS as a new rule revision,
 *      and (when `notify`) surface a notice. In `ask` mode the runner
 *      instead returns a pending proposal for the popup to confirm.
 *
 * The AI callback is injected (`setRegenerateHandler`) so this module does
 * not depend on whichever builder owns generation.
 */

import { store } from '../storage/store';
import { pushVersion } from '../storage/versions';
import { deleteRule, loadDomainRules, resolveCss, upsertRule } from '../storage/rules';
import { K, domainOf } from '../storage/keys';
import {
  getHealSettings,
  setLastHealAt,
  shouldCheckNow,
  type HealSettings,
} from './settings';
import type { HealCheckResult, ReportBrokenPayload } from './detect';

/** Notice contract: worker -> popup (or notification). */
export const MSG_HEAL_NOTICE = 'restyle:heal:notice';

export interface HealNotice {
  kind: 'healed' | 'proposed' | 'failed';
  domain: string;
  url: string;
  detail: string;
  at: number;
}

/** Pending proposal awaiting user confirmation (for `ask` mode). */
export interface HealProposal {
  id: string;
  domain: string;
  url: string;
  check: HealCheckResult;
  note?: string;
  createdAt: number;
}

/** Regenerate fresh CSS for a broken page. Injected by the AI owner. */
export type RegenerateHandler = (args: {
  url: string;
  domain: string;
  oldCss: string;
  mismatchedSelectors: string[];
  note?: string;
}) => Promise<{ css: string; label: string }>;

let regenerateHandler: RegenerateHandler | undefined;
export function setRegenerateHandler(fn: RegenerateHandler): void {
  regenerateHandler = fn;
}

const MAX_PROPOSALS = 20;

/** Pending proposals live in storage (service workers are stateless). */
async function readProposals(): Promise<HealProposal[]> {
  try {
    const list = await store.get<HealProposal[]>(K.healProposals, []);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writeProposals(list: HealProposal[]): Promise<void> {
  const capped = [...list]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_PROPOSALS);
  try {
    await store.set(K.healProposals, capped);
  } catch {
    /* storage unavailable — proposals stay memory-only below */
  }
}

function newProposalId(): string {
  try {
    return `h_${crypto.randomUUID().slice(0, 8)}`;
  } catch {
    return `h_${Date.now().toString(36)}`;
  }
}

export type HealOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'healthy' }
  | { status: 'proposed'; proposal: HealProposal }
  | { status: 'healed'; cssBytes: number; label: string }
  | { status: 'failed'; error: string };

/**
 * Entry point for automatic checks. Pass the content-script result plus the
 * page URL; cadence + enabled gating happens inside.
 */
export async function maybeHeal(check: HealCheckResult): Promise<HealOutcome> {
  const settings = await getHealSettings();
  const allowed = await shouldCheckNow(check.url, settings);
  if (!allowed) {
    return {
      status: 'skipped',
      reason: settings.enabled ? 'cadence window has not elapsed' : 'auto-heal is OFF',
    };
  }
  await setLastHealAt(check.url);
  if (!check.broken) return { status: 'healthy' };
  return healBroken(check.url, check, undefined, settings);
}

/** Entry point for manual `report-broken` (bypasses cadence, honors ON/OFF). */
export async function healFromReport(payload: ReportBrokenPayload): Promise<HealOutcome> {
  const settings = await getHealSettings();
  if (!settings.enabled) return { status: 'skipped', reason: 'auto-heal is OFF' };
  const check: HealCheckResult =
    payload.auto ??
    ({
      url: payload.url,
      domain: domainOf(payload.url),
      totalSelectors: 0,
      matchedSelectors: 0,
      mismatchedSelectors: [],
      mismatchRatio: 1,
      broken: true,
      checkedAt: Date.now(),
    } satisfies HealCheckResult);
  return healBroken(payload.url, check, payload.note, settings);
}

async function healBroken(
  url: string,
  check: HealCheckResult,
  note: string | undefined,
  settings: HealSettings,
): Promise<HealOutcome> {
  const domain = domainOf(url) || check.domain;
  if (settings.action === 'ask' || !regenerateHandler) {
    const proposal: HealProposal = {
      id: newProposalId(),
      domain,
      url,
      check,
      note,
      createdAt: Date.now(),
    };
    const existing = await readProposals();
    existing.unshift(proposal);
    await writeProposals(existing);
    emitNotice({
      kind: 'proposed',
      domain,
      url,
      detail: regenerateHandler
        ? `Styles on ${domain} look broken (${check.mismatchedSelectors.length} stale selectors). Approve a re-style?`
        : `Styles on ${domain} look broken. AI regeneration is not wired up yet — proposal saved.`,
      at: Date.now(),
    });
    return { status: 'proposed', proposal };
  }

  try {
    const domainRules = await loadDomainRules(domain);
    const oldCss = resolveCss(domainRules, url);
    // 1. Back up the old state so the heal is undoable.
    await pushVersion(domain, `Before auto-heal (${check.mismatchedSelectors.length} stale)`, 'heal');
    // 2. Re-run AI.
    const fresh = await regenerateHandler({
      url,
      domain,
      oldCss,
      mismatchedSelectors: check.mismatchedSelectors,
      note,
    });
    // 3. Replace the domain's rules with the fresh revision. The old rules
    // were just backed up to version history, so removing them is undoable;
    // appending instead would leave the broken selectors injecting forever.
    for (const rule of domainRules.rules) {
      await deleteRule(domain, rule.id);
    }
    await upsertRule(domain, {
      name: fresh.label || 'Auto-healed style',
      pathPattern: '*',
      css: fresh.css,
    });
    await pushVersion(domain, `Auto-heal: ${fresh.label || 're-styled'}`, 'heal');
    emitNotice({
      kind: 'healed',
      domain,
      url,
      detail: `Auto-fixed ${domain}: regenerated styles after detecting ${check.mismatchedSelectors.length} stale selectors. Previous version kept in history.`,
      at: Date.now(),
    });
    return { status: 'healed', cssBytes: fresh.css.length, label: fresh.label };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    emitNotice({ kind: 'failed', domain, url, detail: `Auto-heal failed: ${error}`, at: Date.now() });
    return { status: 'failed', error };
  }
}

/** Approve an `ask`-mode proposal: runs the same heal pipeline immediately. */
export async function approveProposal(proposalId: string): Promise<HealOutcome> {
  const all = await readProposals();
  const proposal = all.find((p) => p.id === proposalId);
  if (!proposal) return { status: 'failed', error: `Unknown proposal ${proposalId}` };
  await writeProposals(all.filter((p) => p.id !== proposalId));
  const settings = await getHealSettings();
  return healBroken(proposal.url, proposal.check, proposal.note, { ...settings, action: 'reapply' });
}

export async function dismissProposal(proposalId: string): Promise<boolean> {
  const all = await readProposals();
  const next = all.filter((p) => p.id !== proposalId);
  if (next.length === all.length) return false;
  await writeProposals(next);
  return true;
}

export async function listProposals(): Promise<HealProposal[]> {
  return readProposals();
}

function emitNotice(notice: HealNotice): void {
  // Best-effort fan-out: chrome notification when available + runtime message.
  try {
    const g = globalThis as unknown as {
      chrome?: {
        notifications?: { create(id: string, o: Record<string, unknown>): void };
        runtime?: { sendMessage(m: unknown): void };
      };
    };
    getHealSettings()
      .then((s) => {
        if (!s.notify) return;
        try {
          g.chrome?.notifications?.create(`awm-heal-${notice.at}`, {
            type: 'basic',
            title: 'AI Website Modifier — auto-heal',
            message: notice.detail,
            iconUrl: 'icons/icon48.png',
          });
        } catch {
          /* notifications unavailable */
        }
      })
      .catch(() => undefined);
    try {
      g.chrome?.runtime?.sendMessage({ type: MSG_HEAL_NOTICE, notice });
    } catch {
      /* no listeners */
    }
  } catch {
    /* non-extension context */
  }
  try {
    globalThis.dispatchEvent(new CustomEvent(MSG_HEAL_NOTICE, { detail: notice }));
  } catch {
    /* no DOM */
  }
}
