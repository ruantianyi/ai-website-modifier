import { useState } from 'react';
import { DEFAULT_SETTINGS, ReStyleSettings } from '../../shared/settings';
import { Section } from '../components/Section';
import { ActionButton } from '../components/controls';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PROVIDER_IDS, setApiKey, type ProviderId } from '../../ai/providers';

interface Props {
  replace: (next: ReStyleSettings) => void;
}

type PendingAction = 'keys' | 'settings' | 'all' | null;

const PROVIDERS: ProviderId[] = [...PROVIDER_IDS];

interface ChromeClear {
  storage?: {
    sync?: { clear: () => Promise<void> };
    local?: { clear: () => Promise<void> };
  };
}

function getClearable(): ChromeClear | undefined {
  const g = globalThis as unknown as { chrome?: ChromeClear };
  return g.chrome?.storage ? g.chrome : undefined;
}

function structuredCloneCompat<T>(v: T): T {
  const sc = (globalThis as { structuredClone?: <U>(x: U) => U }).structuredClone;
  if (typeof sc === 'function') return sc(v);
  return JSON.parse(JSON.stringify(v)) as T;
}

/** DangerZone: irreversible destructive actions with type-to-confirm. */
export function DangerZoneSection({ replace }: Props) {
  const [pending, setPending] = useState<PendingAction>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const clearKeys = async () => {
    for (const p of PROVIDERS) await setApiKey(p, '');
    setNotice('All stored API keys were removed.');
  };

  const resetSettings = async () => {
    replace(structuredCloneCompat(DEFAULT_SETTINGS));
    setNotice('Settings were reset to defaults.');
  };

  const clearAll = async () => {
    const chrome = getClearable();
    if (chrome?.storage?.sync) await chrome.storage.sync.clear();
    if (chrome?.storage?.local) await chrome.storage.local.clear();
    try {
      localStorage.clear();
    } catch {
      /* unavailable — ignore */
    }
    replace(structuredCloneCompat(DEFAULT_SETTINGS));
    setNotice('All AI Website Modifier data in this browser was erased. Reload the extension to start fresh.');
  };

  const runPending = async () => {
    const action = pending;
    setPending(null);
    if (!action) return;
    setBusy(true);
    try {
      if (action === 'keys') await clearKeys();
      else if (action === 'settings') await resetSettings();
      else await clearAll();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      id="danger-zone"
      title="Danger Zone"
      description="Irreversible actions. Each one requires typing a confirmation word."
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-4 rounded-lg border border-zinc-800 p-3">
          <div>
            <p className="text-sm font-medium text-zinc-200">Remove all API keys</p>
            <p className="text-xs text-zinc-500">Signs AI Website Modifier out of every cloud provider on this device.</p>
          </div>
          <ActionButton variant="danger" disabled={busy} onClick={() => setPending('keys')}>
            Remove keys…
          </ActionButton>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-lg border border-zinc-800 p-3">
          <div>
            <p className="text-sm font-medium text-zinc-200">Reset settings to defaults</p>
            <p className="text-xs text-zinc-500">Keys and saved styles are kept; every setting returns to default.</p>
          </div>
          <ActionButton variant="danger" disabled={busy} onClick={() => setPending('settings')}>
            Reset settings…
          </ActionButton>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <div>
            <p className="text-sm font-medium text-red-200">Erase all AI Website Modifier data</p>
            <p className="text-xs text-zinc-500">Wipes settings, keys, styles, history, and caches in this browser.</p>
          </div>
          <ActionButton variant="danger" disabled={busy} onClick={() => setPending('all')}>
            Erase everything…
          </ActionButton>
        </div>
      </div>
      {notice && <p className="text-sm text-emerald-300">{notice}</p>}

      {pending === 'keys' && (
        <ConfirmDialog
          title="Remove all API keys?"
          body="AI Website Modifier will lose access to every cloud provider until you add new keys. Local models keep working."
          confirmWord="REMOVE"
          confirmLabel="Remove keys"
          onConfirm={() => void runPending()}
          onCancel={() => setPending(null)}
        />
      )}
      {pending === 'settings' && (
        <ConfirmDialog
          title="Reset all settings?"
          body="Every setting on this page returns to its default value. Keys and saved styles are kept."
          confirmWord="RESET"
          confirmLabel="Reset settings"
          onConfirm={() => void runPending()}
          onCancel={() => setPending(null)}
        />
      )}
      {pending === 'all' && (
        <ConfirmDialog
          title="Erase ALL AI Website Modifier data?"
          body="This permanently deletes settings, API keys, saved styles, history, and caches. This cannot be undone."
          confirmWord="ERASE"
          confirmLabel="Erase everything"
          onConfirm={() => void runPending()}
          onCancel={() => setPending(null)}
        />
      )}
    </Section>
  );
}
