import type { ReactNode } from 'react';

interface Props {
  id: string;
  title: string;
  description: string;
  children: ReactNode;
}

/** Settings section wrapper: title + description + card body. */
export function Section({ id, title, description, children }: Props) {
  return (
    <section id={`section-${id}`} aria-label={title} className="scroll-mt-6 rounded-xl border border-zinc-800 bg-zinc-900/60">
      <div className="border-b border-zinc-800 px-5 py-4">
        <h2 className="text-base font-bold text-zinc-100">{title}</h2>
        <p className="mt-0.5 text-sm text-zinc-400">{description}</p>
      </div>
      <div className="space-y-4 px-5 py-4">{children}</div>
    </section>
  );
}

interface RowProps {
  label: string;
  hint?: string;
  control: ReactNode;
  htmlFor?: string;
}

/** Label + hint + control row used across all settings sections. */
export function SettingRow({ label, hint, control, htmlFor }: RowProps) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="block text-sm font-medium text-zinc-200">
          {label}
        </label>
        {hint && <p className="mt-0.5 text-xs text-zinc-500">{hint}</p>}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}
