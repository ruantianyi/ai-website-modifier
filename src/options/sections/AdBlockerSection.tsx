import { useEffect, useState } from 'react';
import {
  effectiveBlockingFor,
  getAdblockSettings,
  setAdblockSettings,
  type AdblockMode,
  type AdblockSettings,
} from '../../adblock/modes';
import { K, normalizeDomain } from '../../storage/keys';
import { store } from '../../storage/store';
import { Section, SettingRow } from '../components/Section';
import { ActionButton, RadioGroup, StoreStatusLine, TextField, Toggle } from '../components/controls';
import { getAdBlockStats, type AdBlockStats } from '../../shared/messaging';

type LocalStatus = 'loading' | 'ready' | 'saving' | 'error';

const MODE_OPTIONS: Array<{ value: AdblockMode; label: string; hint?: string }> = [
  { value: 'off', label: 'Off', hint: 'No blocking. Your saved styles still apply.' },
  {
    value: 'light',
    label: 'Light — blocklists only',
    hint: 'Block ad and tracker requests with static rules. Never breaks pages.',
  },
  {
    value: 'aggressive',
    label: 'Aggressive — blocklists + AI clutter',
    hint: 'Also hides cookie walls, popups and clutter with the on-device model.',
  },
];

/**
 * AdBlocker: network blocklists plus AI cosmetic clutter hiding.
 * Bound to src/adblock/modes.ts — the same store the blocking layer reads.
 */
export function AdBlockerSection() {
  const [settings, setSettings] = useState<AdblockSettings | null>(null);
  const [status, setStatus] = useState<LocalStatus>('loading');
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const [stats, setStats] = useState<AdBlockStats | null>(null);
  const [probeUrl, setProbeUrl] = useState('');
  const [probe, setProbe] = useState<{ network: boolean; cosmetic: boolean; reason: string } | null>(null);
  const [probing, setProbing] = useState(false);

  useEffect(() => {
    let alive = true;
    getAdblockSettings().then(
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
    getAdBlockStats().then(
      (s) => {
        if (alive) setStats(s);
      },
      () => undefined,
    );
    const unsubscribe = store.onChange((changes) => {
      if (K.adblockSettings in changes) {
        void getAdblockSettings().then(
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

  const save = (patch: Partial<AdblockSettings>) => {
    setStatus('saving');
    void setAdblockSettings(patch).then(
      (next) => {
        setSettings(next);
        setStatus('ready');
      },
      () => setStatus('error'),
    );
  };

  const addHost = () => {
    const host = normalizeDomain(draft);
    if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) {
      setDraftError('Enter a valid hostname, e.g. example.com');
      return;
    }
    if (!settings) return;
    if (settings.allowlist.includes(host)) {
      setDraftError('That host is already allowlisted.');
      return;
    }
    setDraftError(null);
    setDraft('');
    save({ allowlist: [...settings.allowlist, host].sort() });
  };

  const runProbe = () => {
    const raw = probeUrl.trim() || 'https://example.com/';
    const url = raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`;
    setProbing(true);
    void effectiveBlockingFor(url).then(
      (r) => {
        setProbe(r);
        setProbing(false);
      },
      () => {
        setProbe({ network: false, cosmetic: false, reason: 'invalid-url' });
        setProbing(false);
      },
    );
  };

  if (!settings) {
    return (
      <Section
        id="adblocker"
        title="AdBlocker"
        description="Block ads, trackers, and clutter while restyles are active."
      >
        <StoreStatusLine status={status} />
      </Section>
    );
  }

  return (
    <Section
      id="adblocker"
      title="AdBlocker"
      description="Block ads, trackers, and clutter while restyles are active."
    >
      <div>
        <p id="ab-mode-label" className="text-sm font-medium text-zinc-200">
          Blocking mode
        </p>
        <div className="mt-2" aria-labelledby="ab-mode-label">
          <RadioGroup
            label="Blocking mode"
            value={settings.mode}
            options={MODE_OPTIONS}
            layout="stacked"
            onChange={(v) => save({ mode: v })}
          />
        </div>
      </div>

      <SettingRow
        label="AI clutter removal"
        hint="Use the on-device model to hide cookie walls, newsletter popups and overlay clutter. Only applies in Aggressive mode; login, checkout and video pages are never touched."
        htmlFor="ab-cosmetic"
        control={
          <Toggle
            id="ab-cosmetic"
            label="AI clutter removal"
            checked={settings.cosmeticEnabled}
            disabled={settings.mode !== 'aggressive'}
            onChange={(v) => save({ cosmeticEnabled: v })}
          />
        }
      />

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">Blocked so far</p>
        {stats ? (
          <dl className="mt-2 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-md bg-zinc-900 p-2">
              <dt className="text-[11px] text-zinc-500">Requests</dt>
              <dd className="font-mono text-lg font-bold text-emerald-300">{stats.blockedRequests}</dd>
            </div>
            <div className="rounded-md bg-zinc-900 p-2">
              <dt className="text-[11px] text-zinc-500">Trackers</dt>
              <dd className="font-mono text-lg font-bold text-emerald-300">{stats.blockedTrackers}</dd>
            </div>
            <div className="rounded-md bg-zinc-900 p-2">
              <dt className="text-[11px] text-zinc-500">Cosmetic</dt>
              <dd className="font-mono text-lg font-bold text-emerald-300">{stats.cosmeticHides}</dd>
            </div>
          </dl>
        ) : (
          <p className="mt-1 text-xs text-zinc-500">Loading statistics…</p>
        )}
      </div>

      <div>
        <p className="text-sm font-medium text-zinc-200">Allowlist</p>
        <p className="mt-0.5 text-xs text-zinc-500">
          These sites are never filtered — no request blocking, no clutter hiding. Support creators you love.
        </p>
        <div className="mt-2 flex items-center gap-2">
          <TextField label="Add allowlisted host" value={draft} onChange={setDraft} placeholder="example.com" mono />
          <ActionButton onClick={addHost}>Add</ActionButton>
        </div>
        {draftError && <p className="mt-1 text-xs text-amber-400">{draftError}</p>}
        {settings.allowlist.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {settings.allowlist.map((host: string) => (
              <li
                key={host}
                className="flex items-center gap-1 rounded-full bg-zinc-800 py-0.5 pl-2.5 pr-1 font-mono text-xs text-zinc-200"
              >
                {host}
                <button
                  type="button"
                  aria-label={`Remove ${host} from allowlist`}
                  onClick={() => save({ allowlist: settings.allowlist.filter((h: string) => h !== host) })}
                  className="rounded-full px-1.5 text-zinc-500 hover:bg-zinc-700 hover:text-white"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-zinc-500">Allowlist is empty — every site is filtered.</p>
        )}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">Test a URL</p>
        <p className="mt-0.5 text-xs text-zinc-500">
          Preview what the current mode, allowlist and protected-page rules do to a page.
        </p>
        <div className="mt-2 flex items-center gap-2">
          <TextField label="URL to test" value={probeUrl} onChange={setProbeUrl} placeholder="https://example.com/article" mono />
          <ActionButton onClick={runProbe} disabled={probing}>
            {probing ? '…' : 'Check'}
          </ActionButton>
        </div>
        {probe && (
          <p className="mt-2 font-mono text-xs text-zinc-300">
            network blocking: {probe.network ? 'ON' : 'off'} · AI clutter:{' '}
            {probe.cosmetic ? 'ON' : 'off'} · reason: {probe.reason}
          </p>
        )}
      </div>

      <StoreStatusLine status={status} />
    </Section>
  );
}
