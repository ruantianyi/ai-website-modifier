import { useEffect, useState } from 'react';
import { findAndPrepareMod, searchPublicMods } from '../../shared/modfinder.js';
import type { PublicMod } from '../../shared/modfinder.js';

interface ModFinderProps {
  site: string;
  onApply(css: string, label: string): Promise<void>;
}

function formatDate(value: string): string {
  if (!value) return 'unknown';
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return 'unknown';
  return new Date(time).toLocaleDateString();
}

function formatWorks(pct: number | null): string {
  if (pct === null || Number.isNaN(pct)) return '—';
  return `${Math.round(pct)}%`;
}

/** Search the public mod gallery, with an AI-pick shortcut and per-row Apply/Preview. */
export function ModFinder({ site, onApply }: ModFinderProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PublicMod[]>([]);
  const [searching, setSearching] = useState(false);
  const [aiPicking, setAiPicking] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiPickId, setAiPickId] = useState<string | null>(null);
  const [aiReason, setAiReason] = useState<string | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false,
  );

  useEffect(() => {
    const update = () => setOffline(navigator.onLine === false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  const busy = searching || aiPicking;

  async function handleFind(): Promise<void> {
    setSearching(true);
    setError(null);
    setAiPickId(null);
    setAiReason(null);
    try {
      const res = await searchPublicMods(query, site);
      setSearched(true);
      if (!res.ok) {
        setResults([]);
        setError(res.error ?? 'Search failed.');
      } else {
        setResults(res.mods);
      }
    } catch (err) {
      setSearched(true);
      setResults([]);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  }

  async function handleAiPick(): Promise<void> {
    setAiPicking(true);
    setError(null);
    try {
      const { mod, reason } = await findAndPrepareMod(query.trim() || site, site);
      setSearched(true);
      if (!mod) {
        setAiPickId(null);
        setAiReason(null);
        setError(reason);
        return;
      }
      setResults((prev) => (prev.some((m) => m.id === mod.id) ? prev : [mod, ...prev]));
      setAiPickId(mod.id);
      setAiReason(reason);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiPicking(false);
    }
  }

  async function handleApply(mod: PublicMod): Promise<void> {
    setApplyingId(mod.id);
    setError(null);
    try {
      await onApply(mod.css, mod.title);
      setAppliedId(mod.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplyingId(null);
    }
  }

  return (
    <section aria-label="Find a public mod" className="space-y-2">
      <div className="flex items-center justify-between">
        <label htmlFor="modfinder-query" className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
          {site ? `Find a public mod for ${site}` : 'Find a public mod'}
        </label>
      </div>

      {offline && (
        <p role="status" className="rounded-lg border border-amber-600/50 bg-amber-950/40 px-2 py-1 text-xs text-amber-300">
          You appear to be offline. Search needs a connection.
        </p>
      )}

      <input
        id="modfinder-query"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !busy) void handleFind();
        }}
        placeholder={site ? `e.g. dark minimal theme for ${site}…` : 'e.g. dark minimal theme…'}
        className="w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-violet-500 focus:outline-none focus:ring-1 focus:ring-violet-500"
      />

      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => void handleFind()}
          disabled={busy}
          className="rounded-lg bg-violet-600 px-4 py-1.5 text-sm font-semibold text-white shadow hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {searching ? 'Searching…' : 'Find'}
        </button>
        <button
          type="button"
          onClick={() => void handleAiPick()}
          disabled={busy}
          title="Ask AI to find and pick the best public mod"
          className="rounded-lg border border-violet-600/60 px-4 py-1.5 text-sm font-semibold text-violet-300 hover:bg-violet-600/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {aiPicking ? 'AI picking…' : 'AI pick'}
        </button>
      </div>

      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}

      {aiReason && aiPickId && (
        <p role="status" className="rounded-lg border border-violet-600/40 bg-violet-950/40 px-2 py-1 text-xs text-violet-200">
          AI pick: {aiReason}
        </p>
      )}

      {!searched && !busy && results.length === 0 && (
        <p className="text-xs text-zinc-500">Search the community gallery, or let AI pick the best match.</p>
      )}
      {searched && !busy && results.length === 0 && !error && (
        <p className="text-xs text-zinc-500">No public mods found. Try different keywords.</p>
      )}

      {results.length > 0 && (
        <>
        <p className="text-[11px] text-zinc-500">Apply previews the design - press Save in the main panel to keep it.</p>
        <ul className="space-y-2">
          {results.map((mod) => (
            <li key={mod.id} className="rounded-lg border border-zinc-700/60 bg-zinc-900 p-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-100">
                    {mod.title}
                    {mod.id === aiPickId && (
                      <span className="ml-2 rounded bg-violet-600/30 px-1.5 py-0.5 text-[10px] font-semibold text-violet-200">
                        AI pick
                      </span>
                    )}
                  </p>
                  <p className="text-[11px] text-zinc-500">
                    by {mod.author} · {mod.installs} installs · rating {mod.rating} · still works{' '}
                    {formatWorks(mod.stillWorksPct)} · {formatDate(mod.updatedAt)}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    onClick={() => setPreviewId((cur) => (cur === mod.id ? null : mod.id))}
                    aria-expanded={previewId === mod.id}
                    className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
                  >
                    {previewId === mod.id ? 'Hide' : 'Preview'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApply(mod)}
                    disabled={applyingId === mod.id}
                    className="rounded-md bg-violet-600 px-2 py-1 text-xs font-semibold text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {applyingId === mod.id ? 'Applying…' : appliedId === mod.id ? 'Previewing - Save to keep it' : 'Apply'}
                  </button>
                </div>
              </div>
              {previewId === mod.id && (
                <pre className="mt-1 max-h-32 overflow-auto rounded-md bg-zinc-950 p-2 text-[11px] leading-snug text-zinc-300">
                  {mod.css.slice(0, 2000)}
                </pre>
              )}
            </li>
          ))}
        </ul>
        </>
      )}
    </section>
  );
}
