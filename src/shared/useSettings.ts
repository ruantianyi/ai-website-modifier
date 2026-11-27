import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ReStyleSettings,
  applyAppearance,
  loadSettings,
  onSettingsChanged,
  saveSettings,
} from './settings';

export type SaveState = 'loading' | 'clean' | 'dirty' | 'saving' | 'saved' | 'error';

/**
 * Load settings once, keep them live across extension pages, and autosave
 * edits with a short debounce. Applies theme/appearance to the document.
 */
export function useSettings(saveDelayMs = 400): {
  settings: ReStyleSettings | null;
  saveState: SaveState;
  update: <K extends keyof ReStyleSettings>(section: K, patch: Partial<ReStyleSettings[K]>) => void;
  replace: (next: ReStyleSettings) => void;
  flush: () => Promise<void>;
} {
  const [settings, setSettings] = useState<ReStyleSettings | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('loading');
  const pending = useRef<ReStyleSettings | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    loadSettings().then(
      (s) => {
        if (!mounted.current) return;
        setSettings(s);
        setSaveState('clean');
        applyAppearance(s.appearance);
      },
      () => {
        if (mounted.current) setSaveState('error');
      },
    );
    const unsubscribe = onSettingsChanged((next) => {
      if (!mounted.current) return;
      pending.current = null;
      setSettings(next);
      setSaveState('clean');
      applyAppearance(next.appearance);
    });
    return () => {
      mounted.current = false;
      unsubscribe();
      globalThis.clearTimeout(timer.current);
    };
  }, []);

  const persist = useCallback(async (next: ReStyleSettings) => {
    setSaveState('saving');
    try {
      await saveSettings(next);
      if (mounted.current && pending.current === next) {
        pending.current = null;
        setSaveState('saved');
        globalThis.setTimeout(() => {
          if (mounted.current) setSaveState((s) => (s === 'saved' ? 'clean' : s));
        }, 1500);
      }
    } catch {
      if (mounted.current) setSaveState('error');
    }
  }, []);

  const scheduleSave = useCallback(
    (next: ReStyleSettings) => {
      pending.current = next;
      setSaveState('dirty');
      globalThis.clearTimeout(timer.current);
      timer.current = globalThis.setTimeout(() => persist(next), saveDelayMs);
    },
    [persist, saveDelayMs],
  );

  const update = useCallback(
    <K extends keyof ReStyleSettings>(section: K, patch: Partial<ReStyleSettings[K]>) => {
      setSettings((prev) => {
        if (!prev) return prev;
        const next: ReStyleSettings = {
          ...prev,
          [section]: { ...(prev[section] as object), ...patch },
        };
        if (section === 'appearance') applyAppearance(next.appearance);
        scheduleSave(next);
        return next;
      });
    },
    [scheduleSave],
  );

  const replace = useCallback(
    (next: ReStyleSettings) => {
      setSettings(next);
      applyAppearance(next.appearance);
      scheduleSave(next);
    },
    [scheduleSave],
  );

  const flush = useCallback(async () => {
    globalThis.clearTimeout(timer.current);
    if (pending.current) await persist(pending.current);
  }, [persist]);

  return { settings, saveState, update, replace, flush };
}

export type SectionStatus = 'loading' | 'ready' | 'saving' | 'error';

/**
 * Self-contained binding for ONE v1 settings section (for options sections
 * rendered without props). Loads the canonical blob, stays live across
 * extension pages, and autosaves patches with a short debounce.
 */
export function useV1Section<K extends keyof ReStyleSettings>(
  section: K,
  saveDelayMs = 400,
): {
  value: ReStyleSettings[K] | null;
  status: SectionStatus;
  save: (patch: Partial<ReStyleSettings[K]>) => void;
} {
  const [value, setValue] = useState<ReStyleSettings[K] | null>(null);
  const [status, setStatus] = useState<SectionStatus>('loading');
  const full = useRef<ReStyleSettings | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    loadSettings().then(
      (s) => {
        if (!mounted.current) return;
        full.current = s;
        setValue(s[section]);
        setStatus('ready');
      },
      () => {
        if (mounted.current) setStatus('error');
      },
    );
    const unsubscribe = onSettingsChanged((next) => {
      if (!mounted.current) return;
      full.current = next;
      setValue(next[section]);
      setStatus('ready');
    });
    return () => {
      mounted.current = false;
      unsubscribe();
      globalThis.clearTimeout(timer.current);
    };
  }, [section]);

  const save = useCallback(
    (patch: Partial<ReStyleSettings[K]>) => {
      const base = full.current;
      if (!base) return;
      const next: ReStyleSettings = {
        ...base,
        [section]: { ...(base[section] as object), ...patch },
      };
      full.current = next;
      setValue(next[section]);
      setStatus('saving');
      globalThis.clearTimeout(timer.current);
      timer.current = globalThis.setTimeout(() => {
        saveSettings(next).then(
          () => {
            if (mounted.current && full.current === next) setStatus('ready');
          },
          () => {
            if (mounted.current) setStatus('error');
          },
        );
      }, saveDelayMs);
    },
    [section, saveDelayMs],
  );

  return { value, status, save };
}
