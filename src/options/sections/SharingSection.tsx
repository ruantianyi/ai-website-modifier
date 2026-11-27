import { useEffect, useState } from 'react';
import type { ReStyleSettings, ShareVisibility } from '../../shared/settings';
import { Section, SettingRow } from '../components/Section';
import { ActionButton, Select, TextField, Toggle } from '../components/controls';
import { listSavedStyles, type SavedStyle } from '../../shared/messaging';

type UpdateFn = <K extends keyof ReStyleSettings>(section: K, patch: Partial<ReStyleSettings[K]>) => void;

interface Props {
  settings: ReStyleSettings;
  update: UpdateFn;
}

interface SharePayload {
  app: 'awm-share';
  version: 1;
  visibility: ShareVisibility;
  exportedAt: string;
  includeScreenshots: boolean;
  includePageUrl: boolean;
  styles: SavedStyle[];
}

const DASHBOARD_ORIGINS_KEY = 'awm_dashboard_origins';
const DEFAULT_DASHBOARD_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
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
          chromeRuntime as unknown as { lastError?: { message?: string } }
        ).lastError;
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

interface LocalStorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

function localArea(): LocalStorageArea | null {
  const g = globalThis as unknown as {
    browser?: { storage?: { local?: LocalStorageArea } };
    chrome?: { storage?: { local?: LocalStorageArea } };
  };
  return g.browser?.storage?.local ?? g.chrome?.storage?.local ?? null;
}

async function readOrigins(): Promise<string[]> {
  try {
    const area = localArea();
    if (!area) return [...DEFAULT_DASHBOARD_ORIGINS];
    const out = await area.get(DASHBOARD_ORIGINS_KEY);
    const v = out[DASHBOARD_ORIGINS_KEY];
    if (Array.isArray(v)) {
      const list = v.filter((o): o is string => typeof o === 'string' && !!o.trim());
      if (list.length > 0) return list;
    }
  } catch {
    /* fall through to defaults */
  }
  return [...DEFAULT_DASHBOARD_ORIGINS];
}

async function writeOrigins(origins: string[]): Promise<void> {
  const area = localArea();
  if (!area) throw new Error('Storage unavailable.');
  await area.set({ [DASHBOARD_ORIGINS_KEY]: origins });
}

function normalizeOrigin(raw: string): string | null {
  const v = raw.trim().replace(/\/+$/, '');
  if (!v) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Sharing: export saved styles as portable share files. */
export function SharingSection({ settings, update }: Props) {
  const s = settings.sharing;
  const [styles, setStyles] = useState<SavedStyle[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [syncInfo, setSyncInfo] = useState<{
    state: { configured: boolean; signedIn: boolean; email?: string };
    last: { at: number; pushed: number; pulled: number } | null;
  } | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [origins, setOrigins] = useState<string[]>([]);
  const [originDraft, setOriginDraft] = useState('');
  const [originError, setOriginError] = useState<string | null>(null);

  useEffect(() => {
    listSavedStyles().then((list) => {
      setStyles(list);
      setSelected(Object.fromEntries(list.map((x) => [x.id, true])));
    }, () => undefined);
    runtimeCall<{
      state: { configured: boolean; signedIn: boolean; email?: string };
      last: { at: number; pushed: number; pulled: number } | null;
    }>({ type: 'AWM_SYNC_STATE' }).then(setSyncInfo, () => undefined);
    void readOrigins().then(setOrigins, () => undefined);
  }, []);

  const refreshSync = () => {
    runtimeCall<{
      state: { configured: boolean; signedIn: boolean; email?: string };
      last: { at: number; pushed: number; pulled: number } | null;
    }>({ type: 'AWM_SYNC_STATE' }).then(setSyncInfo, () => undefined);
  };

  const doSyncNow = () => {
    setSyncBusy(true);
    setSyncMsg(null);
    runtimeCall<{ pushed: string[]; pulled: string[]; upToDate: number }>({ type: 'AWM_SYNC_NOW' }).then(
      (summary) => {
        setSyncBusy(false);
        setSyncMsg(
          `Synced: ${summary.pushed.length} pushed, ${summary.pulled.length} pulled, ${summary.upToDate} up to date.`,
        );
        refreshSync();
      },
      (err: unknown) => {
        setSyncBusy(false);
        setSyncMsg(err instanceof Error ? err.message : String(err));
      },
    );
  };

  const addOrigin = () => {
    const origin = normalizeOrigin(originDraft);
    if (!origin) {
      setOriginError('Enter a valid page origin, e.g. https://dashboard.example.com');
      return;
    }
    if (origins.includes(origin)) {
      setOriginError('That origin is already allowed.');
      return;
    }
    const next = [...origins, origin].sort();
    setOriginError(null);
    setOriginDraft('');
    setOrigins(next);
    void writeOrigins(next).catch(() => setOriginError('Could not save — storage unavailable.'));
  };

  const removeOrigin = (origin: string) => {
    const next = origins.filter((o) => o !== origin);
    setOrigins(next);
    void writeOrigins(next).catch(() => undefined);
  };

  const chosen = styles.filter((x) => selected[x.id]);

  const buildPayload = (): SharePayload => ({
    app: 'awm-share',
    version: 1,
    visibility: s.defaultVisibility,
    exportedAt: new Date().toISOString(),
    includeScreenshots: s.includeScreenshots,
    includePageUrl: s.includePageUrl,
    styles: chosen.map((x) => ({ ...x, pageUrl: s.includePageUrl ? x.pageUrl : '' })),
  });

  const copyShare = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(buildPayload(), null, 2));
      setNotice(`Copied ${chosen.length} style(s) to the clipboard as a share file.`);
    } catch {
      setNotice('Clipboard write failed — use Download instead.');
    }
  };

  const downloadShare = () => {
    downloadText(`awm-share-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(buildPayload(), null, 2));
    setNotice(`Downloaded a share file with ${chosen.length} style(s).`);
  };

  return (
    <Section
      id="sharing"
      title="Sharing"
      description="Package saved styles into portable share files you can send to anyone."
    >
      <SettingRow
        label="Default visibility"
        hint="Suggested visibility stamped onto new share files."
        htmlFor="sh-vis"
        control={
          <Select
            id="sh-vis"
            label="Default visibility"
            value={s.defaultVisibility}
            options={[
              { value: 'private', label: 'Private' },
              { value: 'unlisted', label: 'Unlisted' },
              { value: 'public', label: 'Public' },
            ]}
            onChange={(v) => update('sharing', { defaultVisibility: v as ShareVisibility })}
          />
        }
      />
      <SettingRow
        label="Include screenshots"
        hint="Attach before/after screenshots when the exporter supports them."
        htmlFor="sh-shots"
        control={
          <Toggle
            id="sh-shots"
            label="Include screenshots"
            checked={s.includeScreenshots}
            onChange={(v) => update('sharing', { includeScreenshots: v })}
          />
        }
      />
      <SettingRow
        label="Include page URL"
        hint="Record which site each style was made for."
        htmlFor="sh-url"
        control={
          <Toggle id="sh-url" label="Include page URL" checked={s.includePageUrl} onChange={(v) => update('sharing', { includePageUrl: v })} />
        }
      />

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">Styles to share</p>
        {styles.length === 0 ? (
          <p className="mt-1 text-xs text-zinc-500">No saved styles yet — save one from the popup first.</p>
        ) : (
          <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
            {styles.map((x) => (
              <li key={x.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 text-sm text-zinc-300 hover:bg-zinc-900">
                  <input
                    type="checkbox"
                    checked={Boolean(selected[x.id])}
                    onChange={(e) => setSelected((prev) => ({ ...prev, [x.id]: e.target.checked }))}
                    className="h-4 w-4 accent-violet-500"
                  />
                  <span className="min-w-0 flex-1 truncate">{x.name}</span>
                  <span className="shrink-0 font-mono text-[11px] text-zinc-500">{x.css.length} chars</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 flex gap-2">
          <ActionButton variant="primary" disabled={chosen.length === 0} onClick={() => void copyShare()}>
            Copy share file
          </ActionButton>
          <ActionButton disabled={chosen.length === 0} onClick={downloadShare}>
            Download .json
          </ActionButton>
        </div>
        {notice && <p className="mt-2 text-xs text-emerald-300">{notice}</p>}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">Cloud sync</p>
        <p className="mt-0.5 text-xs text-zinc-500">
          {syncInfo
            ? syncInfo.state.signedIn
              ? `Signed in${syncInfo.state.email ? ` as ${syncInfo.state.email}` : ''}. Last-writer-wins per site.${
                  syncInfo.last
                    ? ` Last sync ${new Date(syncInfo.last.at).toLocaleString()} (${syncInfo.last.pushed}↑ ${syncInfo.last.pulled}↓).`
                    : ' Never synced.'
                }`
              : syncInfo.state.configured
                ? 'Cloud configured — sign in from the Account section to sync your styles across devices.'
                : 'Not configured — sync is optional; everything works offline.'
            : 'Loading sync status…'}
        </p>
        <div className="mt-2 flex gap-2">
          <ActionButton disabled={syncBusy || !syncInfo?.state.signedIn} onClick={doSyncNow}>
            {syncBusy ? 'Syncing…' : 'Sync now'}
          </ActionButton>
        </div>
        {syncMsg && <p className="mt-2 text-xs text-zinc-300">{syncMsg}</p>}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">Dashboard webpage control</p>
        <p className="mt-0.5 text-xs text-zinc-500">
          Only these page origins may drive the extension from the dashboard webpage. Local dev
          servers are allowed by default — add your hosted dashboard URL to control the extension
          from anywhere.
        </p>
        <div className="mt-2 flex items-center gap-2">
          <TextField label="Add dashboard origin" value={originDraft} onChange={setOriginDraft} placeholder="https://dashboard.example.com" mono />
          <ActionButton onClick={addOrigin}>Add</ActionButton>
        </div>
        {originError && <p className="mt-1 text-xs text-amber-400">{originError}</p>}
        {origins.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {origins.map((origin) => (
              <li key={origin} className="flex items-center gap-1 rounded-full bg-zinc-800 py-0.5 pl-2.5 pr-1 font-mono text-xs text-zinc-200">
                {origin}
                <button
                  type="button"
                  aria-label={`Remove ${origin}`}
                  onClick={() => removeOrigin(origin)}
                  className="rounded-full px-1.5 text-zinc-500 hover:bg-zinc-700 hover:text-white"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-zinc-500">Using built-in local defaults.</p>
        )}
      </div>
    </Section>
  );
}
