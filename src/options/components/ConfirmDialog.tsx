import { useEffect, useState } from 'react';

interface Props {
  title: string;
  body: string;
  confirmWord: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Type-to-confirm dialog for destructive Danger Zone actions. */
export function ConfirmDialog({ title, body, confirmWord, confirmLabel, onConfirm, onCancel }: Props) {
  const [typed, setTyped] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="alertdialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-md rounded-xl border border-red-500/40 bg-white p-5 shadow-2xl">
        <h3 className="text-base font-bold text-black">{title}</h3>
        <p className="mt-1 text-sm text-black">{body}</p>
        <p className="mt-3 text-xs text-black">
          Type <code className="rounded bg-zinc-200 px-1 font-mono text-black">{confirmWord}</code> to confirm.
        </p>
        <input
          // eslint-disable-next-line jsx-a11y/no-autofocus -- dialog UX: focus the confirm input on open
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          aria-label={`Type ${confirmWord} to confirm`}
          className="mt-2 w-full rounded-lg border border-zinc-400 bg-zinc-100 px-2.5 py-1.5 text-sm text-black focus:border-red-500 focus:outline-none"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg bg-zinc-200 px-3 py-1.5 text-sm font-semibold text-black hover:bg-zinc-700"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={typed.trim() !== confirmWord}
            onClick={onConfirm}
            className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
