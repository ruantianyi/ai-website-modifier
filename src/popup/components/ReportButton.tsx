import { useState } from 'react';
import type { ReportOutcome } from '../api';

interface ReportButtonProps {
  site: string | undefined;
  disabled: boolean;
  onReport: (description: string) => Promise<ReportOutcome | void>;
}

const MAX_DESCRIPTION_LENGTH = 500;

export function ReportButton({ site, disabled, onReport }: ReportButtonProps) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentMessage, setSentMessage] = useState<string | null>(null);

  const close = (): void => {
    setOpen(false);
    setDescription('');
    setError(null);
  };

  const send = async (): Promise<void> => {
    const trimmed = description.trim();
    if (trimmed.length < 5) {
      setError('Describe the problem in a few words.');
      return;
    }
    setSending(true);
    setError(null);
    try {
      const outcome = await onReport(trimmed);
      const status = outcome?.status;
      if (status === 'proposed') {
        setSentMessage('Report sent - approve the fix in Settings > Auto-Heal.');
      } else if (status === 'skipped') {
        setSentMessage(
          'Report noted - auto-heal is off, so nothing was changed. Turn it on in Settings > Auto-Heal.',
        );
      } else if (status === 'failed') {
        setSentMessage('Report sent, but the automatic fix failed.');
      } else {
        setSentMessage('Thanks — the breakage report was sent.');
      }
      setOpen(false);
      setDescription('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  if (sentMessage) {
    return (
      <p className="text-center text-xs text-black">
        {sentMessage}
        <button type="button" onClick={() => setSentMessage(null)} className="ml-1 underline underline-offset-2 hover:opacity-70">
          Report another
        </button>
      </p>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        title={site ? `Report that ${site} looks broken` : 'Open a website to report a problem'}
        className="text-xs text-black underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
      >
        Report broken
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-zinc-200 bg-white p-2 text-left">
      <label htmlFor="awm-report" className="text-xs font-medium text-black">
        What looks broken{site ? ` on ${site}` : ''}?
      </label>
      <textarea
        id="awm-report"
        value={description}
        disabled={sending}
        onChange={(event) => setDescription(event.target.value.slice(0, MAX_DESCRIPTION_LENGTH))}
        rows={2}
        placeholder="The checkout button disappeared after applying…"
        className="mt-1 w-full rounded-md border border-zinc-300 bg-zinc-100 px-2 py-1.5 text-xs text-black placeholder:text-zinc-500 focus:border-zinc-950 focus:outline-none"
      />
      {error && (
        <p role="alert" className="mt-0.5 text-xs text-black">
          {error}
        </p>
      )}
      <div className="mt-1 flex gap-1.5">
        <button
          type="button"
          onClick={() => void send()}
          disabled={sending}
          className="rounded-full bg-zinc-950 px-3 py-1 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-60"
        >
          {sending ? 'Sending…' : 'Send report'}
        </button>
        <button
          type="button"
          onClick={close}
          disabled={sending}
          className="rounded-full border border-zinc-300 px-3 py-1 text-xs font-medium text-black hover:bg-zinc-100 disabled:opacity-60"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
