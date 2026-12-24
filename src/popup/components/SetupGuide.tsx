import { useState } from 'react';
import { openOptionsAt } from '../api';

const DISMISS_KEY = 'awm_guide_dismissed';

/** Compact first-run guide at the top of the panel. Dismiss persists. */
export function SetupGuide() {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return globalThis.localStorage?.getItem(DISMISS_KEY) === '1';
    } catch {
      return false;
    }
  });
  if (dismissed) return null;

  const dismiss = (): void => {
    try {
      globalThis.localStorage?.setItem(DISMISS_KEY, '1');
    } catch {
      /* storage unavailable — hide for this session only */
    }
    setDismissed(true);
  };

  const openAiModel = (): void => openOptionsAt('#ai-model');

  return (
    <section
      aria-label="Get started"
      className="rounded-lg border border-violet-500/40 bg-violet-950/30 px-3 py-2"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold text-zinc-100">Get started</p>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss setup guide"
          className="rounded px-1 text-xs text-zinc-200 hover:bg-violet-800 hover:text-white"
        >
          ✕
        </button>
      </div>
      <ol className="mt-1 space-y-1.5 text-xs text-zinc-200">
        <li>
          <span className="font-semibold text-zinc-100">1. Get an AI engine.</span>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={openAiModel}
              className="rounded-md bg-violet-600 px-2 py-1 text-xs font-semibold text-white hover:bg-violet-500"
            >
              Download free offline model
            </button>
            <button
              type="button"
              onClick={openAiModel}
              className="rounded-md border border-zinc-600 px-2 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-800"
            >
              Add an API key
            </button>
          </div>
        </li>
        <li>
          <span className="font-semibold text-zinc-100">2.</span> Describe the look you want in
          the box below.
        </li>
        <li>
          <span className="font-semibold text-zinc-100">3.</span> Press Generate, compare
          Before/After, then Save.
        </li>
      </ol>
    </section>
  );
}
