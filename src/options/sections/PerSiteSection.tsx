import { useState } from 'react';
import type { PerSiteEntry, ReStyleSettings } from '../../shared/settings';
import { Section, SettingRow } from '../components/Section';
import { ActionButton, TextField, Toggle } from '../components/controls';
import { getActiveTab } from '../../shared/messaging';

type UpdateFn = <K extends keyof ReStyleSettings>(section: K, patch: Partial<ReStyleSettings[K]>) => void;

interface Props {
  settings: ReStyleSettings;
  update: UpdateFn;
}

function normalizeHost(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  const host = v.includes('://')
    ? (() => {
        try {
          return new URL(v).hostname;
        } catch {
          return '';
        }
      })()
    : v.split('/')[0];
  if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  return host;
}

/** PerSite: per-host overrides for ReStyle, Auto-Heal, and AdBlock. */
export function PerSiteSection({ settings, update }: Props) {
  const s = settings.perSite;
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const setSites = (sites: PerSiteEntry[]) => update('perSite', { sites });

  const addSite = (raw: string) => {
    const host = normalizeHost(raw);
    if (!host) {
      setError('Enter a valid hostname, e.g. example.com');
      return;
    }
    if (s.sites.some((x) => x.host === host)) {
      setError('That site already has a rule.');
      return;
    }
    setError(null);
    setDraft('');
    setSites([...s.sites, { host, restyleEnabled: true, autoHeal: true, adBlock: true, note: '' }].sort((a, b) => a.host.localeCompare(b.host)));
  };

  const patchSite = (host: string, patch: Partial<PerSiteEntry>) => {
    setSites(s.sites.map((x) => (x.host === host ? { ...x, ...patch } : x)));
  };

  const addCurrentTab = async () => {
    const tab = await getActiveTab();
    if (!tab?.url) {
      setError('No active tab URL found.');
      return;
    }
    addSite(tab.url);
  };

  return (
    <Section
      id="per-site"
      title="Per-Site Rules"
      description="Override extension behavior per website. Rules beat the global defaults."
    >
      <SettingRow
        label="Restyling enabled by default"
        hint="Applies to sites without an explicit rule below."
        htmlFor="ps-default"
        control={
          <Toggle
            id="ps-default"
            label="Restyling enabled by default"
            checked={s.defaultEnabled}
            onChange={(v) => update('perSite', { defaultEnabled: v })}
          />
        }
      />

      <div className="flex items-center gap-2">
        <TextField label="Add site rule" value={draft} onChange={setDraft} placeholder="example.com" mono />
        <ActionButton variant="primary" onClick={() => addSite(draft)}>
          Add site
        </ActionButton>
        <ActionButton onClick={() => void addCurrentTab()} title="Add a rule for the current tab's site">
          Use current tab
        </ActionButton>
      </div>
      {error && <p className="text-xs text-amber-400">{error}</p>}

      {s.sites.length === 0 ? (
        <p className="text-sm text-zinc-500">No per-site rules yet. Add one above to customize a specific site.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-800 bg-zinc-950 text-xs uppercase tracking-wide text-zinc-500">
                <th className="px-3 py-2 font-semibold">Site</th>
                <th className="px-3 py-2 font-semibold">Restyle</th>
                <th className="px-3 py-2 font-semibold">Auto-Heal</th>
                <th className="px-3 py-2 font-semibold">AdBlock</th>
                <th className="px-3 py-2 font-semibold">Note</th>
                <th className="px-3 py-2 font-semibold">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {s.sites.map((site) => (
                <tr key={site.host} className="border-b border-zinc-800/60 last:border-0">
                  <td className="px-3 py-2 font-mono text-xs text-zinc-200">{site.host}</td>
                  <td className="px-3 py-2">
                    <Toggle label={`Restyle on ${site.host}`} checked={site.restyleEnabled} onChange={(v) => patchSite(site.host, { restyleEnabled: v })} />
                  </td>
                  <td className="px-3 py-2">
                    <Toggle label={`Auto-Heal on ${site.host}`} checked={site.autoHeal} onChange={(v) => patchSite(site.host, { autoHeal: v })} />
                  </td>
                  <td className="px-3 py-2">
                    <Toggle label={`AdBlock on ${site.host}`} checked={site.adBlock} onChange={(v) => patchSite(site.host, { adBlock: v })} />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Note for ${site.host}`}
                      value={site.note}
                      maxLength={100}
                      onChange={(e) => patchSite(site.host, { note: e.target.value.slice(0, 100) })}
                      placeholder="optional note"
                      className="w-28 rounded-md border border-zinc-800 bg-zinc-950 px-1.5 py-1 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-violet-500 focus:outline-none"
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      aria-label={`Remove rule for ${site.host}`}
                      onClick={() => setSites(s.sites.filter((x) => x.host !== site.host))}
                      className="rounded px-1.5 py-0.5 text-xs text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                    >
                      🗑
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
