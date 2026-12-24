import { useEffect, useState } from 'react';
import { Section, SettingRow } from '../components/Section';
import { ActionButton, NumberField, TextField, Toggle } from '../components/controls';
import { FeatureModelPicker } from '../components/FeatureModelPicker';
import {
  loadSettings,
  onSettingsChanged,
  saveSettings,
  type FeatureModelChoice,
  type ReStyleSettings,
} from '../../shared/settings';

interface AutoStateMsg {
  status: 'idle' | 'running' | 'paused' | 'done' | 'error' | 'stopped';
  goal: string;
  startedAt: number;
  steps: number;
  currentUrl: string | null;
  log: Array<{ at: number; kind: string; text: string }>;
  error?: string;
}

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

/**
 * AutoBrowse: anonymous AI browsing in its own tab group. The agent drives
 * real trusted input (debugger-level mouse/keyboard with human motion),
 * takes human-like breaks, and leaves zero automation metadata behind.
 */
export function AutoBrowseSection() {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [goal, setGoal] = useState('');
  const [startUrl, setStartUrl] = useState('https://www.google.com');
  const [maxSteps, setMaxSteps] = useState(40);
  const [closeOnDone, setCloseOnDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [state, setState] = useState<AutoStateMsg | null>(null);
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

  const saveAutoBrowseModel = (choice: FeatureModelChoice) => {
    if (!v1) return;
    const next = { ...v1, featureModels: { ...v1.featureModels, autoBrowse: choice } };
    setV1(next);
    void saveSettings(next).catch(() => undefined);
  };

  useEffect(() => {
    runtimeCall<{ supported: boolean }>({ type: 'AWM_AUTO_SUPPORTED' }).then(
      (r) => setSupported(r.supported === true),
      () => setSupported(false),
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    const poll = () => {
      runtimeCall<AutoStateMsg>({ type: 'AWM_AUTO_STATE' }).then(
        (s) => {
          if (!cancelled) setState(s);
        },
        () => undefined,
      );
    };
    poll();
    const id = globalThis.setInterval(poll, 2000);
    return () => {
      cancelled = true;
      globalThis.clearInterval(id);
    };
  }, []);

  const running = state?.status === 'running' || state?.status === 'paused';

  const start = () => {
    if (!goal.trim()) {
      setMsg('Describe the browsing goal first.');
      return;
    }
    setBusy(true);
    setMsg(null);
    runtimeCall<{ started: boolean }>({
      type: 'AWM_AUTO_START',
      goal: goal.trim(),
      startUrl: startUrl.trim(),
      maxSteps,
      closeOnDone,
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
    setBusy(true);
    runtimeCall({ type: 'AWM_AUTO_STOP' }).then(
      () => setBusy(false),
      () => setBusy(false),
    );
  };

  const closeTabs = () => {
    runtimeCall<{ closed: number }>({ type: 'AWM_AUTO_CLOSE_TABS' }).then(
      (r) => setMsg(`Closed ${r.closed} agent tab(s).`),
      (err: unknown) => setMsg(err instanceof Error ? err.message : String(err)),
    );
  };

  return (
    <Section
      id="auto-browse"
      title="Anonymous Auto Browse"
      description="An AI agent that browses in its own tab group with human-indistinguishable input — and zero automation metadata."
    >
      {supported === false && (
        <p className="rounded-lg border border-amber-600/50 bg-amber-100 px-3 py-2 text-xs text-black">
          Auto Browse needs Chrome: this browser has no debugger API for trusted input, so the
          agent cannot drive it undetectably.
        </p>
      )}
      <div className="rounded-lg border border-zinc-300 bg-white p-3 text-xs leading-relaxed text-black">
        <p className="font-medium text-black">How it stays anonymous</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          <li>Real trusted OS-level mouse/keyboard events (debugger-driven) — never synthetic scripts.</li>
          <li>Human motion: curved paths, ≤5px cursor inaccuracy, ≤15px scroll inaccuracy, typing rhythm with corrected typos, hover dwells, think pauses.</li>
          <li>Idle micro-drifts so the cursor never sits frozen, plus human-like breaks up to a minute every 5–15 minutes.</li>
          <li>Zero artifacts: no extension CSS, clutter hiding, or overlays in driven tabs; no headers, UA, or fingerprint changes; metadata stays clean.</li>
          <li>Always looks active: driven tabs report visible + focused to every page script (even while you work elsewhere) — your window never loses focus.</li>
          <li>Hard rails: never touches passwords, logins, payments, or captchas (it stops and reports instead).</li>
        </ul>
        <p className="mt-2 font-medium text-black">
          While a session runs, Chrome shows a debugging infobar (required, invisible to sites) —
          don’t fight the agent for the mouse. You CAN keep using other windows:
          agent tabs never steal focus — every site still sees them as the
          focused, active tab.
        </p>
      </div>

      {v1 && (
        <>
          <FeatureModelPicker
            label="Model for Auto Browse"
            value={v1.featureModels.autoBrowse}
            onChange={saveAutoBrowseModel}
          />
          <p className="text-xs text-black">
            On-device models cannot drive Auto Browse yet; choosing one shows an error at start.
          </p>
        </>
      )}
      <SettingRow
        label="Goal"
        hint="Plain language, e.g. “Find the cheapest 4K monitor on example.com and summarize the top 3.”"
        htmlFor="ab-goal"
        control={
          <TextField
            id="ab-goal"
            label="Browsing goal"
            value={goal}
            onChange={setGoal}
            placeholder="What should the agent do?"
          />
        }
      />
      <SettingRow
        label="Start URL"
        hint="First page the agent opens in its group."
        htmlFor="ab-url"
        control={
          <TextField
            id="ab-url"
            label="Start URL"
            value={startUrl}
            onChange={setStartUrl}
            placeholder="https://…"
            mono
          />
        }
      />
      <SettingRow
        label="Max steps"
        hint="Safety budget per session (1–200)."
        htmlFor="ab-steps"
        control={
          <NumberField
            id="ab-steps"
            label="Max steps"
            value={maxSteps}
            min={1}
            max={200}
            onChange={setMaxSteps}
          />
        }
      />
      <SettingRow
        label="Close tabs when done"
        hint="Off keeps agent tabs open for review."
        htmlFor="ab-close"
        control={
          <Toggle
            id="ab-close"
            label="Close tabs when done"
            checked={closeOnDone}
            onChange={setCloseOnDone}
          />
        }
      />

      <div className="flex gap-2">
        <ActionButton variant="primary" disabled={busy || running || supported === false} onClick={start}>
          {busy ? 'Working…' : 'Start browsing'}
        </ActionButton>
        <ActionButton disabled={busy || !running} onClick={stop}>
          Stop
        </ActionButton>
        <ActionButton disabled={busy} onClick={closeTabs}>
          Close agent tabs
        </ActionButton>
      </div>
      {msg && <p className="text-xs text-black">{msg}</p>}

      <div className="rounded-lg border border-zinc-300 bg-white p-3">
        <p className="text-sm font-medium text-black">
          Session: {state ? state.status : '…'}
          {state && state.steps > 0 ? ` · step ${state.steps}` : ''}
        </p>
        {state?.currentUrl && (
          <p className="mt-0.5 truncate font-mono text-[11px] text-black" title={state.currentUrl}>
            {state.currentUrl}
          </p>
        )}
        {state?.error && <p className="mt-1 text-xs text-red-400">{state.error}</p>}
        {state && state.log.length > 0 ? (
          <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto font-mono text-[11px] leading-snug text-black">
            {state.log
              .slice(-30)
              .reverse()
              .map((e, i) => (
                <li key={`${e.at}-${i}`}>
                  <span className="text-black">
                    {new Date(e.at).toLocaleTimeString()} [{e.kind}]
                  </span>{' '}
                  {e.text}
                </li>
              ))}
          </ul>
        ) : (
          <p className="mt-1 text-xs text-black">No session activity yet.</p>
        )}
      </div>
    </Section>
  );
}
