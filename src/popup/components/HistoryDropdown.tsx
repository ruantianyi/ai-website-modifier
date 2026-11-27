import { useEffect, useRef, useState } from 'react';
import type { VersionEntry } from '../types';

interface HistoryDropdownProps {
  versions: VersionEntry[];
  disabled: boolean;
  restoringId: string | null;
  onRestore: (version: VersionEntry) => void;
}

function formatWhen(createdAt: number): string {
  const diffMs = Date.now() - createdAt;
  if (diffMs < 0) return 'just now';
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(createdAt).toLocaleDateString();
}

export function HistoryDropdown({ versions, disabled, restoringId, onRestore }: HistoryDropdownProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const node = event.target as Node | null;
      if (containerRef.current && node && !containerRef.current.contains(node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const empty = versions.length === 0;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled || empty}
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={empty ? 'No saved versions for this site yet.' : 'Restore a previous version'}
        className="flex w-full items-center justify-between rounded-lg bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span>Version history ({versions.length})</span>
        <span aria-hidden="true" className="text-[10px] text-zinc-500">
          {open ? '▲' : '▼'}
        </span>
      </button>
      {open && !empty && (
        <ul
          role="listbox"
          aria-label="Saved versions"
          className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900 p-1 shadow-xl"
        >
          {versions.map((version) => {
            const restoring = restoringId === version.id;
            return (
              <li key={version.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected="false"
                  disabled={restoring || restoringId !== null}
                  onClick={() => {
                    setOpen(false);
                    onRestore(version);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-zinc-800 disabled:opacity-60"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-medium text-zinc-100">
                      {version.label}
                    </span>
                    <span className="block truncate text-[11px] text-zinc-500">
                      {formatWhen(version.createdAt)} ·{' '}
                      {version.scope === 'page' ? 'Whole page' : 'Element'}
                      {version.selector ? ` · ${version.selector}` : ''}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs font-semibold text-violet-300">
                    {restoring ? 'Restoring…' : 'Restore'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
