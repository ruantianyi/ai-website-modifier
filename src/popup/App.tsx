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
import { TargetChip } from './components/TargetChip';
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

interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
}

const NOTICE_STYLES: Record<Notice['kind'], string> = {
  error: 'border-red-500/40 bg-red-500/10 text-black',
  success: 'border-emerald-500/40 bg-emerald-500/10 text-black',
  info: 'border-zinc-300 bg-zinc-100 text-black',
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

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const msgId = useRef(1);
  const lastSentRef = useRef('');
  const tabIdRef = useRef<number | null>(null);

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

  const pushMessage = (role: ChatMessage['role'], text: string): void => {
    const id = msgId.current;
    msgId.current += 1;
    setMessages((prev) => [...prev, { id, role, text }]);
  };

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
        tabIdRef.current = activeTab.id;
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

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    try {
      const g = globalThis as unknown as {
        chrome?: {
          tabs?: {
            onActivated?: {
              addListener?: (cb: (info: { tabId: number }) => void) => void;
              removeListener?: (cb: (info: { tabId: number }) => void) => void;
            };
            onUpdated?: {
              addListener?: (cb: (tabId: number, info: { status?: string; url?: string }) => void) => void;
              removeListener?: (cb: (tabId: number, info: { status?: string; url?: string }) => void) => void;
            };
          };
        };
      };
      const tabs = g.chrome?.tabs;
      if (!tabs) return undefined;
      const onAct = (info: { tabId: number }): void => {
        if (info.tabId !== tabIdRef.current) {
          tabIdRef.current = info.tabId;
          setMessages([]);
          setResult(null);
          setPreviewOn(false);
          setBootAttempt((n) => n + 1);
        }
      };
      const onUpd = (tabId: number, info: { status?: string; url?: string }): void => {
        if (info.status === 'complete' && info.url && tabId !== tabIdRef.current) {
          tabIdRef.current = tabId;
          setMessages([]);
          setResult(null);
          setPreviewOn(false);
          setBootAttempt((n) => n + 1);
        }
      };
      try {
        tabs.onActivated?.addListener?.(onAct);
      } catch {
        /* listener unavailable */
      }
      try {
        tabs.onUpdated?.addListener?.(onUpd);
      } catch {
        /* listener unavailable */
      }
      cleanup = (): void => {
        try {
          tabs.onActivated?.removeListener?.(onAct);
        } catch {
          /* ignore */
        }
        try {
          tabs.onUpdated?.removeListener?.(onUpd);
        } catch {
          /* ignore */
        }
      };
    } catch {
      /* tabs API unavailable */
    }
    return () => {
      try {
        cleanup?.();
      } catch {
        /* ignore */
      }
    };
  }, []);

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

  const handleNewChat = (): void => {
    if (generating) return;
    setMessages([]);
    setPrompt('');
    lastSentRef.current = '';
    if (site) {
      if (draftTimer.current) clearTimeout(draftTimer.current);
      void saveDraft(site, '').catch(() => undefined);
    }
    if (tab && previewOn) {
      void clearPreview(tab.id).catch(() => undefined);
    }
    setResult(null);
    setPreviewOn(false);
    setNotice(null);
  };

  const chooseScope = (next: ScopeMode): void => {
    handleModeChange(next);
    if (next === 'element' && !target) {
      void handlePick();
    }
    setMenuOpen(false);
  };

  const handleGenerate = async (text: string): Promise<boolean> => {
    if (!tab || !site || generating) return false;
    const trimmed = text.trim();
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
        pushMessage('assistant', generated.explanation || 'Done — preview is showing on the page.');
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
      pushMessage('assistant', doneText);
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
      pushMessage('user', trimmed);
      lastSentRef.current = trimmed;
      setPrompt('');
      if (site) void saveDraft(site, '').catch(() => undefined);
      await runBrowse(trimmed, 'Auto Browse started in its own tab group.');
      return;
    }
    if (taskMode === 'modify') {
      if (trimmed.length < 3) {
        setNotice({ kind: 'error', text: 'Describe the look in a few words first.' });
        return;
      }
      if (mode === 'element' && !target) {
        setNotice({ kind: 'error', text: 'Pick an element first, or switch to Whole page mode.' });
        return;
      }
      pushMessage('user', trimmed);
      lastSentRef.current = trimmed;
      setPrompt('');
      if (site) void saveDraft(site, '').catch(() => undefined);
      await handleGenerate(trimmed);
      return;
    }
    if (trimmed.length < 3) {
      const { intent } = classifyPrompt(trimmed);
      if (intent === 'browse') {
        setNotice({ kind: 'error', text: 'Describe the browsing goal first.' });
      } else {
        setNotice({ kind: 'error', text: 'Describe the look in a few words first.' });
      }
      return;
    }
    const { intent } = classifyPrompt(trimmed);
    if (intent === 'browse') {
      pushMessage('user', trimmed);
      lastSentRef.current = trimmed;
      setPrompt('');
      if (site) void saveDraft(site, '').catch(() => undefined);
      await runBrowse(trimmed, 'Auto picked: Auto Browse.');
      return;
    }
    pushMessage('user', trimmed);
    lastSentRef.current = trimmed;
    setPrompt('');
    if (site) void saveDraft(site, '').catch(() => undefined);
    const modified = await handleGenerate(trimmed);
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
        prompt: (lastSentRef.current || prompt).trim(),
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
  const controlsDisabled = booting || site === undefined;
  const canSend =
    site !== undefined &&
    siteEnabled &&
    prompt.trim().length >= 3 &&
    (taskMode !== 'modify' || mode === 'page' || target !== null) &&
    !generating &&
    !booting;
  const privacyLine = ((): string | null => {
    if (!engineInfo) return null;
    if (engineInfo.mode === 'local' || (engineInfo.mode === 'auto' && engineInfo.providers.length === 0)) {
      return 'On-device model: nothing leaves this browser.';
    }
    const label = engineInfo.providers[0]?.label ?? engineInfo.providers[0]?.id ?? 'the cloud provider';
    return `Online model: page content can be sent to ${label}.`;
  })();
  const menuItemClass =
    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-black hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50';

  const renderChatTranscript = (): React.ReactNode => (
    <div className="awm-scroll flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5">
      {site && siteState && !siteState.enabled && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-black">
          <span className="min-w-0 truncate">Paused on {site}</span>
          <button
            type="button"
            onClick={() => void handleToggleSite(true)}
            disabled={siteBusy}
            className="shrink-0 text-sm font-medium text-black underline underline-offset-2 hover:opacity-70 disabled:opacity-50"
          >
            Turn on
          </button>
        </div>
      )}
      {messages.length === 0 && !generating ? (
        <div className="flex flex-col items-center px-2 pb-2 pt-8 text-center">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-950">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="white" aria-hidden="true">
              <path d="M12 2c.6 5.4 3 7.8 8.5 8.4-5.5.6-7.9 3-8.5 8.4-.6-5.4-3-7.8-8.5-8.4 5.5-.6 7.9-3 8.5-8.4z" />
              <path d="M19 2c.3 2.3 1.3 3.3 3.6 3.6-2.3.3-3.3 1.3-3.6 3.6-.3-2.3-1.3-3.3-3.6-3.6 2.3-.3 3.3-1.3 3.6-3.6z" />
            </svg>
          </span>
          <h2 className="mt-3 text-lg font-semibold text-black">
            What should I change on {site ?? 'this page'}?
          </h2>
          <p className="mt-1 text-sm text-black">Describe a look, or ask me to do something on this site.</p>
          <div className="mt-4 w-full space-y-2">
            {SUGGESTION_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => handlePromptChange(chip)}
                disabled={controlsDisabled || generating}
                className="block w-full rounded-xl border border-zinc-200 px-3 py-2.5 text-left text-sm text-black hover:bg-zinc-50 disabled:opacity-50"
              >
                {chip}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          {messages.map((message) =>
            message.role === 'user' ? (
              <div key={message.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl bg-zinc-100 px-3 py-2 text-sm text-black">
                  {message.text}
                </div>
              </div>
            ) : (
              <div key={message.id} className="flex justify-start">
                <div className="max-w-[90%] rounded-2xl border border-zinc-200 bg-white px-3 py-2 text-sm text-black">
                  {message.text}
                </div>
              </div>
            ),
          )}
          {generating && (
            <div className="flex justify-start">
              <div className="flex max-w-[90%] items-center gap-2 rounded-2xl border border-zinc-200 bg-white px-3 py-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-950">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="white" aria-hidden="true">
                    <path d="M12 2c.6 5.4 3 7.8 8.5 8.4-5.5.6-7.9 3-8.5 8.4-.6-5.4-3-7.8-8.5-8.4 5.5-.6 7.9-3 8.5-8.4z" />
                  </svg>
                </span>
                <span className="flex items-center gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-950" />
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-950" />
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-950" />
                </span>
                {genProgress && (
                  <span className="text-xs font-medium text-black">{genProgress.percent}%</span>
                )}
              </div>
            </div>
          )}
          {result && !generating && (
            <>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void handlePreviewChange(!previewOn)}
                  disabled={previewBusy || result.css.trim().length === 0}
                  aria-pressed={previewOn}
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
                    previewOn
                      ? 'border-zinc-950 bg-zinc-950 text-white'
                      : 'border-zinc-300 text-black hover:bg-zinc-100'
                  }`}
                >
                  {previewOn ? 'Preview off' : 'Preview on'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saving}
                  className="rounded-full border border-zinc-300 px-3 py-1.5 text-xs font-medium text-black hover:bg-zinc-100 disabled:opacity-50"
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
                {versions.length > 0 && site !== undefined && (
                  <button
                    type="button"
                    onClick={() => void handleUndo()}
                    disabled={undoing}
                    className="rounded-full border border-zinc-300 px-3 py-1.5 text-xs font-medium text-black hover:bg-zinc-100 disabled:opacity-50"
                  >
                    {undoing ? 'Undoing…' : 'Undo'}
                  </button>
                )}
              </div>
              {result.model && (
                <p className="text-[11px] text-black">Generated with {result.model}</p>
              )}
              <SafetyPanel result={result} />
            </>
          )}
        </>
      )}
      {mode === 'element' && messages.length > 0 && (
        <TargetChip
          target={target}
          picking={picking}
          disabled={controlsDisabled || generating}
          onPick={() => void handlePick()}
          onClear={handleClearTarget}
        />
      )}
    </div>
  );

  return (
    <div className="flex h-full w-full flex-col bg-white text-black">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-zinc-200 px-3">
        <div className="flex min-w-0 items-center gap-2">
          {view !== 'home' ? (
            <>
              <button
                type="button"
                onClick={() => setView('home')}
                aria-label="Back to home"
                title="Back to home"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-black hover:bg-zinc-100"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 6l-6 6 6 6" />
                </svg>
              </button>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold leading-tight">{VIEW_TITLES[view]}</h1>
                <p className="truncate font-mono text-[11px] text-black">{site ?? 'Not a web page'}</p>
              </div>
            </>
          ) : (
            <>
              <span
                aria-hidden="true"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-zinc-950 text-sm font-bold text-white"
              >
                AI
              </span>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold leading-tight">AI Website Modifier</h1>
                <p className="truncate font-mono text-[11px] text-black">{site ?? 'Not a web page'}</p>
              </div>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <AuthChip status={auth} loading={booting} onSignIn={openOptionsPage} />
          {view === 'chat' && (
            <button
              type="button"
              onClick={handleNewChat}
              disabled={generating}
              aria-label="New chat"
              title="New chat"
              className="flex h-8 w-8 items-center justify-center rounded-full text-black hover:bg-zinc-100 disabled:opacity-50"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="4" y="4" width="16" height="16" rx="4" />
                <path d="M12 8v8M8 12h8" />
              </svg>
            </button>
          )}
          <button
            type="button"
            onClick={openOptionsPage}
            aria-label="Open settings"
            title="Open settings"
            className="flex h-8 w-8 items-center justify-center rounded-full text-black hover:bg-zinc-100"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M4 7h6M18 7h2M4 17h12M20 17h0M4 12h2M10 12h10" />
              <circle cx="14" cy="7" r="2.2" />
              <circle cx="8" cy="12" r="2.2" />
              <circle cx="18" cy="17" r="2.2" />
            </svg>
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
                className="mt-2 rounded-full bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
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
            <h2 className="px-1 text-lg font-semibold text-black">What would you like to do?</h2>
            <button
              type="button"
              onClick={() => setView('chat')}
              className="flex w-full items-center gap-3 rounded-2xl border border-zinc-200 px-3.5 py-3 text-left hover:bg-zinc-50"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-black">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                </svg>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-black">Chat</span>
                <span className="block text-xs text-black">Restyle this page</span>
              </span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-black">
                <path d="M9 6l6 6-6 6" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => setView('browse')}
              className="flex w-full items-center gap-3 rounded-2xl border border-zinc-200 px-3.5 py-3 text-left hover:bg-zinc-50"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-black">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 4l7 17 2.5-7.5L21 11 4 4z" />
                </svg>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-black">Auto Browse</span>
                <span className="block text-xs text-black">AI does a task for you</span>
              </span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-black">
                <path d="M9 6l6 6-6 6" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => setView('looks')}
              className="flex w-full items-center gap-3 rounded-2xl border border-zinc-200 px-3.5 py-3 text-left hover:bg-zinc-50"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-black">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="7" height="7" rx="1.5" />
                  <rect x="14" y="3" width="7" height="7" rx="1.5" />
                  <rect x="3" y="14" width="7" height="7" rx="1.5" />
                  <rect x="14" y="14" width="7" height="7" rx="1.5" />
                </svg>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-black">Find a look</span>
                <span className="block text-xs text-black">Designs other people made</span>
              </span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-black">
                <path d="M9 6l6 6-6 6" />
              </svg>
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
                <div className="rounded-2xl border border-zinc-200 p-3.5">
                  <p className="text-sm font-medium text-black">This site</p>
                  <dl className="mt-2 space-y-1.5 text-sm text-black">
                    <div className="flex items-center justify-between gap-2">
                      <dt>Saved style</dt>
                      <dd className="font-medium">{siteState?.hasActiveStyle ? 'Active' : 'None yet'}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt>Versions saved</dt>
                      <dd className="font-medium">{versions.length}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt>Chat model</dt>
                      <dd className="font-medium">
                        {engineInfo ? (engineInfo.mode === 'local' ? 'On-device' : engineInfo.mode === 'cloud' ? 'Online (API key)' : 'Auto') : '…'}
                      </dd>
                    </div>
                  </dl>
                </div>
                <p className="px-1 text-xs leading-relaxed text-black">
                  Tip: open Chat and just say what you want — “make it dark” restyles the page, “find a cheap flight” starts Auto Browse. Auto mode figures out which one you mean.
                </p>
              </>
            ) : (
              <p className="rounded-lg border border-zinc-300 bg-white p-2.5 text-xs text-black">
                Open any website to start restyling. The popup only runs on http(s) pages —
                not on browser settings or the new-tab page.
              </p>
            )}
            {site && siteState && !siteState.enabled && (
              <p className="rounded-lg border border-zinc-200 bg-zinc-50 p-2 text-xs text-black">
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
            {renderChatTranscript()}
            <div className="sticky bottom-0 border-t border-zinc-200 bg-white p-2.5">
              {historyOpen && (
                <div className="mb-2 rounded-xl border border-zinc-200 bg-white p-2">
                  <HistoryDropdown
                    versions={versions}
                    disabled={controlsDisabled}
                    restoringId={restoringId}
                    onRestore={(version) => void handleRestore(version)}
                  />
                </div>
              )}
              <div className="rounded-[20px] border border-zinc-300 px-3 pb-2 pt-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.06)] focus-within:border-zinc-950">
                <PromptBox
                  value={prompt}
                  disabled={controlsDisabled || generating}
                  onChange={handlePromptChange}
                  onSubmit={() => void handleSend()}
                />
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setMenuOpen((v) => !v)}
                      aria-label="More options"
                      aria-expanded={menuOpen}
                      title="More options"
                      className="flex h-9 w-9 items-center justify-center rounded-full border border-zinc-300 text-black hover:bg-zinc-100"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <path d="M12 5v14M5 12h14" />
                      </svg>
                    </button>
                    {menuOpen && (
                      <>
                        <button
                          type="button"
                          aria-label="Close options menu"
                          onClick={() => setMenuOpen(false)}
                          className="fixed inset-0 z-10 cursor-default bg-transparent"
                        />
                        <div className="absolute bottom-full left-0 z-20 mb-2 w-60 rounded-xl border border-zinc-200 bg-white p-1 shadow-lg">
                          <button
                            type="button"
                            onClick={() => chooseScope('page')}
                            className={menuItemClass}
                          >
                            <span>Scope: Whole page</span>
                            <span aria-hidden="true" className="text-xs font-bold text-black">
                              {mode === 'page' ? '✓' : ''}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => chooseScope('element')}
                            className={menuItemClass}
                          >
                            <span>Scope: Single element</span>
                            <span aria-hidden="true" className="text-xs font-bold text-black">
                              {mode === 'element' ? '✓' : ''}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              void handlePick();
                            }}
                            disabled={mode !== 'element' || controlsDisabled || generating}
                            className={menuItemClass}
                          >
                            <span>Pick element on page</span>
                            <span aria-hidden="true" className="text-xs font-bold text-black" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setHistoryOpen((v) => !v);
                              setMenuOpen(false);
                            }}
                            disabled={controlsDisabled}
                            className={menuItemClass}
                          >
                            <span>Version history ({versions.length})</span>
                            <span aria-hidden="true" className="text-xs font-bold text-black">
                              {historyOpen ? '✓' : ''}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              void handleToggleSite(!siteEnabled);
                            }}
                            disabled={!site || siteBusy}
                            className={menuItemClass}
                          >
                            <span>{siteEnabled ? 'Pause on this site' : 'Active on this site'}</span>
                            <span aria-hidden="true" className="text-xs font-bold text-black">
                              {siteEnabled ? '' : '✓'}
                            </span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                  <ModelPicker />
                  <select
                    aria-label="Mode"
                    value={taskMode}
                    onChange={(e) => setTaskMode(e.target.value as TaskMode)}
                    className="ml-auto border-0 bg-zinc-100 rounded-full px-2 py-1.5 text-xs font-medium text-black focus:outline-none"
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
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-950 text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500"
                  >
                    {generating ? (
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                        <rect x="1" y="1" width="10" height="10" rx="2" />
                      </svg>
                    ) : (
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 19V5M5 12l7-7 7 7" />
                      </svg>
                    )}
                  </button>
                </div>
              </div>
              {privacyLine && (
                <p className="mt-1.5 px-1 text-[11px] text-black">{privacyLine}</p>
              )}
            </div>
          </div>
        )}
      </main>

      <footer className="border-t border-zinc-200 px-3 py-2 text-center">
        <ReportButton site={site} disabled={!site || booting} onReport={handleReport} />
      </footer>
    </div>
  );
}
