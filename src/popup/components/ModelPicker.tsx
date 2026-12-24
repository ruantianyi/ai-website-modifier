import { useEffect, useState } from 'react';
import { getEngineInfo, openOptionsAt, setEngine, type EngineInfo } from '../api';

function shortLabel(modelId: string): string {
  const tail = modelId.split('/').pop() ?? modelId;
  return tail || modelId;
}

function pillText(info: EngineInfo | null): string {
  if (!info) return 'Auto model';
  if (info.mode === 'local') {
    const known = info.localDownloaded.includes(info.localModelId);
    void known;
    return `Local · ${shortLabel(info.localModelId)}`;
  }
  if (info.mode === 'cloud') {
    const first = info.providers[0];
    if (first) return `${first.label} · ${first.model}`;
    return 'Cloud model';
  }
  return 'Auto model';
}

/** Engine picker pill for the chat bar: Auto / on-device / API-key models. */
export function ModelPicker() {
  const [info, setInfo] = useState<EngineInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getEngineInfo().then(
      (loaded) => {
        if (!cancelled) setInfo(loaded);
      },
      () => {
        if (!cancelled) setInfo(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const apply = (patch: { mode?: 'auto' | 'cloud' | 'local'; providerId?: string; localModelId?: string }): void => {
    setBusy(true);
    setEngine(patch).then(
      (next) => {
        setInfo(next);
        setBusy(false);
        setOpen(false);
      },
      () => {
        setBusy(false);
      },
    );
  };

  const openSettings = (): void => {
    setOpen(false);
    openOptionsAt('#ai-model');
  };

  const localOptions: string[] = info
    ? [...info.localDownloaded, ...(info.localDownloaded.includes(info.localModelId) ? [] : [info.localModelId])]
    : [];

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={busy}
        aria-label="Pick AI engine"
        title="Pick the AI engine for this chat"
        className="rounded-full border border-zinc-400 bg-white px-3 py-1.5 text-xs text-black disabled:opacity-50"
      >
        {pillText(info)}
      </button>
      {info &&
        (info.mode === 'local' || (info.mode === 'auto' && info.providers.length === 0) ? (
          <p className="text-xs px-1 text-black">On-device model: nothing leaves this browser.</p>
        ) : (
          <p className="text-xs px-1 bg-amber-100 rounded text-black">
            Online model: this page screenshot and content can be sent to{' '}
            {info.providers[0]?.label ?? info.providers[0]?.id ?? 'the cloud provider'}.
          </p>
        ))}
      {open && (
        <>
          <button
            type="button"
            aria-label="Close engine menu"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-10 cursor-default bg-transparent"
          />
          <div className="absolute bottom-full left-0 z-20 mb-1 max-h-64 w-64 overflow-y-auto rounded-xl border border-zinc-300 bg-white p-1 shadow-lg">
            <p className="px-2 pt-2 text-xs font-semibold text-black">Engine</p>
            <button
              type="button"
              onClick={() => apply({ mode: 'auto' })}
              className="mt-0.5 block w-full rounded-lg px-2 py-1.5 text-left text-xs text-black hover:bg-zinc-100"
            >
              Auto
            </button>
            <p className="px-2 pt-2 text-xs font-semibold text-black">On this device</p>
            {info ? (
              <>
                {localOptions.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => apply({ mode: 'local', localModelId: id })}
                    className="mt-0.5 block w-full rounded-lg px-2 py-1.5 text-left text-xs text-black hover:bg-zinc-100"
                  >
                    {shortLabel(id)}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={openSettings}
                  className="mt-0.5 block w-full rounded-lg px-2 py-1.5 text-left text-xs text-black hover:bg-zinc-100"
                >
                  More models in Settings…
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={openSettings}
                className="mt-0.5 block w-full rounded-lg px-2 py-1.5 text-left text-xs text-black hover:bg-zinc-100"
              >
                More models in Settings…
              </button>
            )}
            <p className="px-2 pt-2 text-xs font-semibold text-black">Your API keys</p>
            {!info || info.providers.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-black">No API keys yet - add one in Settings</p>
            ) : (
              info.providers.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => apply({ mode: 'cloud', providerId: p.id })}
                  className="mt-0.5 block w-full rounded-lg px-2 py-1.5 text-left text-xs text-black hover:bg-zinc-100"
                >
                  {p.label} · {p.model}
                </button>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
