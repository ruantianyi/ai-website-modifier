import { useEffect, useState } from 'react';

type AutoStatus = 'idle' | 'running' | 'paused' | 'done' | 'error' | 'stopped';

interface AutoState {
  status: AutoStatus;
  goal: string;
  steps: number;
  currentUrl: string | null;
}

async function runtimeCall<T>(message: Record<string, unknown>): Promise<T> {
  const g = globalThis as unknown as {
    browser?: { runtime?: { sendMessage?: (m: unknown) => Promise<T> } };
    chrome?: { runtime?: { sendMessage?: (...a: unknown[]) => unknown; openOptionsPage?: () => void } };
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
        const lastError = (chromeRuntime as unknown as { lastError?: { message?: string } })
          .lastError;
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

function openAutoSettings(): void {
  try {
    const g = globalThis as unknown as {
      chrome?: { runtime?: { openOptionsPage?: () => void; getURL?: (p: string) => string }; tabs?: { create?: (o: { url: string }) => void } };
    };
    const url = g.chrome?.runtime?.getURL?.('options.html#auto-browse');
    if (url && g.chrome?.tabs?.create) {
      g.chrome.tabs.create({ url });
      window.close();
      return;
    }
    g.chrome?.runtime?.openOptionsPage?.();
  } catch {
    /* ignore */
  }
}

/** Auto Browse as a full panel section: goal + start URL + Start, status + Stop. */
export function AutoBrowseRow() {
  const [state, setState] = useState<AutoState | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [goal, setGoal] = useState('');
  const [startUrl, setStartUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [engineCloud, setEngineCloud] = useState<boolean | null>(null);
  const [engineLabel, setEngineLabel] = useState<string>('the cloud provider');

  useEffect(() => {
    runtimeCall<{ supported: boolean }>({ type: 'AWM_AUTO_SUPPORTED' }).then(
      (r) => setSupported(r.supported === true),
      () => setSupported(false),
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    runtimeCall<{
      featureCloud?: { autoBrowseCloud?: unknown; autoBrowseLabel?: unknown };
    }>({ type: 'AWM_ENGINE_INFO' }).then(
      (info) => {
        if (cancelled) return;
        setEngineCloud(info?.featureCloud?.autoBrowseCloud === true);
        if (typeof info?.featureCloud?.autoBrowseLabel === 'string') {
          setEngineLabel(info.featureCloud.autoBrowseLabel);
        }
      },
      () => {
        if (!cancelled) setEngineCloud(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const poll = () => {
      runtimeCall<AutoState>({ type: 'AWM_AUTO_STATE' }).then(
        (s) => {
          if (!cancelled) setState(s);
        },
        () => undefined,
      );
    };
    poll();
    const id = globalThis.setInterval(poll, 3000);
    return () => {
      cancelled = true;
      globalThis.clearInterval(id);
    };
  }, []);

  const running = state?.status === 'running' || state?.status === 'paused';

  const start = () => {
    if (!goal.trim()) {
      setMsg('Describe the goal first.');
      return;
    }
    setBusy(true);
    setMsg(null);
    runtimeCall<{ started: boolean }>({
      type: 'AWM_AUTO_START',
      goal: goal.trim(),
      startUrl: startUrl.trim(),
      maxSteps: 40,
      closeOnDone: false,
    }).then(
      () => {
        setBusy(false);
        setMsg('Agent started in its own tab group. Hands off the mouse while it drives.');
      },
      (err: unknown) => {
        setBusy(false);
        setMsg(err instanceof Error ? err.message : String(err));
      },
    );
  };

  const stop = () => {
    setStopping(true);
    runtimeCall({ type: 'AWM_AUTO_STOP' }).then(
      () => setStopping(false),
      () => setStopping(false),
    );
  };

  return (
    <section
      aria-label="Anonymous auto browse"
      className="rounded-2xl border border-zinc-200 bg-white p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className={`h-2 w-2 shrink-0 rounded-full ${
              state?.status === 'running'
                ? 'bg-emerald-400'
                : state?.status === 'paused'
                  ? 'bg-amber-400'
                  : state?.status === 'error'
                    ? 'bg-red-400'
                    : 'bg-zinc-600'
            }`}
          />
          <p className="text-xs font-semibold text-black">Auto Browse</p>
        </div>
        <button
          type="button"
          onClick={openAutoSettings}
          className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-black hover:bg-zinc-200 hover:text-black"
        >
          Full Auto Browse settings
        </button>
      </div>

      {engineCloud === true ? (
        <p className="mt-1 rounded bg-amber-100 px-1 text-xs text-black">
          Online model: pages the agent sees - screenshots, content, cursor moves and typing - can
          be sent to {engineLabel}.
        </p>
      ) : (
        <p className="mt-1 text-xs text-black">
          On-device / local model: browsing data stays in this browser.
        </p>
      )}

      {supported === false ? (
        <p className="mt-1.5 rounded-md border border-amber-600/50 bg-amber-100 px-2 py-1.5 text-xs text-black">
          Auto Browse needs Chrome/Edge (debugger API).
        </p>
      ) : (
        <>
          <p className="mt-1 truncate text-xs text-black">
            {!state || state.status === 'idle'
              ? 'AI agent in its own tab group'
              : state.status === 'running'
                ? `Browsing${state.currentUrl ? ` · ${state.currentUrl.slice(0, 40)}` : ''}`
                : state.status === 'paused'
                  ? 'On a human-like break…'
                  : state.status === 'done'
                    ? 'Finished — review agent tabs'
                    : state.status === 'error'
                      ? 'Stopped with an error'
                      : 'Stopped'}
          </p>
          <div className="mt-1.5 space-y-1.5">
            <div>
              <label htmlFor="awm-auto-goal" className="mb-0.5 block text-xs font-medium text-black">
                What should the agent do?
              </label>
              <input
                id="awm-auto-goal"
                type="text"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                disabled={running || busy}
                placeholder="e.g. Find the cheapest evening flight…"
                className="w-full rounded-lg border border-zinc-300 bg-white px-2 py-1.5 text-xs text-black placeholder:text-zinc-500 focus:border-zinc-950 focus:outline-none disabled:opacity-50"
              />
            </div>
            <div>
              <label htmlFor="awm-auto-url" className="mb-0.5 block text-xs font-medium text-black">
                Start URL
              </label>
              <input
                id="awm-auto-url"
                type="text"
                value={startUrl}
                onChange={(e) => setStartUrl(e.target.value)}
                disabled={running || busy}
                placeholder="https://…"
                className="w-full rounded-lg border border-zinc-300 bg-white px-2 py-1.5 font-mono text-xs text-black placeholder:text-zinc-500 focus:border-zinc-950 focus:outline-none disabled:opacity-50"
              />
            </div>
            <div className="flex gap-1.5">
              {!running ? (
                <button
                  type="button"
                  onClick={start}
                  disabled={busy || !goal.trim()}
                  title={!goal.trim() ? 'Describe the goal first.' : 'Start browsing'}
                  className="w-full rounded-full bg-zinc-950 px-2 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500"
                >
                  {busy ? 'Starting…' : 'Start browsing'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stop}
                  disabled={stopping}
                  className="flex-1 rounded-md border border-red-600/60 px-2 py-1.5 text-xs font-semibold text-black hover:bg-red-600/20 disabled:opacity-40"
                >
                  {stopping ? '…' : 'Stop'}
                </button>
              )}
            </div>
            {!goal.trim() && !running && (
              <p className="text-xs text-black">Describe the goal first.</p>
            )}
            {msg && <p className="text-xs text-black">{msg}</p>}
          </div>
        </>
      )}
    </section>
  );
}
