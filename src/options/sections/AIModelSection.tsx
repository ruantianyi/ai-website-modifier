import { useEffect, useState } from 'react';
import type { AiMode, AiModelSettings, BuiltinAIMode } from '../../shared/settings';

function endpointId(): string {
  return `ep-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}
import { useV1Section } from '../../shared/useSettings';
import { Section, SettingRow } from '../components/Section';
import { ApiKeyField, Select, Slider, StoreStatusLine, TextField, Toggle } from '../components/controls';
import { OLLAMA_MODEL_TIERS, PROVIDER_IDS, PROVIDER_META, getApiKey, getCustomEndpointKey, getProviderModelOverride, listLMStudioModels, listOllamaModels, setApiKey, setCustomEndpointKey, setCustomEndpoints, setOllamaModel, setProviderBaseUrl, setProviderModelOverride } from '../../ai/providers';
import type { CustomEndpoint, ProviderId } from '../../ai/providers';
import { ModelSearchBox } from '../components/ModelSearchBox';
import { LocalModelDownload } from '../components/LocalModelDownload';
import {
  MODEL_CATALOG,
  RAM_TIER_LABELS,
  detectChromeNano,
  detectRamTier,
  getDeviceMemoryGB,
  getModelInfo,
  tierSatisfies,
} from '../../ai/localModels';

const MODE_OPTIONS = [
  { value: 'auto', label: 'Auto (local first, cloud fallback)' },
  { value: 'cloud', label: 'Cloud only (BYOK)' },
  { value: 'local', label: 'Local only (on-device)' },
];

const BUILTIN_OPTIONS = [
  { value: 'auto', label: 'Auto (use when available)' },
  { value: 'nano', label: 'Prefer Chrome Nano' },
  { value: 'off', label: 'Off (never use built-in)' },
];

const TIER_MIN_GB: Record<string, number> = { '2-4': 2, '4-8': 4, '8-16': 8, '16+': 16 };

function formatSizeMB(sizeMB: number): string {
  if (sizeMB <= 0) return 'built-in · no download';
  if (sizeMB >= 1000) return `~${(sizeMB / 1000).toFixed(1)} GB download`;
  return `~${sizeMB} MB download`;
}

function providerHint(id: ProviderId): string {
  const meta = PROVIDER_META[id];
  if (id === 'custom-openai') return 'uses the custom endpoint URL below';
  if (id === 'azure-openai') return 'uses the Azure endpoint URL below (model = deployment name)';
  if (id === 'ollama') return 'uses the Ollama URL + model below · no key needed · fully offline after pull';
  if (id === 'lmstudio') return 'uses the LM Studio URL below · no key needed';
  return `default: ${meta.defaultModel}`;
}

/** Custom endpoints accept an optional key even though the provider layer treats it as optional. */
function providerNeedsKeyField(id: ProviderId): boolean {
  if (id === 'custom-openai') return true;
  return PROVIDER_META[id].needsKey;
}

/**
 * AIModel: generation mode, cloud BYOK providers, custom endpoints, local
 * models, parameters. Self-contained: bound to the v1 `aiModel` section.
 */
export function AIModelSection() {
  const { value: settings, status, save } = useV1Section('aiModel');
  const [keyState, setKeyState] = useState<Record<string, boolean>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [nanoStatus, setNanoStatus] = useState('Checking…');
  const [nanoAvailable, setNanoAvailable] = useState(false);
  const [modelOverrides, setModelOverrides] = useState<Record<string, string>>({});
  const [customKeys, setCustomKeys] = useState<Record<string, boolean>>({});
  const [newLabel, setNewLabel] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [showAllProviders, setShowAllProviders] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const ids = PROVIDER_IDS.filter((id) => providerNeedsKeyField(id));
    void Promise.all(ids.map((id) => getApiKey(id).catch(() => undefined))).then((keys) => {
      if (cancelled) return;
      const next: Record<string, boolean> = {};
      ids.forEach((id, i) => {
        next[id] = keys[i] !== undefined && keys[i] !== '';
      });
      setKeyState(next);
    });
    void Promise.all(PROVIDER_IDS.map((id) => getProviderModelOverride(id).catch(() => undefined))).then(
      (models) => {
        if (cancelled) return;
        const next: Record<string, string> = {};
        PROVIDER_IDS.forEach((id, i) => {
          if (models[i]) next[id] = models[i] as string;
        });
        setModelOverrides(next);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!settings) return;
    for (const e of settings.customEndpoints ?? []) {
      void refreshCustomKey(e.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.customEndpoints]);

  useEffect(() => {
    let cancelled = false;
    void detectChromeNano()
      .then((probe) => {
        if (cancelled) return;
        setNanoAvailable(probe.available);
        setNanoStatus(`${probe.available ? 'Available' : 'Not available'} (${probe.api}) — ${probe.detail}`);
      })
      .catch((err: unknown) => {
        if (!cancelled) setNanoStatus(`Probe failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!settings) {
    return (
      <Section
        id="ai-model"
        title="AI Model"
        description="Choose where restyles are generated: your own cloud keys, custom endpoints, on-device models, or both."
      >
        <StoreStatusLine status={status} />
      </Section>
    );
  }
  const s: AiModelSettings = settings;

  const tier = detectRamTier();
  const deviceGB = getDeviceMemoryGB();
  const localInfo = getModelInfo(s.localModelId);
  const requiredGB = localInfo ? (TIER_MIN_GB[localInfo.minTier] ?? 0) : 0;
  const deviceWarn = deviceGB !== null && localInfo !== undefined && deviceGB < requiredGB;
  const tierWarn = localInfo !== undefined && !tierSatisfies(tier, localInfo.minTier);

  const refreshKey = (id: ProviderId) => {
    void getApiKey(id)
      .then((key) => setKeyState((prev) => ({ ...prev, [id]: key !== undefined && key !== '' })))
      .catch(() => undefined);
  };

  const toggleProvider = (id: string, on: boolean) => {
    if (on) {
      if (!s.preferredOrder.includes(id)) save({ preferredOrder: [...s.preferredOrder, id] });
    } else {
      save({ preferredOrder: s.preferredOrder.filter((p) => p !== id) });
    }
  };

  const moveProvider = (id: string, dir: -1 | 1) => {
    const order = [...s.preferredOrder];
    const i = order.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= order.length) return;
    const tmp = order[i];
    order[i] = order[j];
    order[j] = tmp;
    save({ preferredOrder: order });
  };

  const ollamaTier = OLLAMA_MODEL_TIERS.find((t) => t.id === s.ollamaModel);
  const ollamaRamWarn =
    deviceGB !== null && ollamaTier !== undefined && deviceGB < ollamaTier.minRamGB;

  const saveOllamaModel = (tag: string) => {
    save({ ollamaModel: tag });
    void setOllamaModel(tag).catch(() => undefined);
  };

  const saveModelOverride = (provider: string, tag: string) => {
    void setProviderModelOverride(provider, tag).then(() => {
      setModelOverrides((prev) => {
        if (!tag) {
          const next = { ...prev };
          delete next[provider];
          return next;
        }
        return { ...prev, [provider]: tag };
      });
    }).catch(() => undefined);
  };

  const saveCustomEndpoints = (list: CustomEndpoint[]) => {
    save({ customEndpoints: list });
    void setCustomEndpoints(list).catch(() => undefined);
  };

  const refreshCustomKey = (id: string) => {
    void getCustomEndpointKey(id)
      .then((key) => setCustomKeys((prev) => ({ ...prev, [id]: key !== undefined && key !== '' })))
      .catch(() => undefined);
  };

  const newUrlValid = (() => {
    try {
      const u = new URL(newUrl.trim());
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  })();

  const addCustomEndpoint = () => {
    const baseUrl = newUrl.trim();
    if (!newUrlValid) return;
    let host = baseUrl;
    try {
      host = new URL(baseUrl).host || baseUrl;
    } catch {
      /* keep raw text as the label fallback */
    }
    const entry: CustomEndpoint = {
      id: endpointId(),
      label: newLabel.trim() || host.slice(0, 60),
      baseUrl,
      model: '',
    };
    saveCustomEndpoints([...(s.customEndpoints ?? []), entry]);
    setNewLabel('');
    setNewUrl('');
  };

  const deleteCustomEndpoint = (id: string) => {
    saveCustomEndpoints((s.customEndpoints ?? []).filter((e) => e.id !== id));
    void setCustomEndpointKey(id, '').catch(() => undefined);
    void setProviderModelOverride(`custom:${id}`, '').catch(() => undefined);
    save({ preferredOrder: s.preferredOrder.filter((p) => p !== `custom:${id}`) });
  };

  // Endpoint URLs live in v1 AND in the provider layer's endpoint store
  // (the background syncs them too, but writing both keeps manual edits safe).
  const saveEndpoint = (
    field: 'customBaseUrl' | 'azureBaseUrl' | 'ollamaBaseUrl' | 'lmStudioBaseUrl',
    provider: 'custom-openai' | 'azure-openai' | 'ollama' | 'lmstudio',
    url: string,
  ) => {
    save({ [field]: url } as Partial<AiModelSettings>);
    void setProviderBaseUrl(provider, url).catch(() => undefined);
  };

  return (
    <Section
      id="ai-model"
      title="AI Model"
      description="Choose where restyles are generated: your own cloud keys, custom endpoints, on-device models, or both."
    >
      <SettingRow
        label="Generation mode"
        hint="Auto prefers the free local model and falls back to cloud when needed."
        htmlFor="ai-mode"
        control={
          <Select
            id="ai-mode"
            label="Generation mode"
            value={s.mode}
            options={MODE_OPTIONS}
            onChange={(v) => save({ mode: v as AiMode })}
          />
        }
      />

      <div className="rounded-lg border border-zinc-300 bg-white p-3">
        <p className="text-sm font-medium text-black">Cloud providers (bring your own key)</p>
        <p className="mt-0.5 text-xs text-black">
          Toggle providers on or off and set their priority with ▲▼. Keys are stored only in this browser.
        </p>
        <div className="mt-3 space-y-3">
          {(() => {
            const prominent = PROVIDER_IDS.filter(
              (id) => s.preferredOrder.includes(id) || keyState[id],
            );
            const remaining = PROVIDER_IDS.filter((id) => !prominent.includes(id));
            const collapsedVisible = [...prominent, ...remaining.slice(0, 4)];
            const visible = showAllProviders ? PROVIDER_IDS : collapsedVisible;
            const hiddenCount = PROVIDER_IDS.length - collapsedVisible.length;
            return (
              <>
                {visible.map((id) => {
            const meta = PROVIDER_META[id];
            const enabled = s.preferredOrder.includes(id);
            const rank = s.preferredOrder.indexOf(id);
            const needsKey = providerNeedsKeyField(id);
            const showModelBox = enabled && id !== 'ollama';
            return (
              <div key={id} className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Toggle label={`Enable ${meta.label}`} checked={enabled} onChange={(on) => toggleProvider(id, on)} />
                  {enabled && (
                    <span className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        aria-label={`Move ${meta.label} up`}
                        disabled={rank === 0}
                        onClick={() => moveProvider(id, -1)}
                        className="rounded bg-zinc-200 px-1.5 text-[10px] leading-tight text-black hover:bg-zinc-700 disabled:opacity-30"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${meta.label} down`}
                        disabled={rank === s.preferredOrder.length - 1}
                        onClick={() => moveProvider(id, 1)}
                        className="rounded bg-zinc-200 px-1.5 text-[10px] leading-tight text-black hover:bg-zinc-700 disabled:opacity-30"
                      >
                        ▼
                      </button>
                    </span>
                  )}
                  <div>
                    <p className="text-sm font-medium text-black">
                      {enabled && <span className="mr-1.5 font-mono text-xs text-black">#{rank + 1}</span>}
                      {meta.label}
                      {meta.local && (
                        <span className="ml-1.5 rounded bg-emerald-600/25 px-1.5 py-0.5 text-[10px] font-semibold text-black">
                          local
                        </span>
                      )}
                    </p>
                    <p className="font-mono text-[11px] text-black">{providerHint(id)}</p>
                  </div>
                </div>
                {needsKey ? (
                  <span className="flex flex-col items-end gap-1">
                    <ApiKeyField
                      label={`${meta.label} API key`}
                      hasKey={keyState[id] ?? false}
                      saving={savingKey === id}
                      onSave={(key) => {
                        setSavingKey(id);
                        return setApiKey(id, key)
                          .then(() => refreshKey(id))
                          .finally(() => setSavingKey(null));
                      }}
                      onClear={() => {
                        setSavingKey(id);
                        return setApiKey(id, '')
                          .then(() => refreshKey(id))
                          .finally(() => setSavingKey(null));
                      }}
                    />
                    {meta.keyUrl && (
                      <a
                        href={meta.keyUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] text-black hover:text-black hover:underline"
                      >
                        Get a key
                      </a>
                    )}
                  </span>
                ) : (
                  <span className="text-xs text-black">Runs locally — no API key required.</span>
                )}
              </div>
              {showModelBox && (
                <div className="flex flex-wrap items-center gap-2 pl-1">
                  <span className="text-xs text-black">Model:</span>
                  <ModelSearchBox
                    id={`ai-model-${id}`}
                    label={`${meta.label} model`}
                    provider={id}
                    value={modelOverrides[id] ?? ''}
                    placeholder={meta.defaultModel}
                    dynamic={id === 'lmstudio' ? () => listLMStudioModels(s.lmStudioBaseUrl || undefined) : undefined}
                    onPick={(tag) => saveModelOverride(id, tag)}
                  />
                  {modelOverrides[id] && (
                    <button
                      type="button"
                      aria-label={`Reset ${meta.label} model to default`}
                      title="Reset to default model"
                      onClick={() => saveModelOverride(id, '')}
                      className="rounded bg-zinc-200 px-1.5 py-0.5 text-[11px] text-black hover:bg-zinc-700"
                    >
                      ✕ default
                    </button>
                  )}
                </div>
              )}
              </div>
                );
                })}
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAllProviders((v) => !v)}
                    className="w-full rounded-lg border border-zinc-400 bg-zinc-100 px-3 py-2 text-sm text-black"
                  >
                    {showAllProviders ? 'Show fewer providers' : `Show all providers (${hiddenCount} more)`}
                  </button>
                )}
              </>
            );
          })()}
        </div>
      </div>

      <div className="rounded-lg border border-zinc-300 bg-white p-3">
        <p className="text-sm font-medium text-black">Custom endpoints</p>
        <p className="mt-0.5 text-xs text-black">Base URLs used when the matching provider above is enabled.</p>
        <div className="mt-3 space-y-3">
          <SettingRow
            label="Custom OpenAI-compatible base URL"
            hint="Any OpenAI-style /chat/completions server."
            htmlFor="ai-custom-url"
            control={
              <TextField
                id="ai-custom-url"
                label="Custom OpenAI-compatible base URL"
                value={s.customBaseUrl}
                placeholder="https://my-proxy.example.com/v1"
                mono
                onChange={(v) => saveEndpoint('customBaseUrl', 'custom-openai', v)}
              />
            }
          />
          <SettingRow
            label="Azure OpenAI base URL"
            hint="Your Azure resource endpoint."
            htmlFor="ai-azure-url"
            control={
              <TextField
                id="ai-azure-url"
                label="Azure OpenAI base URL"
                value={s.azureBaseUrl}
                placeholder="https://my-resource.openai.azure.com"
                mono
                onChange={(v) => saveEndpoint('azureBaseUrl', 'azure-openai', v)}
              />
            }
          />
          <SettingRow
            label="Ollama base URL"
            hint="Local Ollama server."
            htmlFor="ai-ollama-url"
            control={
              <TextField
                id="ai-ollama-url"
                label="Ollama base URL"
                value={s.ollamaBaseUrl}
                placeholder="http://localhost:11434"
                mono
                onChange={(v) => saveEndpoint('ollamaBaseUrl', 'ollama', v)}
              />
            }
          />
          <SettingRow
            label="Ollama model"
            hint={`Tag must be pulled first: ollama pull ${s.ollamaModel || 'llama3.1'}. Type to search tiers, your pulled tags, or any custom tag. Fully offline after the pull.`}
            htmlFor="ai-ollama-model"
            control={
              <ModelSearchBox
                id="ai-ollama-model"
                label="Ollama model"
                provider="ollama"
                value={s.ollamaModel}
                placeholder="llama3.1 — or type any pulled tag"
                dynamic={() => listOllamaModels(s.ollamaBaseUrl || undefined)}
                onPick={(tag) => saveOllamaModel(tag)}
              />
            }
          />
          {ollamaTier && (
            <p className="text-xs text-black">
              {ollamaTier.note}. Pull size {ollamaTier.pullSize}.
            </p>
          )}
          {ollamaRamWarn && ollamaTier && (
            <p className="text-xs font-medium text-black">
              This device reports {deviceGB} GB of RAM, below the ~{ollamaTier.minRamGB} GB {ollamaTier.id}{' '}
              needs — pick a smaller tag or expect failures.
            </p>
          )}
          <SettingRow
            label="LM Studio base URL"
            hint="Local LM Studio OpenAI-compatible server."
            htmlFor="ai-lmstudio-url"
            control={
              <TextField
                id="ai-lmstudio-url"
                label="LM Studio base URL"
                value={s.lmStudioBaseUrl}
                placeholder="http://localhost:1234/v1"
                mono
                onChange={(v) => saveEndpoint('lmStudioBaseUrl', 'lmstudio', v)}
              />
            }
          />
        </div>
      </div>

      <div className="rounded-lg border border-zinc-300 bg-white p-3">
        <p className="text-sm font-medium text-black">My endpoints (as many as you want)</p>
        <p className="mt-0.5 text-xs text-black">
          Add any number of OpenAI-compatible servers — each with its own URL, key, and model.
          Toggle them into the priority order above like any provider.
        </p>
        <div className="mt-3 space-y-3">
          {(s.customEndpoints ?? []).map((e) => {
            const ref = `custom:${e.id}`;
            const enabled = s.preferredOrder.includes(ref);
            const rank = s.preferredOrder.indexOf(ref);
            return (
              <div key={e.id} className="flex flex-col gap-1.5 rounded-lg border border-zinc-300 p-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Toggle label={`Enable ${e.label}`} checked={enabled} onChange={(on) => toggleProvider(ref, on)} />
                    {enabled && (
                      <span className="flex flex-col gap-0.5">
                        <button
                          type="button"
                          aria-label={`Move ${e.label} up`}
                          disabled={rank === 0}
                          onClick={() => moveProvider(ref, -1)}
                          className="rounded bg-zinc-200 px-1.5 text-[10px] leading-tight text-black hover:bg-zinc-700 disabled:opacity-30"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${e.label} down`}
                          disabled={rank === s.preferredOrder.length - 1}
                          onClick={() => moveProvider(ref, 1)}
                          className="rounded bg-zinc-200 px-1.5 text-[10px] leading-tight text-black hover:bg-zinc-700 disabled:opacity-30"
                        >
                          ▼
                        </button>
                      </span>
                    )}
                    <div>
                      <p className="text-sm font-medium text-black">
                        {enabled && <span className="mr-1.5 font-mono text-xs text-black">#{rank + 1}</span>}
                        {e.label}
                      </p>
                      <p className="font-mono text-[11px] text-black">{e.baseUrl}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete endpoint ${e.label}`}
                    onClick={() => {
                      if (window.confirm(`Delete endpoint "${e.label}"?`)) deleteCustomEndpoint(e.id);
                    }}
                    className="rounded bg-zinc-200 px-2 py-1 text-xs font-semibold text-black hover:bg-zinc-700"
                  >
                    Delete
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <TextField
                    id={`ai-ep-label-${e.id}`}
                    label="Endpoint name"
                    value={e.label}
                    maxLength={60}
                    onChange={(v) => saveCustomEndpoints((s.customEndpoints ?? []).map((x) => (x.id === e.id ? { ...x, label: v } : x)))}
                  />
                  <TextField
                    id={`ai-ep-url-${e.id}`}
                    label="Endpoint base URL"
                    value={e.baseUrl}
                    placeholder="https://my-proxy.example.com/v1"
                    mono
                    onChange={(v) => saveCustomEndpoints((s.customEndpoints ?? []).map((x) => (x.id === e.id ? { ...x, baseUrl: v } : x)))}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-black">Model:</span>
                  <ModelSearchBox
                    id={`ai-ep-model-${e.id}`}
                    label={`${e.label} model`}
                    provider="custom-openai"
                    value={e.model}
                    placeholder="default"
                    onPick={(tag) => saveCustomEndpoints((s.customEndpoints ?? []).map((x) => (x.id === e.id ? { ...x, model: tag } : x)))}
                  />
                  <ApiKeyField
                    label={`${e.label} API key`}
                    hasKey={customKeys[e.id] ?? false}
                    saving={savingKey === `custom:${e.id}`}
                    onSave={(key) => {
                      setSavingKey(`custom:${e.id}`);
                      return setCustomEndpointKey(e.id, key)
                        .then(() => refreshCustomKey(e.id))
                        .finally(() => setSavingKey(null));
                    }}
                    onClear={() => {
                      setSavingKey(`custom:${e.id}`);
                      return setCustomEndpointKey(e.id, '')
                        .then(() => refreshCustomKey(e.id))
                        .finally(() => setSavingKey(null));
                    }}
                  />
                </div>
              </div>
            );
          })}
          <div className="flex flex-wrap items-end gap-2 rounded-lg border border-dashed border-zinc-400 p-2">
            <TextField
              id="ai-ep-new-label"
              label="New endpoint name"
              value={newLabel}
              maxLength={60}
              placeholder="My proxy"
              onChange={setNewLabel}
            />
            <TextField
              id="ai-ep-new-url"
              label="New endpoint base URL"
              value={newUrl}
              placeholder="https://my-proxy.example.com/v1"
              mono
              onChange={setNewUrl}
            />
            <button
              type="button"
              disabled={!newUrlValid}
              title={newUrl.trim() && !newUrlValid ? 'Enter an http(s) URL' : 'Add this endpoint'}
              onClick={addCustomEndpoint}
              className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500"
            >
              + Add endpoint
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-zinc-300 bg-white p-3">
        <p className="text-sm font-medium text-black">Local model</p>
        <p className="mt-0.5 text-xs text-black">
          Detected RAM tier: <span className="font-semibold text-black">{RAM_TIER_LABELS[tier]}</span>
          {deviceGB !== null ? ` (device reports ${deviceGB} GB)` : ' (device memory unknown)'}. Larger models need
          more RAM but restyle better.
        </p>
        <div className="mt-2">
          <Select
            label="Local model"
            value={s.localModelId}
            options={MODEL_CATALOG.map((m) => ({
              value: m.id,
              label: `${m.label} — ${formatSizeMB(m.sizeMB)} · needs ${RAM_TIER_LABELS[m.minTier]} · quality ${m.quality}/5`,
            }))}
            onChange={(v) => save({ localModelId: v })}
          />
        </div>
        {localInfo && (
          <LocalModelDownload
            modelId={s.localModelId}
            backend={localInfo.backend}
            sizeMB={localInfo.sizeMB}
            nanoStatus={nanoStatus}
            onUseDownloadable={() => save({ localModelId: 'Xenova/Llama-3.2-1B-Instruct', mode: 'local' })}
          />
        )}
        {localInfo?.note && <p className="mt-1.5 text-xs text-black">{localInfo.note}</p>}
        {tierWarn && localInfo && (
          <p className="mt-1.5 text-xs font-medium text-black">
            Needs {RAM_TIER_LABELS[localInfo.minTier]} but this device is tier {RAM_TIER_LABELS[tier]} — expect failures
            or very slow loads.
          </p>
        )}
        {deviceWarn && (
          <p className="mt-1.5 text-xs font-medium text-black">
            This device reports {deviceGB} GB of RAM, below the ~{requiredGB} GB this model needs.
          </p>
        )}
      </div>

      <SettingRow
        label="Built-in Chrome AI"
        hint={nanoStatus}
        htmlFor="ai-builtin"
        control={
          <span className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${nanoAvailable ? 'bg-emerald-400' : 'bg-zinc-600'}`}
              title={nanoAvailable ? 'Built-in AI available' : 'Built-in AI unavailable'}
            />
            <Select
              id="ai-builtin"
              label="Built-in Chrome AI"
              value={s.builtinAI}
              options={BUILTIN_OPTIONS}
              onChange={(v) => save({ builtinAI: v as BuiltinAIMode })}
            />
          </span>
        }
      />
      <SettingRow
        label="Cloud fallback"
        hint="If the local model produces weak output, retry with a cloud provider."
        htmlFor="ai-fallback"
        control={
          <Toggle
            id="ai-fallback"
            label="Cloud fallback"
            checked={s.cloudFallback}
            onChange={(v) => save({ cloudFallback: v })}
          />
        }
      />
      <SettingRow
        label="Temperature"
        hint="Higher values make restyles more creative but less predictable."
        htmlFor="ai-temp"
        control={
          <Slider
            id="ai-temp"
            value={s.temperature}
            min={0}
            max={1}
            step={0.05}
            onChange={(v) => save({ temperature: v })}
            format={(v) => v.toFixed(2)}
          />
        }
      />
      <SettingRow
        label="Max tokens"
        hint="Upper bound on generated CSS length."
        htmlFor="ai-tokens"
        control={
          <Slider
            id="ai-tokens"
            value={s.maxTokens}
            min={256}
            max={16000}
            step={256}
            onChange={(v) => save({ maxTokens: v })}
            format={(v) => String(v)}
          />
        }
      />
      <StoreStatusLine status={status} />
    </Section>
  );
}
