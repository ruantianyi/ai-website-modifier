import { useEffect, useState } from 'react';
import { useSettings, type SaveState } from '../shared/useSettings';
import { getCommandShortcut, getExtensionVersion } from '../shared/messaging';
import { AutoHealSection } from './sections/AutoHealSection';
import { AdBlockerSection } from './sections/AdBlockerSection';
import { AIModelSection } from './sections/AIModelSection';
import { AccountSection } from './sections/AccountSection';
import { AutoBrowseSection } from './sections/AutoBrowseSection';
import { SharingSection } from './sections/SharingSection';
import { AppearanceSection } from './sections/AppearanceSection';
import { PerSiteSection } from './sections/PerSiteSection';
import { BackupSection } from './sections/BackupSection';
import { DangerZoneSection } from './sections/DangerZoneSection';

const NAV = [
  { id: 'auto-heal', label: 'Auto-Heal', icon: '🩹' },
  { id: 'adblocker', label: 'AdBlocker', icon: '🛡' },
  { id: 'ai-model', label: 'Models', icon: '🤖' },
  { id: 'account', label: 'Account', icon: '👤' },
  { id: 'auto-browse', label: 'Auto Browse', icon: '🕵️' },
  { id: 'sharing', label: 'Sharing', icon: '🔗' },
  { id: 'appearance', label: 'Appearance', icon: '🎨' },
  { id: 'per-site', label: 'Per-Site', icon: '🌐' },
  { id: 'backup', label: 'Backup', icon: '💾' },
  { id: 'danger-zone', label: 'Danger Zone', icon: '⚠️' },
] as const;

type NavId = (typeof NAV)[number]['id'];

function SaveBadge({ state }: { state: SaveState }) {
  const styles: Record<SaveState, string> = {
    loading: 'bg-zinc-800 text-zinc-400',
    clean: 'bg-zinc-800 text-zinc-400',
    dirty: 'bg-amber-500/15 text-amber-300',
    saving: 'bg-amber-500/15 text-amber-300',
    saved: 'bg-emerald-500/15 text-emerald-300',
    error: 'bg-red-500/15 text-red-300',
  };
  const labels: Record<SaveState, string> = {
    loading: 'Loading…',
    clean: 'All changes saved',
    dirty: 'Unsaved changes…',
    saving: 'Saving…',
    saved: '✓ Saved',
    error: 'Save failed',
  };
  return (
    <span role="status" className={`rounded-full px-2.5 py-1 text-xs font-semibold ${styles[state]}`}>
      {labels[state]}
    </span>
  );
}

export function Options() {
  const { settings, saveState, update, replace } = useSettings();
  const [active, setActive] = useState<NavId>('auto-heal');
  const [shortcut, setShortcut] = useState<string | null>(null);

  useEffect(() => {
    getCommandShortcut().then(setShortcut, () => undefined);
    // Deep-link support: options.html#ai-model scrolls to that section.
    const hash = globalThis.location?.hash?.replace('#', '') ?? '';
    if (NAV.some((n) => n.id === hash)) setActive(hash as NavId);
  }, []);

  useEffect(() => {
    document.getElementById(`section-${active}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [active]);

  if (!settings) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-zinc-400">
        {saveState === 'error' ? 'Could not load settings. Reload this page to retry.' : 'Loading settings…'}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-fuchsia-600 text-sm font-black" aria-hidden="true">
              AI
            </span>
            <div>
              <h1 className="text-base font-bold leading-tight">AI Website Modifier — Settings</h1>
              <p className="text-[11px] leading-tight text-zinc-500">v{getExtensionVersion()}</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden text-[11px] text-zinc-500 sm:block">
              {shortcut ? (
                <>Popup shortcut: <kbd className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-zinc-300">{shortcut}</kbd></>
              ) : (
                <>Set a popup shortcut at chrome://extensions/shortcuts</>
              )}
            </span>
            <SaveBadge state={saveState} />
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-5xl gap-6 px-4 py-6">
        <nav aria-label="Settings sections" className="sticky top-[76px] hidden h-fit w-44 shrink-0 space-y-1 md:block">
          {NAV.map((n) => (
            <button
              key={n.id}
              type="button"
              onClick={() => setActive(n.id)}
              aria-current={active === n.id ? 'true' : undefined}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors ${
                active === n.id
                  ? 'bg-violet-600/20 text-violet-200'
                  : n.id === 'danger-zone'
                    ? 'text-red-400/80 hover:bg-zinc-900 hover:text-red-300'
                    : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100'
              }`}
            >
              <span aria-hidden="true">{n.icon}</span>
              {n.label}
            </button>
          ))}
        </nav>

        {/* Mobile section picker */}
        <div className="mb-4 md:hidden">
          <label htmlFor="options-nav" className="sr-only">Settings section</label>
          <select
            id="options-nav"
            value={active}
            onChange={(e) => setActive(e.target.value as NavId)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100"
          >
            {NAV.map((n) => (
              <option key={n.id} value={n.id}>
                {n.icon} {n.label}
              </option>
            ))}
          </select>
        </div>

        <main className="min-w-0 flex-1 space-y-5">
          {/* Task-4 sections are self-contained: they bind the storage.local
              stores the background/content runners read, with their own save
              status footers. The sections below share the synced settings. */}
          <AutoHealSection />
          <AdBlockerSection />
          <AIModelSection />
          <AccountSection />
          <AutoBrowseSection />
          <SharingSection settings={settings} update={update} />
          <AppearanceSection settings={settings} update={update} />
          <PerSiteSection settings={settings} update={update} />
          <BackupSection settings={settings} update={update} replace={replace} />
          <DangerZoneSection replace={replace} />
          <footer className="pb-8 pt-2 text-center text-xs text-zinc-600">
            AI Website Modifier — restyle any website with AI. Local-first: your data stays in this browser unless you
            sign in to share.
          </footer>
        </main>
      </div>
    </div>
  );
}
