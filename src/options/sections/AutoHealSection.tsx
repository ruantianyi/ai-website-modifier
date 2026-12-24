import { useEffect, useState } from 'react';
import {
  getHealSettings,
  setHealSettings,
  type HealAction,
  type HealCadence,
  type HealSettings,
} from '../../heal/settings';
import type { HealProposal } from '../../heal/runner';
import { K } from '../../storage/keys';
import { store } from '../../storage/store';
import { Section, SettingRow } from '../components/Section';
import { ActionButton, RadioGroup, StoreStatusLine, Toggle } from '../components/controls';
import { FeatureModelPicker } from '../components/FeatureModelPicker';
import {
  loadSettings,
  onSettingsChanged,
  saveSettings,
  type FeatureModelChoice,
  type ReStyleSettings,
} from '../../shared/settings';
import { listConfiguredProviders } from '../../ai/providers';
import { RAM_TIER_LABELS, detectRamTier, recommendModels } from '../../ai/localModels';

type LocalStatus = 'loading' | 'ready' | 'saving' | 'error';

const CADENCE_OPTIONS: Array<{ value: HealCadence; label: string; hint?: string }> = [
  { value: 'every-visit', label: 'Every visit', hint: 'Check on every page load (most thorough).' },
  { value: 'daily', label: 'Daily', hint: 'Check at most once per day per site.' },
  { value: 'weekly', label: 'Weekly', hint: 'Check at most once per week per site.' },
];

const ACTION_OPTIONS: Array<{ value: HealAction; label: string; hint?: string }> = [
  { value: 'reapply', label: 'Auto-apply', hint: 'Apply high-confidence fixes immediately.' },
  { value: 'ask', label: 'Ask first', hint: 'Show each fix and let you approve it.' },
];

/** Best-effort runtime call (promise-or-callback, chrome.* or browser.*). */
async function runtimeCall<T>(message: Record<string, unknown>): Promise<T> {
  const g = globalThis as unknown as {
    browser?: { runtime?: { sendMessage?: (m: unknown) => Promise<T> } };
    chrome?: { runtime?: { sendMessage?: (...a: unknown[]) => unknown } };
  };
  if (g.browser?.runtime?.sendMessage) return g.browser.runtime.sendMessage(message);
  const chromeRuntime = g.chrome?.runtime;
  const send = chromeRuntime?.sendMessage;
  if (!chromeRuntime || typeof send !== 'function') {
    throw new Error('Extension runtime unavailable.');
  }
  return new Promise<T>((resolve, reject) => {
    try {
      const maybe = send.call(chromeRuntime, message, (response: unknown) => {
        const lastError = (
          g.chrome?.runtime as unknown as { lastError?: { message?: string } }
        )?.lastError;
        if (lastError) reject(new Error(lastError.message ?? 'Request failed.'));
        else resolve(response as T);
      });
      if (maybe && typeof (maybe as Promise<T>).then === 'function') {
        (maybe as Promise<T>).then(resolve, reject);
      }
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/**
 * Auto-Heal: detect restyles broken by site updates and repair them.
 * Bound to src/heal/settings.ts — the same store the heal runner reads.
 */
export function AutoHealSection() {
  const [settings, setSettings] = useState<HealSettings | null>(null);
  const [status, setStatus] = useState<LocalStatus>('loading');
  const [diag, setDiag] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [proposals, setProposals] = useState<HealProposal[]>([]);
  const [proposalBusy, setProposalBusy] = useState<string | null>(null);
  const [proposalMsg, setProposalMsg] = useState<string | null>(null);
  const [v1, setV1] = useState<ReStyleSettings | null>(null);

  useEffect(() => {
    let alive = true;
    loadSettings().then(
      (s) => {
        if (alive) setV1(s);
      },
      () => undefined,
    );
    const unsubscribe = onSettingsChanged((next) => {
      if (alive) setV1(next);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  const saveHealModel = (choice: FeatureModelChoice) => {
    if (!v1) return;
    const next = { ...v1, featureModels: { ...v1.featureModels, heal: choice } };
    setV1(next);
    void saveSettings(next).catch(() => undefined);
  };

  useEffect(() => {
    let alive = true;
    getHealSettings().then(
      (s) => {
        if (alive) {
          setSettings(s);
          setStatus('ready');
        }
      },
      () => {
        if (alive) setStatus('error');
      },
    );
    const unsubscribe = store.onChange((changes) => {
      if (K.healSettings in changes) {
        void getHealSettings().then(
          (s) => {
            if (alive) {
              setSettings(s);
              setStatus('ready');
            }
          },
          () => undefined,
        );
      }
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  const save = (patch: Partial<HealSettings>) => {
    setStatus('saving');
    void setHealSettings(patch).then(
      (next) => {
        setSettings(next);
        setStatus('ready');
      },
      () => setStatus('error'),
    );
  };

  const refreshProposals = () => {
    void runtimeCall<HealProposal[]>({ type: 'AWM_HEAL_PROPOSALS' }).then(
      (list) => setProposals(Array.isArray(list) ? list : []),
      () => undefined,
    );
  };

  useEffect(() => {
    refreshProposals();
    const id = globalThis.setInterval(refreshProposals, 5000);
    return () => globalThis.clearInterval(id);
  }, []);

  const approveProposal = (id: string) => {
    setProposalBusy(id);
    setProposalMsg(null);
    void runtimeCall<{ status?: string; error?: string }>({ type: 'AWM_HEAL_APPROVE', id }).then(
      (outcome) => {
        setProposalBusy(null);
        if (outcome?.status === 'healed') {
          setProposalMsg('Fix applied — the site was re-styled and the old version kept.');
        } else {
          setProposalMsg(outcome?.error ?? 'The fix could not be applied.');
        }
        refreshProposals();
      },
      (err: unknown) => {
        setProposalBusy(null);
        setProposalMsg(err instanceof Error ? err.message : String(err));
      },
    );
  };

  const dismissProposal = (id: string) => {
    setProposalBusy(id);
    void runtimeCall({ type: 'AWM_HEAL_DISMISS', id }).then(
      () => {
        setProposalBusy(null);
        refreshProposals();
      },
      () => setProposalBusy(null),
    );
  };

  const runDiagnostics = () => {
    setChecking(true);
    setDiag(null);
    void (async () => {
      try {
        const providers = await listConfiguredProviders();
        const tier = detectRamTier();
        const local = recommendModels(tier);
        const lines = [
          `Device RAM tier: ${RAM_TIER_LABELS[tier]} — ${local.length} local model(s) fit this device.`,
          providers.length > 0
            ? `Cloud providers ready: ${providers.join(', ')}.`
            : 'No cloud providers configured — healing uses the on-device model only.',
        ];
        if (settings) {
          lines.push(
            settings.enabled
              ? `Auto-Heal is ON (${settings.cadence === 'every-visit' ? 'every visit' : settings.cadence}, ${settings.action === 'reapply' ? 'auto-apply' : 'ask-first'}${settings.notify ? ', notifications on' : ', silent'}).`
              : 'Auto-Heal is OFF — broken restyles are reported but not repaired.',
          );
        }
        setDiag(lines.join('\n'));
      } catch (err) {
        setDiag(`Diagnostics failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setChecking(false);
      }
    })();
  };

  if (!settings) {
    return (
      <Section
        id="auto-heal"
        title="Auto-Heal"
        description="Detect restyles that break after a site updates, and repair them automatically."
      >
        <StoreStatusLine status={status} />
      </Section>
    );
  }

  return (
    <Section
      id="auto-heal"
      title="Auto-Heal"
      description="Detect restyles that break after a site updates, and repair them automatically."
    >
      <SettingRow
        label="Enable Auto-Heal"
        hint="Watch applied restyles and repair selectors or CSS that stop matching."
        htmlFor="ah-enabled"
        control={
          <Toggle
            id="ah-enabled"
            label="Enable Auto-Heal"
            checked={settings.enabled}
            onChange={(v) => save({ enabled: v })}
          />
        }
      />
      <SettingRow
        label="Check frequency"
        hint="How often each site is re-checked for breakage."
        htmlFor="ah-cadence"
        control={
          <RadioGroup
            id="ah-cadence"
            label="Check frequency"
            value={settings.cadence}
            options={CADENCE_OPTIONS}
            disabled={!settings.enabled}
            onChange={(v) => save({ cadence: v })}
          />
        }
      />
      <SettingRow
        label="Fix approval"
        hint="Auto-apply repairs immediately, or review each fix before it lands."
        htmlFor="ah-action"
        control={
          <RadioGroup
            id="ah-action"
            label="Fix approval"
            value={settings.action}
            options={ACTION_OPTIONS}
            disabled={!settings.enabled}
            onChange={(v) => save({ action: v })}
          />
        }
      />
      {v1 && (
        <FeatureModelPicker label="Model for auto-heal" value={v1.featureModels.heal} onChange={saveHealModel} />
      )}
      <SettingRow
        label="Notify on heal"
        hint="Show a notice whenever a fix is applied or proposed."
        htmlFor="ah-notify"
        control={
          <Toggle
            id="ah-notify"
            label="Notify on heal"
            checked={settings.notify}
            disabled={!settings.enabled}
            onChange={(v) => save({ notify: v })}
          />
        }
      />
      <div className="flex items-center gap-2 pt-1">
        <ActionButton onClick={runDiagnostics} disabled={checking}>
          {checking ? 'Checking…' : 'Run diagnostics'}
        </ActionButton>
      </div>
      {diag && (
        <pre className="whitespace-pre-wrap rounded-lg border border-zinc-300 bg-white p-3 font-mono text-xs leading-relaxed text-black">
          {diag}
        </pre>
      )}
      <div className="rounded-lg border border-zinc-300 bg-white p-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium text-black">Pending fixes (ask-first mode)</p>
          <ActionButton onClick={refreshProposals}>Refresh</ActionButton>
        </div>
        {proposals.length === 0 ? (
          <p className="mt-1 text-xs text-black">
            No fixes waiting for approval. Broken styles appear here when “Ask first” is selected above.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {proposals.map((p) => (
              <li key={p.id} className="rounded-md border border-zinc-300 bg-zinc-100 p-2">
                <p className="text-xs font-semibold text-black">{p.domain}</p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-black" title={p.url}>
                  {p.url}
                </p>
                <p className="mt-0.5 text-[11px] text-black">
                  {p.check.mismatchedSelectors.length} stale selector(s)
                  {p.note ? ` · “${p.note}”` : ''} ·{' '}
                  {new Date(p.createdAt).toLocaleString()}
                </p>
                <div className="mt-2 flex gap-2">
                  <ActionButton
                    variant="primary"
                    disabled={proposalBusy === p.id}
                    onClick={() => approveProposal(p.id)}
                  >
                    {proposalBusy === p.id ? 'Working…' : 'Approve & fix'}
                  </ActionButton>
                  <ActionButton disabled={proposalBusy === p.id} onClick={() => dismissProposal(p.id)}>
                    Dismiss
                  </ActionButton>
                </div>
              </li>
            ))}
          </ul>
        )}
        {proposalMsg && <p className="mt-2 text-xs text-black">{proposalMsg}</p>}
      </div>
      <StoreStatusLine status={status} />
    </Section>
  );
}
