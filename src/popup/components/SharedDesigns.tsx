import type { SharedDesign } from '../types';

interface SharedDesignsProps {
  designs: SharedDesign[];
  loading: boolean;
  failed: boolean;
  disabled: boolean;
  applyingId: string | null;
  onApply: (design: SharedDesign) => void;
  onRetry: () => void;
}

function formatInstalls(count: number): string {
  if (count < 1000) return `${count}`;
  if (count < 1000000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${(count / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
}

export function SharedDesigns({
  designs,
  loading,
  failed,
  disabled,
  applyingId,
  onApply,
  onRetry,
}: SharedDesignsProps) {
  return (
    <section aria-label="Shared designs for this site" className="rounded-lg border border-zinc-800 bg-zinc-950 p-2.5">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
        Popular for this site
      </h2>
      <p className="mt-0.5 text-[11px] text-zinc-500">Applies immediately to this site.</p>
      {loading ? (
        <p className="mt-1 text-xs text-zinc-500">Loading shared designs…</p>
      ) : failed ? (
        <div className="mt-1 flex items-center justify-between gap-2">
          <p className="text-xs text-zinc-500">Could not load shared designs.</p>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md bg-zinc-800 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-zinc-700"
          >
            Retry
          </button>
        </div>
      ) : designs.length === 0 ? (
        <p className="mt-1 text-xs text-zinc-500">
          No shared designs for this site yet — yours could be the first.
        </p>
      ) : (
        <ul className="mt-1.5 space-y-1.5">
          {designs.map((design) => {
            const applying = applyingId === design.id;
            return (
              <li key={design.id} className="rounded-md border border-zinc-800 bg-zinc-900 p-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-xs font-medium text-zinc-100" title={design.title}>
                    {design.title}
                  </p>
                  <span className="shrink-0 text-[11px] text-zinc-500">
                    {formatInstalls(design.installs)} installs
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[11px] text-zinc-500">
                  by {design.author} · {design.description}
                </p>
                <button
                  type="button"
                  disabled={disabled || applyingId !== null}
                  onClick={() => onApply(design)}
                  title={`Apply "${design.title}" to this site`}
                  className="mt-1.5 w-full rounded-md bg-zinc-800 px-2 py-1 text-[11px] font-semibold text-violet-200 hover:bg-violet-600 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {applying ? 'Applying…' : 'Apply now'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
