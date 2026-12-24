import { useEffect, useRef, useState } from 'react';
import type { DownloadProgress } from '../../ai/localModels';
import {
  formatBytes,
  formatSizeMB,
  getDownloadCache,
  preloadLocalModel,
  setDownloadCacheEntry,
} from '../storage';

type DlState = 'idle' | 'downloading' | 'done' | 'cancelled' | 'error';

interface Props {
  modelId: string;
  backend: string;
  sizeMB: number;
  nanoStatus?: string;
  onUseDownloadable?: () => void;
}

/**
 * Offline download area for the selected local model. Driven by the existing
 * storage helpers (download receipts + preload). `preloadLocalModel` has no
 * abort API, so Cancel only stops the panel UI: the browser may still finish
 * caching in the background, and the success receipt is recorded anyway.
 */
export function LocalModelDownload({ modelId, backend, sizeMB, nanoStatus, onUseDownloadable }: Props) {
  const [state, setState] = useState<DlState>('idle');
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancelledRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelledRef.current = true;
    };
  }, []);

  // On mount / model change: show the cached state when a receipt exists.
  useEffect(() => {
    cancelledRef.current = false;
    setState('idle');
    setProgress(null);
    setError(null);
    let stale = false;
    void getDownloadCache()
      .then((cache) => {
        if (stale || !mountedRef.current) return;
        if (cache[modelId]) setState('done');
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [modelId]);

  if (backend === 'chrome-nano') {
    const nanoUnavailable =
      nanoStatus !== undefined &&
      (nanoStatus.includes('none') || nanoStatus.includes('Not available'));
    if (nanoUnavailable) {
      return (
        <div className="mt-2">
          <p className="text-xs text-black">
            This browser does not include Gemini Nano (that is Chrome-only). A free downloaded model
            works offline instead.
          </p>
          <button
            type="button"
            onClick={onUseDownloadable}
            className="mt-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-violet-500"
          >
            Use a free downloadable model instead
          </button>
        </div>
      );
    }
    return (
      <p className="mt-2 text-xs text-black">No download needed - built into Chrome.</p>
    );
  }

  const start = (): void => {
    cancelledRef.current = false;
    setError(null);
    setProgress(null);
    setState('downloading');
    void preloadLocalModel(modelId, (p) => {
      if (cancelledRef.current || !mountedRef.current) return;
      setProgress(p);
    }).then(
      ({ backend: resolvedBackend, bytes }) => {
        // Record the receipt even when the panel was cancelled: if the
        // promise resolved, the weights really are cached now.
        void setDownloadCacheEntry({
          modelId,
          backend: resolvedBackend,
          bytes,
          downloadedAt: Date.now(),
        }).catch(() => undefined);
        if (!mountedRef.current || cancelledRef.current) return;
        setState('done');
      },
      (err: unknown) => {
        if (!mountedRef.current || cancelledRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setState('error');
      },
    );
  };

  const cancel = (): void => {
    cancelledRef.current = true;
    setState('cancelled');
  };

  const label =
    state === 'downloading'
      ? `Downloading... ${progress?.percent ?? 0}%`
      : state === 'done'
        ? 'Downloaded - ready to use'
        : state === 'error'
          ? 'Retry download'
          : 'Download model (free, works offline)';

  return (
    <div className="mt-2">
      <p className="text-xs text-black">Download size: {formatSizeMB(sizeMB)}</p>
      <div className="mt-1.5 flex gap-1.5">
        <button
          type="button"
          onClick={start}
          disabled={state === 'downloading' || state === 'done'}
          className="flex-1 rounded-lg bg-violet-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500"
        >
          {label}
        </button>
        {state === 'downloading' && (
          <button
            type="button"
            onClick={cancel}
            className="rounded-lg border border-zinc-400 px-3 py-1.5 text-sm font-medium text-black hover:bg-zinc-200"
          >
            Cancel
          </button>
        )}
      </div>
      {state === 'downloading' && progress && (
        <div className="mt-1.5">
          <div
            className="h-1.5 overflow-hidden rounded-full bg-zinc-200"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
          >
            <div
              className="h-full rounded-full bg-violet-500 transition-[width]"
              style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }}
            />
          </div>
          <p className="mt-1 text-xs text-black">
            {progress.totalBytes > 0
              ? `${formatBytes(progress.loadedBytes)} of ${formatBytes(progress.totalBytes)} · `
              : ''}
            {progress.status}
          </p>
        </div>
      )}
      {state === 'cancelled' && (
        <p className="mt-1.5 text-xs text-black">
          Download cancelled in this panel - the browser may still finish caching it in the
          background.
        </p>
      )}
      {state === 'error' && error && (
        <p className="mt-1.5 text-xs text-black">{error}</p>
      )}
    </div>
  );
}
