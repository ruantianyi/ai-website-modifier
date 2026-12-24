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
import { ActionButton, RadioGroup, Select, StoreStatusLine, TextField, Toggle } from '../components/controls';
import { FeatureModelPicker } from '../components/FeatureModelPicker';
import { getAdBlockStats, type AdBlockStats } from '../../shared/messaging';
import {
  loadSettings,
  onSettingsChanged,
  saveSettings,
  type FeatureModelChoice,
  type ReStyleSettings,
} from '../../shared/settings';
import { consentValid, featureUsesCloud } from '../../shared/featureModels';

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

  const persistV1 = (next: ReStyleSettings) => {
    setV1(next);
    void saveSettings(next).catch(() => undefined);
  };

  const saveVision = (patch: { enabled?: boolean; consentOnline?: boolean; consentAt?: number; minConfidence?: number }) => {
    if (!v1) return;
    const vision = { ...v1.adBlocker.aiVision, ...patch };
    // Granting consent stamps the time; dropping it clears both + disables.
    if (patch.consentOnline === true && patch.consentAt === undefined) {
      vision.consentAt = Date.now();
    }
    if (patch.consentOnline === false) {
      vision.enabled = false;
      delete vision.consentAt;
    }
    persistV1({ ...v1, adBlocker: { ...v1.adBlocker, aiVision: vision } });
  };

  const saveAdVisionModel = (choice: FeatureModelChoice) => {
    if (!v1) return;
    persistV1({ ...v1, featureModels: { ...v1.featureModels, adVision: choice } });
  };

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
        <p id="ab-mode-label" className="text-sm font-medium text-black">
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

      {v1 && (
        <div className="rounded-lg border border-zinc-300 bg-white p-3">
          <p className="text-sm font-medium text-black">AI visual ad detection</p>
          <p className="mt-0.5 text-xs text-black">
            Additional AI pass: looks at a screenshot of the page plus suspicious elements and
            hides likely ads. Runs after the normal filters.
          </p>
          <div className="mt-3 space-y-3">
            <SettingRow
              label="Enable AI visual detection"
              hint="Requires cosmetic filtering to be active on the page."
              htmlFor="ab-vision-enabled"
              control={
                <Toggle
                  id="ab-vision-enabled"
                  label="Enable AI visual detection"
                  checked={v1.adBlocker.aiVision.enabled}
                  disabled={featureUsesCloud(v1, 'adVision') && !v1.adBlocker.aiVision.consentOnline}
                  onChange={(v) => saveVision({ enabled: v })}
                />
              }
            />
            <FeatureModelPicker
              label="Model for AI ad detection"
              value={v1.featureModels.adVision}
              onChange={saveAdVisionModel}
            />
            <SettingRow
              label="Confidence threshold"
              hint="Lower hides more (more false alarms); higher hides less (safer)."
              htmlFor="ab-vision-confidence"
              control={
                <Select
                  id="ab-vision-confidence"
                  label="Confidence threshold"
                  value={String(v1.adBlocker.aiVision.minConfidence)}
                  options={[
                    { value: '0.6', label: 'Hide more (more false alarms)' },
                    { value: '0.75', label: 'Balanced' },
                    { value: '0.9', label: 'Hide less (safer)' },
                  ]}
                  onChange={(v) => saveVision({ minConfidence: Number(v) })}
                />
              }
            />
            {featureUsesCloud(v1, 'adVision') ? (
              <div className="rounded-lg border border-red-400 bg-red-100 p-3">
                <p className="text-xs font-medium text-black">
                  Warning: this feature sends your screen online. With an API-key model, a
                  screenshot of everything visible on the page - text, images and private
                  content - is sent to the provider on every page where this runs.
                </p>
                <label className="mt-2 flex items-start gap-2 text-xs text-black">
                  <input
                    type="checkbox"
                    checked={v1.adBlocker.aiVision.consentOnline}
                    onChange={(e) => saveVision({ consentOnline: e.target.checked })}
                    className="mt-0.5"
                  />
                  I understand screenshots of my screen will be sent online
                </label>
                {consentValid(v1.adBlocker.aiVision) && typeof v1.adBlocker.aiVision.consentAt === 'number' ? (
                  <p className="text-xs text-black">
                    Consent given - you will be asked again after{' '}
                    {new Date(v1.adBlocker.aiVision.consentAt + 30 * 24 * 3600 * 1000).toLocaleDateString()}.
                  </p>
                ) : (
                  v1.adBlocker.aiVision.enabled && (
                    <p className="rounded bg-amber-100 px-1 text-xs text-black">
                      Consent expired or missing - AI detection is paused until you tick the box again.
                    </p>
                  )
                )}
              </div>
            ) : (
              <p className="rounded-lg bg-zinc-100 p-3 text-xs text-black">
                On-device model: screenshots never leave this browser.
              </p>
            )}
          </div>
        </div>
      )}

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

      <div className="rounded-lg border border-zinc-300 bg-white p-3">
        <p className="text-sm font-medium text-black">Blocked so far</p>
        {stats ? (
          <dl className="mt-2 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-md bg-zinc-100 p-2">
              <dt className="text-[11px] text-black">Requests</dt>
              <dd className="font-mono text-lg font-bold text-black">{stats.blockedRequests}</dd>
            </div>
            <div className="rounded-md bg-zinc-100 p-2">
              <dt className="text-[11px] text-black">Trackers</dt>
              <dd className="font-mono text-lg font-bold text-black">{stats.blockedTrackers}</dd>
            </div>
            <div className="rounded-md bg-zinc-100 p-2">
              <dt className="text-[11px] text-black">Cosmetic</dt>
              <dd className="font-mono text-lg font-bold text-black">{stats.cosmeticHides}</dd>
            </div>
          </dl>
        ) : (
          <p className="mt-1 text-xs text-black">Loading statistics…</p>
        )}
      </div>

      <div>
        <p className="text-sm font-medium text-black">Allowlist</p>
        <p className="mt-0.5 text-xs text-black">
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
                className="flex items-center gap-1 rounded-full bg-zinc-200 py-0.5 pl-2.5 pr-1 font-mono text-xs text-black"
              >
                {host}
                <button
                  type="button"
                  aria-label={`Remove ${host} from allowlist`}
                  onClick={() => save({ allowlist: settings.allowlist.filter((h: string) => h !== host) })}
                  className="rounded-full px-1.5 text-black hover:bg-zinc-700 hover:text-white"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-black">Allowlist is empty — every site is filtered.</p>
        )}
      </div>

      <div className="rounded-lg border border-zinc-300 bg-white p-3">
        <p className="text-sm font-medium text-black">Test a URL</p>
        <p className="mt-0.5 text-xs text-black">
          Preview what the current mode, allowlist and protected-page rules do to a page.
        </p>
        <div className="mt-2 flex items-center gap-2">
          <TextField label="URL to test" value={probeUrl} onChange={setProbeUrl} placeholder="https://example.com/article" mono />
          <ActionButton onClick={runProbe} disabled={probing}>
            {probing ? '…' : 'Check'}
          </ActionButton>
        </div>
        {probe && (
          <p className="mt-2 font-mono text-xs text-black">
            network blocking: {probe.network ? 'ON' : 'off'} · AI clutter:{' '}
            {probe.cosmetic ? 'ON' : 'off'} · reason: {probe.reason}
          </p>
        )}
      </div>

      <StoreStatusLine status={status} />
    </Section>
  );
}
