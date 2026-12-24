import { useState } from 'react';

/* ---------- Toggle ---------- */

interface ToggleProps {
  id?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

export function Toggle({ id, checked, onChange, label, disabled }: ToggleProps) {
  return (
    <button
      type="button"
      id={id}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        checked ? 'bg-violet-600' : 'bg-zinc-700'
      }`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
          checked ? 'left-[22px]' : 'left-0.5'
        }`}
      />
    </button>
  );
}

/* ---------- Slider ---------- */

interface SliderProps {
  id?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}

export function Slider({ id, value, min, max, step = 1, onChange, format }: SliderProps) {
  return (
    <span className="flex items-center gap-2">
      <input
        type="range"
        id={id}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-36 cursor-pointer appearance-none rounded-full bg-zinc-700 accent-violet-500"
      />
      <span className="w-14 text-right font-mono text-xs text-zinc-300">{format ? format(value) : value}</span>
    </span>
  );
}

/* ---------- Select ---------- */

interface SelectProps {
  id?: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (v: string) => void;
  label: string;
}

export function Select({ id, value, options, onChange, label }: SelectProps) {
  return (
    <select
      id={id}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100 focus:border-violet-500 focus:outline-none"
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/* ---------- RadioGroup (segmented single-choice) ---------- */

interface RadioOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

interface RadioGroupProps<T extends string> {
  id?: string;
  label: string;
  value: T;
  options: Array<RadioOption<T>>;
  onChange: (next: T) => void;
  disabled?: boolean;
  layout?: 'segmented' | 'stacked';
}

export function RadioGroup<T extends string>({
  id,
  label,
  value,
  options,
  onChange,
  disabled,
  layout = 'segmented',
}: RadioGroupProps<T>) {
  if (layout === 'stacked') {
    return (
      <span id={id} role="radiogroup" aria-label={label} className="flex w-full flex-col gap-1.5">
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(o.value)}
              className={`rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                selected
                  ? 'border-violet-500 bg-violet-600/15'
                  : 'border-zinc-800 bg-zinc-950 hover:border-zinc-700'
              }`}
            >
              <span className={`block text-sm font-medium ${selected ? 'text-violet-200' : 'text-zinc-200'}`}>
                {o.label}
              </span>
              {o.hint && <span className="mt-0.5 block text-xs text-zinc-300">{o.hint}</span>}
            </button>
          );
        })}
      </span>
    );
  }
  return (
    <span id={id} role="radiogroup" aria-label={label} className="inline-flex overflow-hidden rounded-lg border border-zinc-700">
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={selected}
            title={o.hint}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={`px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              selected ? 'bg-violet-600 text-white' : 'bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </span>
  );
}

/* ---------- ProgressBar ---------- */

interface ProgressBarProps {
  percent: number;
  label?: string;
}

export function ProgressBar({ percent, label }: ProgressBarProps) {
  const p = Math.min(100, Math.max(0, Math.round(percent)));
  return (
    <span
      className="block w-full"
      role="progressbar"
      aria-valuenow={p}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label ?? 'Progress'}
    >
      <span className="flex items-center gap-2">
        <span className="block h-2 flex-1 overflow-hidden rounded-full bg-zinc-800">
          <span className="block h-full rounded-full bg-violet-500 transition-all" style={{ width: `${p}%` }} />
        </span>
        <span className="font-mono text-xs text-zinc-400">{p}%</span>
      </span>
    </span>
  );
}

/* ---------- TextField ---------- */

interface TextFieldProps {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  label: string;
  type?: string;
  maxLength?: number;
  mono?: boolean;
}

export function TextField({ id, value, onChange, placeholder, label, type = 'text', maxLength, mono }: TextFieldProps) {
  return (
    <input
      type={type}
      id={id}
      aria-label={label}
      value={value}
      maxLength={maxLength}
      onChange={(e) => onChange(maxLength ? e.target.value.slice(0, maxLength) : e.target.value)}
      placeholder={placeholder}
      className={`w-64 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-400 focus:border-violet-500 focus:outline-none ${
        mono ? 'font-mono' : ''
      }`}
    />
  );
}

/* ---------- NumberField ---------- */

interface NumberFieldProps {
  id?: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  label: string;
}

export function NumberField({ id, value, min, max, onChange, label }: NumberFieldProps) {
  return (
    <span className="flex items-center gap-1">
      <button
        type="button"
        aria-label={`Decrease ${label}`}
        onClick={() => onChange(Math.max(min, value - 1))}
        className="rounded-md bg-zinc-800 px-2 py-1 text-sm text-zinc-300 hover:bg-zinc-700"
      >
        −
      </button>
      <input
        type="number"
        id={id}
        aria-label={label}
        value={value}
        min={min}
        max={max}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, Math.round(n))));
        }}
        className="w-14 rounded-md border border-zinc-700 bg-zinc-950 px-1 py-1 text-center text-sm text-zinc-100 focus:border-violet-500 focus:outline-none"
      />
      <button
        type="button"
        aria-label={`Increase ${label}`}
        onClick={() => onChange(Math.min(max, value + 1))}
        className="rounded-md bg-zinc-800 px-2 py-1 text-sm text-zinc-300 hover:bg-zinc-700"
      >
        +
      </button>
    </span>
  );
}

/* ---------- ApiKeyField ---------- */

interface ApiKeyFieldProps {
  id?: string;
  label: string;
  hasKey: boolean;
  saving: boolean;
  onSave: (key: string) => void | Promise<void>;
  onClear: () => void | Promise<void>;
}

export function ApiKeyField({ id, label, hasKey, saving, onSave, onClear }: ApiKeyFieldProps) {
  const [draft, setDraft] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async (): Promise<void> => {
    const key = draft.trim();
    if (!key) return;
    setError(null);
    try {
      await onSave(key);
      setDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleClear = async (): Promise<void> => {
    setError(null);
    try {
      await onClear();
      setDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <span className="flex flex-col items-end gap-1">
    <span className="flex items-center gap-1.5">
      <span className={`h-2 w-2 rounded-full ${hasKey ? 'bg-emerald-400' : 'bg-zinc-600'}`} title={hasKey ? 'Key stored' : 'No key stored'} />
      <input
        type={revealed ? 'text' : 'password'}
        id={id}
        aria-label={label}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={hasKey ? '•••••••• (stored)' : 'Paste API key…'}
        autoComplete="off"
        spellCheck={false}
        className="w-52 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-400 focus:border-violet-500 focus:outline-none"
      />
      <button
        type="button"
        onClick={() => setRevealed((r) => !r)}
        title={revealed ? 'Hide key' : 'Show key'}
        aria-label={revealed ? 'Hide key' : 'Show key'}
        className="rounded-md bg-zinc-800 px-2 py-1.5 text-xs text-zinc-300 hover:bg-zinc-700"
      >
        {revealed ? '🙈' : '👁'}
      </button>
      <button
        type="button"
        disabled={saving || draft.trim().length === 0}
        onClick={() => void handleSave()}
        className="rounded-md bg-violet-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
      >
        {saving ? '…' : 'Save'}
      </button>
      {hasKey && (
        <button
          type="button"
          onClick={() => void handleClear()}
          className="rounded-md px-2 py-1.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-red-400"
        >
          Remove
        </button>
      )}
    </span>
    {error && (
      <span role="alert" className="text-xs text-red-300">
        Could not save key: {error}
      </span>
    )}
    </span>
  );
}

/* ---------- StoreStatusLine ---------- */

interface StoreStatusLineProps {
  status: 'loading' | 'ready' | 'saving' | 'error';
  savedLabel?: string;
}

/** Footer line for the self-contained sections bound to chrome.storage.local. */
export function StoreStatusLine({ status, savedLabel = 'Saved to this browser' }: StoreStatusLineProps) {
  if (status === 'loading') return <p className="text-xs text-zinc-300">Loading…</p>;
  if (status === 'saving') return <p className="text-xs text-amber-300">Saving…</p>;
  if (status === 'error') {
    return <p className="text-xs text-red-300">Could not load or save these settings. Reload the page to retry.</p>;
  }
  return <p className="text-xs text-zinc-400">✓ {savedLabel}</p>;
}

/* ---------- Buttons ---------- */

interface ActionButtonProps {
  onClick: () => void;
  children: string;
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  title?: string;
}

export function ActionButton({ onClick, children, variant = 'secondary', disabled, title }: ActionButtonProps) {
  const styles =
    variant === 'primary'
      ? 'bg-violet-600 text-white hover:bg-violet-500'
      : variant === 'danger'
        ? 'bg-red-600/15 text-red-300 border border-red-500/50 hover:bg-red-600/25'
        : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700';
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`rounded-lg px-3 py-1.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${styles}`}
    >
      {children}
    </button>
  );
}
