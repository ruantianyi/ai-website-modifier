import { useState } from 'react';

interface ReportButtonProps {
  site: string | undefined;
  disabled: boolean;
  onReport: (description: string) => Promise<void>;
}

const MAX_DESCRIPTION_LENGTH = 500;

export function ReportButton({ site, disabled, onReport }: ReportButtonProps) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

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
      await onReport(trimmed);
      setSent(true);
      setOpen(false);
      setDescription('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <p className="text-[11px] text-emerald-300">
        Thanks — the breakage report was sent.
        <button type="button" onClick={() => setSent(false)} className="ml-1 underline hover:text-emerald-200">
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
        className="rounded-md px-1.5 py-1 text-[11px] font-medium text-zinc-500 hover:bg-zinc-800 hover:text-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Report broken
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-2">
      <label htmlFor="awm-report" className="text-xs font-medium text-zinc-200">
        What looks broken{site ? ` on ${site}` : ''}?
      </label>
      <textarea
        id="awm-report"
        value={description}
        disabled={sending}
        onChange={(event) => setDescription(event.target.value.slice(0, MAX_DESCRIPTION_LENGTH))}
        rows={2}
        placeholder="The checkout button disappeared after applying…"
        className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none"
      />
      {error && (
        <p role="alert" className="mt-0.5 text-[11px] text-red-300">
          {error}
        </p>
      )}
      <div className="mt-1 flex gap-1.5">
        <button
          type="button"
          onClick={() => void send()}
          disabled={sending}
          className="rounded-md bg-amber-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-amber-500 disabled:opacity-60"
        >
          {sending ? 'Sending…' : 'Send report'}
        </button>
        <button
          type="button"
          onClick={close}
          disabled={sending}
          className="rounded-md bg-zinc-800 px-2 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-700 disabled:opacity-60"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
