interface AllowlistToggleProps {
  site: string;
  checked: boolean;
  disabled: boolean;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
}

export function AllowlistToggle({ site, checked, disabled, busy, onToggle }: AllowlistToggleProps) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2">
      <span className="min-w-0 text-xs text-zinc-300">
        Active on <span className="break-all font-mono text-[11px] text-zinc-100">{site}</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={`AI Website Modifier active on ${site}`}
        disabled={disabled || busy}
        onClick={() => onToggle(!checked)}
        title={checked ? `Pause on ${site}` : `Enable on ${site}`}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${checked ? 'bg-violet-600' : 'bg-zinc-700'}`}
      >
        <span
          aria-hidden="true"
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${checked ? 'left-[18px]' : 'left-0.5'}`}
        />
      </button>
    </div>
  );
}
