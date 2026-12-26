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
      className="rounded-2xl border border-zinc-200 bg-zinc-50 p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-black">Get started</p>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss setup guide"
          className="rounded px-1 text-xs text-black hover:bg-zinc-200"
        >
          ✕
        </button>
      </div>
      <ol className="mt-1 space-y-1.5 text-xs text-black">
        <li>
          <span className="font-semibold text-black">1. Get an AI engine.</span>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={openAiModel}
              className="rounded-full bg-zinc-950 px-3 py-1 text-xs font-semibold text-white hover:bg-zinc-800"
            >
              Download free offline model
            </button>
            <button
              type="button"
              onClick={openAiModel}
              className="rounded-full border border-zinc-300 px-3 py-1 text-xs font-medium text-black hover:bg-zinc-100"
            >
              Add an API key
            </button>
          </div>
        </li>
        <li>
          <span className="font-semibold text-black">2.</span> Open Chat below and describe
          the look you want.
        </li>
        <li>
          <span className="font-semibold text-black">3.</span> Press the send arrow, check
          the preview on the page, then press Save in the chat.
        </li>
      </ol>
    </section>
  );
}
