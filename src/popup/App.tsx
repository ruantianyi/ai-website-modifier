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
  getEngineInfo,
  getPendingTarget,
  getSharedDesigns,
  getSiteState,
  listVersions,
  loadDraft,
  openOptionsPage,
  reportBroken,
  type EngineInfo,
  type ReportOutcome,
  restoreVersion,
  saveDesign,
  saveDraft,
  setPreview,
  setSiteEnabled,
  siteKeyForUrl,
  startAutoBrowse,
  startElementPicker,
  undoLastChange,
} from './api';
import { classifyPrompt } from './intent';
import { ModelPicker } from './components/ModelPicker';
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
  error: 'border-red-500/40 bg-red-500/10 text-black',
  success: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200',
  info: 'border-sky-500/40 bg-sky-500/10 text-sky-200',
};

function NoticeText({ text }: { text: string }) {
  if (text.length <= 220) return <p>{text}</p>;
  const marker = text.indexOf(' Details:');
  let head = marker >= 0 ? text.slice(0, marker) : '';
  if (!head) {
    const first = text.match(/^.*?[.!?](?=\s|$)/);
    head = first ? first[0] : text.slice(0, 220);
  }
  return (
    <div className="min-w-0">
      <p>{head}</p>
      <details className="mt-1">
        <summary className="cursor-pointer underline">Details</summary>
        <p className="mt-0.5 break-words">{text}</p>
      </details>
    </div>
  );
}

type PanelView = 'home' | 'chat' | 'browse' | 'looks';
type TaskMode = 'auto' | 'modify' | 'browse';

const VIEW_TITLES: Record<Exclude<PanelView, 'home'>, string> = {
  chat: 'Chat',
  browse: 'Auto Browse',
  looks: 'Find a look',
};

const SUGGESTION_CHIPS = ['Make it dark and modern', 'Bigger text, more spacing', 'Hide ads and popups'];

export function App() {
  const [tab, setTab] = useState<ActiveTabInfo | null>(null);
  const [site, setSite] = useState<string | undefined>(undefined);
  const [view, setView] = useState<PanelView>('home');
  const [taskMode, setTaskMode] = useState<TaskMode>('auto');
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
  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);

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
        const [pendingTarget, authStatus, draft, engine] = await Promise.all([
          getPendingTarget().catch((): null => null),
          getAuthStatus().catch((): null => null),
          key ? loadDraft(key).catch((): string => '') : Promise.resolve(''),
          getEngineInfo().catch((): null => null),
        ]);
        if (cancelled) return;
        setTarget(pendingTarget);
        if (pendingTarget) setMode('element');
        setAuth(authStatus);
        setPrompt(draft);
        setEngineInfo(engine);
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

  const handleGenerate = async (): Promise<boolean> => {
    if (!tab || !site || generating) return false;
    const trimmed = prompt.trim();
    if (trimmed.length < 3) {
      setNotice({ kind: 'error', text: 'Describe the look in a few words first.' });
      return false;
    }
    if (mode === 'element' && !target) {
      setNotice({ kind: 'error', text: 'Pick an element first, or switch to Whole page mode.' });
      return false;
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
    let ok = false;
    try {
      const generated = await generateDesign({
        prompt: trimmed,
        mode,
        site,
        selector: target?.selector,
        tabId,
      });
      if (genCancelled.current) return false;
      setResult(generated);
      if (!generated.css.trim()) {
        setPreviewOn(false);
        setNotice({
          kind: 'error',
          text: generated.explanation || 'Generation produced no CSS. Try a different prompt.',
        });
        return false;
      }
      try {
        await setPreview(tab.id, generated.css, generated.js);
        setPreviewOn(true);
        ok = true;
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
    return ok;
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

  const runBrowse = async (goal: string, doneText: string): Promise<void> => {
    if (!tab) return;
    try {
      await startAutoBrowse({ goal, startUrl: tab.url });
      setNotice({ kind: 'success', text: doneText });
      setView('browse');
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleSend = async (): Promise<void> => {
    if (generating || booting || !tab) return;
    const trimmed = prompt.trim();
    if (taskMode === 'browse') {
      if (trimmed.length < 3) {
        setNotice({ kind: 'error', text: 'Describe the browsing goal first.' });
        return;
      }
      await runBrowse(trimmed, 'Auto Browse started in its own tab group.');
      return;
    }
    if (taskMode === 'modify') {
      await handleGenerate();
      return;
    }
    const { intent } = classifyPrompt(trimmed);
    if (intent === 'browse') {
      if (trimmed.length < 3) {
        setNotice({ kind: 'error', text: 'Describe the browsing goal first.' });
        return;
      }
      await runBrowse(trimmed, 'Auto picked: Auto Browse.');
      return;
    }
    const modified = await handleGenerate();
    if (!modified) return;
    if (intent === 'both') {
      await runBrowse(trimmed, 'Auto picked: both - restyled this page, then started Auto Browse.');
    } else {
      setNotice({ kind: 'info', text: 'Auto picked: Modify website.' });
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
    if (prompt.trim().length < 3) return 'Write a prompt first - a restyle, a task, or both.';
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
  const canSend =
    site !== undefined &&
    siteEnabled &&
    prompt.trim().length >= 3 &&
    (taskMode !== 'modify' || mode === 'page' || target !== null) &&
    !generating &&
    !booting;

  return (
    <div className="flex h-full w-full flex-col bg-white text-black">
      <header className="flex items-center justify-between gap-2 border-b border-zinc-300 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {view !== 'home' && (
            <button
              type="button"
              onClick={() => setView('home')}
              aria-label="Back to home"
              className="shrink-0 rounded-md px-1.5 py-1 text-xs font-semibold text-black hover:bg-zinc-200"
            >
              ← Home
            </button>
          )}
          <div className="min-w-0">
            <h1 className="text-sm font-bold leading-tight">
              {view === 'home' ? 'AI Website Modifier' : VIEW_TITLES[view]}
            </h1>
            <p className="truncate font-mono text-[11px] text-black">{site ?? 'Not a web page'}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <AuthChip status={auth} loading={booting} onSignIn={openOptionsPage} />
          <button
            type="button"
            onClick={openOptionsPage}
            aria-label="Open settings"
            title="Open settings"
            className="rounded-md px-1.5 py-1 text-sm text-black hover:bg-zinc-200 hover:text-black"
          >
            <span aria-hidden="true">⚙</span>
          </button>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col">
        {notice && (
          <div className="px-3 pt-2.5">
            <div
              role={notice.kind === 'error' ? 'alert' : 'status'}
              className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${NOTICE_STYLES[notice.kind]}`}
            >
              <NoticeText text={notice.text} />
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss message"
                className="shrink-0 rounded px-1 text-current opacity-70 hover:opacity-100"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {booting && !tab ? (
          <p className="py-6 text-center text-xs text-black">Loading…</p>
        ) : bootError ? (
          <div className="px-3 py-2.5">
            <div className="rounded-lg border border-zinc-300 bg-white p-3 text-center">
              <p role="alert" className="text-xs text-black">
                {bootError}
              </p>
              <button
                type="button"
                onClick={() => setBootAttempt((n) => n + 1)}
                className="mt-2 rounded-md bg-zinc-200 px-3 py-1.5 text-xs font-medium text-black hover:bg-zinc-700"
              >
                Retry
              </button>
            </div>
          </div>
        ) : view === 'home' ? (
          <div className="awm-scroll flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5">
            <SetupGuide />
            {engineInfo?.featureCloud?.adVisionActive === true && (
              <p className="rounded bg-amber-100 px-2 py-1.5 text-xs text-black">
                AI ad detection is on: page screenshots are sent online on sites you visit.
              </p>
            )}
            <button
              type="button"
              onClick={() => setView('chat')}
              className="block w-full rounded-xl border border-zinc-300 bg-zinc-100 px-4 py-3 text-left text-xs text-black"
            >
              Chat - restyle this page
            </button>
            <button
              type="button"
              onClick={() => setView('browse')}
              className="block w-full rounded-xl border border-zinc-300 bg-zinc-100 px-4 py-3 text-left text-xs text-black"
            >
              Auto Browse - AI does a task for you
            </button>
            <button
              type="button"
              onClick={() => setView('looks')}
              className="block w-full rounded-xl border border-zinc-300 bg-zinc-100 px-4 py-3 text-left text-xs text-black"
            >
              Find a look - designs other people made
            </button>
            {site ? (
              <>
                <AllowlistToggle
                  site={site}
                  checked={siteState?.enabled ?? true}
                  disabled={booting}
                  busy={siteBusy}
                  onToggle={(enabled) => void handleToggleSite(enabled)}
                />
                <p className="-mt-1.5 text-[11px] text-black">
                  {siteState?.hasActiveStyle
                    ? 'A saved style is active on this site.'
                    : 'No saved style on this site yet.'}
                </p>
              </>
            ) : (
              <p className="rounded-lg border border-zinc-300 bg-white p-2.5 text-xs text-black">
                Open any website to start restyling. The popup only runs on http(s) pages —
                not on browser settings or the new-tab page.
              </p>
            )}
            {site && siteState && !siteState.enabled && (
              <p className="rounded-lg border border-sky-500/40 bg-sky-500/10 p-2 text-xs text-sky-200">
                Paused on {site} — enable above to generate or preview.
              </p>
            )}
          </div>
        ) : view === 'browse' ? (
          <div className="awm-scroll flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5">
            <AutoBrowseRow />
          </div>
        ) : view === 'looks' ? (
          <div className="awm-scroll flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5">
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
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="awm-scroll flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5">
              {site ? (
                <>
                  <AllowlistToggle
                    site={site}
                    checked={siteState?.enabled ?? true}
                    disabled={booting}
                    busy={siteBusy}
                    onToggle={(enabled) => void handleToggleSite(enabled)}
                  />
                  <p className="-mt-1.5 text-[11px] text-black">
                    {siteState?.hasActiveStyle
                      ? 'A saved style is active on this site.'
                      : 'No saved style on this site yet.'}
                  </p>
                </>
              ) : (
                <p className="rounded-lg border border-zinc-300 bg-white p-2.5 text-xs text-black">
                  Open any website to start restyling. The popup only runs on http(s) pages —
                  not on browser settings or the new-tab page.
                </p>
              )}
              {site && siteState && !siteState.enabled && (
                <p className="rounded-lg border border-sky-500/40 bg-sky-500/10 p-2 text-xs text-sky-200">
                  Paused on {site} — enable above to generate or preview.
                </p>
              )}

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
              {result && (result.explanation || result.model) && (
                <div className="rounded-lg border border-zinc-300 bg-white p-2">
                  {result.explanation && <p className="text-xs text-black">{result.explanation}</p>}
                  <p className="mt-0.5 text-[11px] text-black">Generated with {result.model}</p>
                </div>
              )}
              <SafetyPanel result={result} />
              <GenerateBar
                hideGenerate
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
              <HistoryDropdown
                versions={versions}
                disabled={controlsDisabled}
                restoringId={restoringId}
                onRestore={(version) => void handleRestore(version)}
              />
            </div>
            <div className="sticky bottom-0 border-t border-zinc-300 bg-white p-2">
              <div className="mb-1.5 flex flex-wrap gap-1.5">
                {SUGGESTION_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => handlePromptChange(chip)}
                    disabled={controlsDisabled || generating}
                    className="rounded-full border border-zinc-300 bg-zinc-100 px-2.5 py-1 text-xs text-black disabled:opacity-50"
                  >
                    {chip}
                  </button>
                ))}
              </div>
              <PromptBox
                value={prompt}
                disabled={controlsDisabled || generating}
                onChange={handlePromptChange}
                onSubmit={() => void handleSend()}
              />
              <div className="mt-1.5 flex items-center gap-2">
                <ModelPicker />
                <select
                  aria-label="Mode"
                  value={taskMode}
                  onChange={(e) => setTaskMode(e.target.value as TaskMode)}
                  className="ml-auto rounded-full border border-zinc-400 bg-white px-2 py-1.5 text-xs text-black"
                >
                  <option value="auto">Auto</option>
                  <option value="modify">Modify website</option>
                  <option value="browse">Auto Browse</option>
                </select>
                <button
                  type="button"
                  onClick={() => void (generating ? handleCancelGenerate() : handleSend())}
                  disabled={generating ? cancelling : !canSend}
                  aria-label="Send"
                  title={generating ? 'Cancel generation' : 'Send'}
                  className="h-9 w-9 shrink-0 rounded-full bg-violet-600 text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500"
                >
                  {generating ? '■' : '➤'}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      <footer className="border-t border-zinc-300 px-3 py-1.5">
        <ReportButton site={site} disabled={!site || booting} onReport={handleReport} />
      </footer>
    </div>
  );
}
