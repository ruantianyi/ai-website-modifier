import type { PickedTarget } from '../types';

interface TargetChipProps {
  target: PickedTarget | null;
  picking: boolean;
  disabled: boolean;
  onPick: () => void;
  onClear: () => void;
}

export function TargetChip({ target, picking, disabled, onPick, onClear }: TargetChipProps) {
  if (!target) {
    return (
      <button
        type="button"
        onClick={onPick}
        disabled={disabled || picking}
        title="Click an element on the page to target it (the popup will close, then reopen to continue)"
        className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-400 bg-zinc-100/60 px-2 py-2 text-xs font-medium text-black hover:border-violet-500 hover:text-black focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span aria-hidden="true">⌖</span>
        {picking ? 'Opening picker…' : 'Pick element on page'}
      </button>
    );
  }
  return (
    <div className="flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 px-2 py-1.5">
      <span aria-hidden="true" className="text-black">
        ⌖
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium text-black" title={target.label}>
          {target.label}
        </p>
        <code className="block truncate font-mono text-xs text-black" title={target.selector}>
          {target.selector}
        </code>
      </div>
      <button
        type="button"
        onClick={onPick}
        disabled={disabled || picking}
        title="Pick a different element"
        className="rounded-md px-1.5 py-1 text-xs font-medium text-black hover:bg-zinc-200 hover:text-black disabled:opacity-50"
      >
        Re-pick
      </button>
      <button
        type="button"
        onClick={onClear}
        disabled={disabled}
        aria-label="Clear selected element"
        title="Clear selected element"
        className="rounded-md px-1.5 py-1 text-xs text-black hover:bg-zinc-200 hover:text-black disabled:opacity-50"
      >
        ✕
      </button>
    </div>
  );
}
