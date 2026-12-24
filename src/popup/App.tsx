import { useEffect, useRef, useState } from 'react';
import type {
  ActiveTabInfo,
  AuthStatus,
  GenerateResult,
  PickedTarget,
  ScopeMode,
  SharedDesign,
  SiteState,
  VersionEntry,
} from './types';
import {
  applySharedDesign,
  cancelGenerate,
  clearPendingTarget,
  clearPreview,
  generateDesign,
  getActiveTab,
  getGenerateProgress,
  getAuthStatus,
  getPendingTarget,
  getSharedDesigns,
  getSiteState,
  listVersions,
  loadDraft,
  openOptionsPage,
  reportBroken,
  type ReportOutcome,
  restoreVersion,
  saveDesign,
  saveDraft,
  setPreview,
  setSiteEnabled,
  siteKeyForUrl,
  startElementPicker,
  undoLastChange,
} from './api';
import { PromptBox } from './components/PromptBox';
import { ModeToggle } from './components/ModeToggle';
import { TargetChip } from './components/TargetChip';
import { GenerateBar } from './components/GenerateBar';
import { SafetyPanel } from './components/SafetyPanel';
import { HistoryDropdown } from './components/HistoryDropdown';
import { AllowlistToggle } from './components/AllowlistToggle';
import { AutoBrowseRow } from './components/AutoBrowseRow';
import { ModFinder } from './components/ModFinder';
import { SharedDesigns } from './components/SharedDesigns';
import { AuthChip } from './components/AuthChip';
import { ReportButton } from './components/ReportButton';
import { SetupGuide } from './components/SetupGuide';

interface Notice {
  kind: 'error' | 'success' | 'info';
  text: string;
}

const NOTICE_STYLES: Record<Notice['kind'], string> = {
  error: 'border-red-500/40 bg-red-500/10 text-red-200',
  success: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200',
  info: 'border-sky-500/40 bg-sky-500/10 text-sky-200',
};

export function App() {
  const [tab, setTab] = useState<ActiveTabInfo | null>(null);
  const [site, setSite] = useState<string | undefined>(undefined);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);

  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<ScopeMode>('page');
  const [target, setTarget] = useState<PickedTarget | null>(null);
  const [picking, setPicking] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [genProgress, setGenProgress] = useState<{ percent: number; status: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const genCancelled = useRef(false);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [previewOn, setPreviewOn] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [undoing, setUndoing] = useState(false);

  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [siteState, setSiteState] = useState<SiteState | null>(null);
  const [siteBusy, setSiteBusy] = useState(false);

  const [shared, setShared] = useState<SharedDesign[]>([]);
  const [sharedLoading, setSharedLoading] = useState(false);
  const [sharedFailed, setSharedFailed] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [auth, setAuth] = useState<AuthStatus | null>(null);

  const [notice, setNotice] = useState<Notice | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    const boot = async (): Promise<void> => {
      setBooting(true);
      setBootError(null);
      try {
        const activeTab = await getActiveTab();
        if (cancelled) return;
        if (!activeTab) {
          setBootError('No active tab found. Open a website, then reopen the popup.');
          return;
        }
        setTab(activeTab);
        const key = siteKeyForUrl(activeTab.url);
        setSite(key);
        const [pendingTarget, authStatus, draft] = await Promise.all([
          getPendingTarget().catch((): null => null),
          getAuthStatus().catch((): null => null),
          key ? loadDraft(key).catch((): string => '') : Promise.resolve(''),
        ]);
        if (cancelled) return;
        setTarget(pendingTarget);
        if (pendingTarget) setMode('element');
        setAuth(authStatus);
        setPrompt(draft);
        if (key) {
          const [state, versionList] = await Promise.all([
            getSiteState(key),
            listVersions(key).catch((): VersionEntry[] => []),
          ]);
          if (cancelled) return;
          setSiteState(state);
          setVersions(versionList);
          setSharedLoading(true);
          try {
            const designs = await getSharedDesigns(key);
            if (!cancelled) {
              setShared(designs);
              setSharedFailed(false);
            }
          } catch {
            if (!cancelled) setSharedFailed(true);
          } finally {
            if (!cancelled) setSharedLoading(false);
          }
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    };
    void boot();
    return () => {
      cancelled = true;
    };
  }, [bootAttempt]);

  const handlePromptChange = (value: string): void => {
    setPrompt(value);
    if (!site) return;
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      void saveDraft(site, value).catch(() => undefined);
    }, 400);
  };

  const handleModeChange = (next: ScopeMode): void => {
    if (next === mode) return;
    setMode(next);
    setResult(null);
    setPreviewOn(false);
    setNotice(null);
    if (tab && previewOn) {
      void clearPreview(tab.id).catch(() => undefined);
    }
  };

  const handlePick = async (): Promise<void> => {
    if (!tab) return;
    setPicking(true);
    try {
      await startElementPicker(tab.id);
    } catch (err) {
      setPicking(false);
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleClearTarget = (): void => {
    setTarget(null);
    void clearPendingTarget().catch(() => undefined);
  };

  const handleGenerate = async (): Promise<void> => {
    if (!tab || !site || generating) return;
    const trimmed = prompt.trim();
    if (trimmed.length < 3) {
      setNotice({ kind: 'error', text: 'Describe the look in a few words first.' });
      return;
    }
    if (mode === 'element' && !target) {
      setNotice({ kind: 'error', text: 'Pick an element first, or switch to Whole page mode.' });
      return;
    }
    setGenerating(true);
    setNotice(null);
    setGenProgress({ percent: 0, status: 'starting' });
    genCancelled.current = false;
    const tabId = tab.id;
    // In-flight guard: the 1s tick must never stack overlapping 8s-timeout
    // progress calls (a slow worker would pile them up without bound).
    let pollBusy = false;
    const poll = window.setInterval(() => {
      if (pollBusy) return;
      pollBusy = true;
      void getGenerateProgress(tabId)
        .then((p) => {
          const pct = p?.progress;
          const percent = typeof pct?.percent === 'number' ? pct.percent : undefined;
          const status = typeof pct?.status === 'string' ? pct.status : undefined;
          if (percent !== undefined || status !== undefined) {
            setGenProgress({
              percent: typeof percent === 'number' ? Math.max(0, Math.min(100, Math.round(percent))) : 0,
              status: status ?? 'working',
            });
          }
        })
        .catch(() => undefined)
        .finally(() => {
          pollBusy = false;
        });
    }, 1000);
    try {
      const generated = await generateDesign({
        prompt: trimmed,
        mode,
        site,
        selector: target?.selector,
        tabId,
      });
      if (genCancelled.current) return;
      setResult(generated);
      if (!generated.css.trim()) {
        setPreviewOn(false);
        setNotice({
          kind: 'error',
          text: generated.explanation || 'Generation produced no CSS. Try a different prompt.',
        });
        return;
      }
      try {
        await setPreview(tab.id, generated.css, generated.js);
        setPreviewOn(true);
      } catch (previewErr) {
        setPreviewOn(false);
        setNotice({
          kind: 'error',
          text: previewErr instanceof Error ? previewErr.message : String(previewErr),
        });
      }
    } catch (err) {
      if (genCancelled.current || (err instanceof Error && err.message === 'Generation cancelled.')) {
        setNotice({ kind: 'info', text: 'Generation cancelled.' });
      } else {
        setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      window.clearInterval(poll);
      setGenProgress(null);
      setCancelling(false);
      setGenerating(false);
    }
  };

  const handleCancelGenerate = async (): Promise<void> => {
    if (!tab || !generating || cancelling) return;
    setCancelling(true);
    genCancelled.current = true;
    try {
      await cancelGenerate(tab.id);
    } catch {
      /* timed-out cancels still stop the local wait */
    }
  };

  const handlePreviewChange = async (showAfter: boolean): Promise<void> => {
    if (!tab || !result || previewBusy || showAfter === previewOn) return;
    setPreviewBusy(true);
    try {
      if (showAfter) {
        await setPreview(tab.id, result.css, result.js);
      } else {
        await clearPreview(tab.id);
      }
      setPreviewOn(showAfter);
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleSave = async (): Promise<void> => {
    if (!tab || !site || !result || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const version = await saveDesign({
        site,
        tabId: tab.id,
        prompt: prompt.trim(),
        mode,
        selector: target?.selector,
        css: result.css,
        js: result.js,
      });
      setVersions((prev) => [version, ...prev]);
      setSiteState((prev) => (prev ? { ...prev, hasActiveStyle: true } : prev));
      setNotice({
        kind: 'success',
        text: `Saved "${version.label}". It now applies on every visit to ${site}.`,
      });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleUndo = async (): Promise<void> => {
    if (!tab || !site || undoing) return;
    setUndoing(true);
    try {
      const { restored } = await undoLastChange(site, tab.id);
      setResult(null);
      setPreviewOn(false);
      setVersions(await listVersions(site).catch((): VersionEntry[] => []));
      setSiteState(await getSiteState(site));
      setNotice({
        kind: 'success',
        text: restored
          ? 'Undone — previous style restored.'
          : 'Undone — site is back to its original look.',
      });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setUndoing(false);
    }
  };

  const handleRestore = async (version: VersionEntry): Promise<void> => {
    if (!tab || !site || restoringId) return;
    setRestoringId(version.id);
    try {
      await restoreVersion(site, tab.id, version.id);
      setResult(null);
      setPreviewOn(false);
      setSiteState((prev) => (prev ? { ...prev, hasActiveStyle: true } : prev));
      setNotice({ kind: 'success', text: `Restored "${version.label}".` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setRestoringId(null);
    }
  };

  const handleToggleSite = async (enabled: boolean): Promise<void> => {
    if (!site || !tab || siteBusy) return;
    setSiteBusy(true);
    try {
      const state = await setSiteEnabled(site, tab.id, enabled);
      setSiteState(state);
      if (!enabled) {
        setResult(null);
        setPreviewOn(false);
      }
      setNotice({
        kind: 'info',
        text: enabled
          ? `AI Website Modifier is on for ${site}.`
          : `Paused on ${site}. The original site shows until you re-enable.`,
      });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSiteBusy(false);
    }
  };

  const handleApplyShared = async (design: SharedDesign): Promise<void> => {
    if (!site || !tab || applyingId) return;
    setApplyingId(design.id);
    try {
      await applySharedDesign(site, tab.id, design.id);
      setResult(null);
      setPreviewOn(false);
      setVersions(await listVersions(site).catch((): VersionEntry[] => []));
      setSiteState((prev) => (prev ? { ...prev, hasActiveStyle: true } : prev));
      setNotice({ kind: 'success', text: `Applied "${design.title}" by ${design.author}.` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setApplyingId(null);
    }
  };

  const handleApplyFinderMod = async (css: string, label: string): Promise<void> => {
    if (!tab || !site) throw new Error('No active page.');
    await setPreview(tab.id, css, '');
    setResult({
      css,
      js: '',
      warnings: [],
      risk: {
        level: 'safe',
        summary: 'Community mod — sanitized again when you save it.',
        warnings: [],
        autofixApplied: false,
      },
      explanation: `Community mod: ${label}. Previewing now — press Save to keep it.`,
      model: 'Community gallery',
      blocked: false,
    });
    setPreviewOn(true);
    setNotice({ kind: 'success', text: `Previewing "${label}". Press Save to keep it on ${site}.` });
  };

  const handleRetryShared = (): void => {
    if (!site || sharedLoading) return;
    setSharedLoading(true);
    getSharedDesigns(site).then(
      (designs) => {
        setShared(designs);
        setSharedFailed(false);
        setSharedLoading(false);
      },
      () => {
        setSharedFailed(true);
        setSharedLoading(false);
      },
    );
  };

  const handleReport = async (description: string): Promise<ReportOutcome> => {
    if (!site || !tab) throw new Error('No site to report.');
    return reportBroken({ site, url: tab.url, description });
  };

  const siteEnabled = siteState?.enabled ?? false;
  const disabledReason = (() => {
    if (generating || booting) return '';
    if (prompt.trim().length < 3) return 'Describe the look first (a few words).';
    if (siteState && !siteState.enabled) return 'This site is paused - turn it back on above to generate.';
    if (mode === 'element' && target === null) return 'Pick an element on the page first.';
    return '';
  })();
  const canGenerate =
    site !== undefined &&
    siteEnabled &&
    prompt.trim().length >= 3 &&
    (mode === 'page' || target !== null) &&
    !generating &&
    !booting;
  const controlsDisabled = booting || site === undefined;

  return (
    <div className="flex h-full w-full flex-col bg-zinc-950 text-zinc-100">
      <header className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
        <div className="min-w-0">
          <h1 className="text-sm font-bold leading-tight">AI Website Modifier</h1>
          <p className="truncate font-mono text-[11px] text-zinc-300">{site ?? 'Not a web page'}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <AuthChip status={auth} loading={booting} onSignIn={openOptionsPage} />
          <button
            type="button"
            onClick={openOptionsPage}
            aria-label="Open settings"
            title="Open settings"
            className="rounded-md px-1.5 py-1 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <span aria-hidden="true">⚙</span>
          </button>
        </div>
      </header>

      <main className="awm-scroll flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5">
        {notice && (
          <div
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${NOTICE_STYLES[notice.kind]}`}
          >
            <p>{notice.text}</p>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss message"
              className="shrink-0 rounded px-1 text-current opacity-70 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        )}

        {booting && !tab ? (
          <p className="py-6 text-center text-xs text-zinc-300">Loading…</p>
        ) : bootError ? (
          <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-center">
            <p role="alert" className="text-xs text-zinc-300">
              {bootError}
            </p>
            <button
              type="button"
              onClick={() => setBootAttempt((n) => n + 1)}
              className="mt-2 rounded-md bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            {site ? (
              <>
                <AllowlistToggle
                  site={site}
                  checked={siteState?.enabled ?? true}
                  disabled={booting}
                  busy={siteBusy}
                  onToggle={(enabled) => void handleToggleSite(enabled)}
                />
                <p className="-mt-1.5 text-[11px] text-zinc-300">
                  {siteState?.hasActiveStyle
                    ? 'A saved style is active on this site.'
                    : 'No saved style on this site yet.'}
                </p>
              </>
            ) : (
              <p className="rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 text-xs text-zinc-400">
                Open any website to start restyling. The popup only runs on http(s) pages —
                not on browser settings or the new-tab page.
              </p>
            )}
            {site && siteState && !siteState.enabled && (
              <p className="rounded-lg border border-sky-500/40 bg-sky-500/10 p-2 text-xs text-sky-200">
                Paused on {site} — enable above to generate or preview.
              </p>
            )}

            <SetupGuide />

            <AutoBrowseRow />

            <ModeToggle mode={mode} disabled={controlsDisabled || generating} onChange={handleModeChange} />
            {mode === 'element' && (
              <TargetChip
                target={target}
                picking={picking}
                disabled={controlsDisabled || generating}
                onPick={() => void handlePick()}
                onClear={handleClearTarget}
              />
            )}
            <PromptBox
              value={prompt}
              disabled={controlsDisabled || generating}
              onChange={handlePromptChange}
              onSubmit={() => void handleGenerate()}
            />
            <GenerateBar
              canGenerate={canGenerate}
              disabledReason={disabledReason}
              generating={generating}
              progress={genProgress}
              cancelling={cancelling}
              hasResult={result !== null && result.css.trim().length > 0}
              previewOn={previewOn}
              previewBusy={previewBusy}
              saving={saving}
              canUndo={versions.length > 0 && site !== undefined}
              undoing={undoing}
              onGenerate={() => void handleGenerate()}
              onCancel={() => void handleCancelGenerate()}
              onPreviewChange={(showAfter) => void handlePreviewChange(showAfter)}
              onSave={() => void handleSave()}
              onUndo={() => void handleUndo()}
            />
            {result && (result.explanation || result.model) && (
              <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-2">
                {result.explanation && <p className="text-xs text-zinc-400">{result.explanation}</p>}
                <p className="mt-0.5 text-[11px] text-zinc-400">Generated with {result.model}</p>
              </div>
            )}
            <SafetyPanel result={result} />
            <HistoryDropdown
              versions={versions}
              disabled={controlsDisabled}
              restoringId={restoringId}
              onRestore={(version) => void handleRestore(version)}
            />
            {site && (
              <SharedDesigns
                designs={shared}
                loading={sharedLoading}
                failed={sharedFailed}
                disabled={controlsDisabled}
                applyingId={applyingId}
                onApply={(design) => void handleApplyShared(design)}
                onRetry={handleRetryShared}
              />
            )}
            {site && (
              <ModFinder
                site={site}
                onApply={(css, label) => handleApplyFinderMod(css, label)}
              />
            )}
          </>
        )}
      </main>

      <footer className="border-t border-zinc-800 px-3 py-1.5">
        <ReportButton site={site} disabled={!site || booting} onReport={handleReport} />
      </footer>
    </div>
  );
}
