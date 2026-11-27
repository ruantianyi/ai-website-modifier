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

/** Compact auto-browse status + stop + settings shortcut for the popup. */
export function AutoBrowseRow() {
  const [state, setState] = useState<AutoState | null>(null);
  const [stopping, setStopping] = useState(false);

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
      className="flex items-center justify-between gap-2 rounded-lg border border-zinc-700/60 bg-zinc-900 px-3 py-2"
    >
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
        <div className="min-w-0">
          <p className="text-xs font-semibold text-zinc-200">Auto Browse</p>
          <p className="truncate text-[11px] text-zinc-500">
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
        </div>
      </div>
      <div className="flex shrink-0 gap-1.5">
        {running && (
          <button
            type="button"
            onClick={stop}
            disabled={stopping}
            className="rounded-md border border-red-600/60 px-2 py-1 text-xs font-semibold text-red-300 hover:bg-red-600/20 disabled:opacity-40"
          >
            {stopping ? '…' : 'Stop'}
          </button>
        )}
        <button
          type="button"
          onClick={openAutoSettings}
          className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
        >
          Open
        </button>
      </div>
    </section>
  );
}
