import type { ScopeMode } from '../types';

interface ModeToggleProps {
  mode: ScopeMode;
  disabled: boolean;
  onChange: (mode: ScopeMode) => void;
}

export function ModeToggle({ mode, disabled, onChange }: ModeToggleProps) {
  const base =
    'rounded-md px-2 py-1.5 text-xs font-medium transition-colors focus:outline-none disabled:cursor-not-allowed disabled:opacity-50';
  const active = 'bg-violet-600 text-white shadow';
  const inactive = 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100';
  return (
    <div
      role="group"
      aria-label="Restyle scope"
      className="grid grid-cols-2 gap-1 rounded-lg bg-zinc-900 p-1 ring-1 ring-zinc-800"
    >
      <button
        type="button"
        aria-pressed={mode === 'page'}
        disabled={disabled}
        onClick={() => onChange('page')}
        title="Restyle the entire page"
        className={`${base} ${mode === 'page' ? active : inactive}`}
      >
        Whole page
      </button>
      <button
        type="button"
        aria-pressed={mode === 'element'}
        disabled={disabled}
        onClick={() => onChange('element')}
        title="Restyle one picked element"
        className={`${base} ${mode === 'element' ? active : inactive}`}
      >
        Single element
      </button>
    </div>
  );
}
