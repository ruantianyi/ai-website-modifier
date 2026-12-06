/**
 * ModelSearchBox — type-to-search model picker with a comprehensive
 * database, dynamic server lists, and free-text fallback.
 *
 * Type to filter: static catalog matches first, then live server models
 * (Ollama /api/tags, LM Studio /v1/models) when `dynamic` is provided.
 * Enter or blur commits whatever is typed, so brand-new model IDs work on
 * day one without waiting for a catalog update.
 */
import { useEffect, useRef, useState } from 'react';
import { searchCatalogModels, type CatalogModel } from '../../ai/modelDatabase';

interface ModelSearchBoxProps {
  id: string;
  label: string;
  provider: string;
  value: string;
  placeholder?: string;
  dynamic?: () => Promise<string[]>;
  onPick: (tag: string) => void;
}

export function ModelSearchBox(props: ModelSearchBoxProps) {
  const [text, setText] = useState(props.value);
  const [open, setOpen] = useState(false);
  const [serverModels, setServerModels] = useState<CatalogModel[]>([]);
  const [highlight, setHighlight] = useState(0);
  const boxRef = useRef<HTMLSpanElement>(null);
  // Latest dynamic fetcher without re-subscribing: depending on `props`
  // identity would refetch on every render (request storm while open).
  const dynamicRef = useRef(props.dynamic);
  dynamicRef.current = props.dynamic;

  // Keep the draft in sync when the stored value changes elsewhere.
  useEffect(() => {
    setText(props.value);
  }, [props.value]);

  useEffect(() => {
    if (!open) return;
    const dynamic = dynamicRef.current;
    if (!dynamic) return;
    let cancelled = false;
    void dynamic()
      .then((tags) => {
        if (cancelled) return;
        setServerModels(tags.slice(0, 60).map((id) => ({ id, label: `${id} (server)` })));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (boxRef.current && e.target instanceof Node && !boxRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const matches = searchCatalogModels(props.provider, text, serverModels, 8);
  // Clamp: matches shrink as the user types, so a stale highlight could
  // index past the end (Enter would commit the wrong row or the raw text).
  const safeHighlight = matches.length === 0 ? 0 : Math.min(highlight, matches.length - 1);
  // Last tag pushed upstream: Enter commits synchronously but the parent's
  // `value` prop updates async — without this the blur handler would fire
  // onPick a second time for the same tag.
  const committedRef = useRef<string | null>(null);

  const commit = (tag: string): void => {
    const trimmed = tag.trim();
    if (!trimmed) return;
    setText(trimmed);
    setOpen(false);
    committedRef.current = trimmed;
    if (trimmed !== props.value) props.onPick(trimmed);
  };

  return (
    <span ref={boxRef} className="relative inline-block w-64">
      <input
        type="text"
        id={props.id}
        aria-label={props.label}
        role="combobox"
        aria-expanded={open && matches.length > 0}
        aria-autocomplete="list"
        value={text}
        placeholder={props.placeholder ?? 'Type to search models…'}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setHighlight(0);
          committedRef.current = null;
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          // Let option clicks land before closing.
          window.setTimeout(() => {
            setOpen(false);
            const trimmed = text.trim();
            if (trimmed && trimmed !== props.value && trimmed !== committedRef.current) {
              committedRef.current = trimmed;
              props.onPick(trimmed);
            }
          }, 120);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && matches.length > 0) {
            e.preventDefault();
            setHighlight((h) => (h + 1) % matches.length);
          } else if (e.key === 'ArrowUp' && matches.length > 0) {
            e.preventDefault();
            setHighlight((h) => (h + matches.length - 1) % matches.length);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            commit(matches[safeHighlight]?.id ?? text);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-violet-500 focus:outline-none"
      />
      {open && matches.length > 0 && (
        <ul
          role="listbox"
          aria-label={`${props.label} suggestions`}
          className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-zinc-700 bg-zinc-900 py-1 shadow-xl"
        >
          {matches.map((m, i) => (
            <li key={m.id}>
              <button
                type="button"
                role="option"
                aria-selected={i === safeHighlight}
                onMouseDown={(e) => {
                  e.preventDefault();
                  commit(m.id);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={`flex w-full flex-col items-start gap-0.5 px-2.5 py-1.5 text-left ${
                  i === safeHighlight ? 'bg-violet-600/30' : 'hover:bg-zinc-800'
                }`}
              >
                <span className="font-mono text-xs text-zinc-100">{m.id}</span>
                {(m.label !== m.id || m.note) && (
                  <span className="text-[11px] text-zinc-400">
                    {[m.label !== m.id ? m.label : null, m.note ?? null]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
