import { useEffect, useState } from 'react';
import type { AiMode, AiModelSettings, BuiltinAIMode } from '../../shared/settings';
import { useV1Section } from '../../shared/useSettings';
import { Section, SettingRow } from '../components/Section';
import { ApiKeyField, Select, Slider, StoreStatusLine, TextField, Toggle } from '../components/controls';
import { OLLAMA_MODEL_TIERS, PROVIDER_IDS, PROVIDER_META, getApiKey, setApiKey, setOllamaModel, setProviderBaseUrl } from '../../ai/providers';
import type { ProviderId } from '../../ai/providers';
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
  const [ollamaCustomMode, setOllamaCustomMode] = useState(false);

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
    return () => {
      cancelled = true;
    };
  }, []);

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
  const ollamaInCatalog = ollamaTier !== undefined;
  const ollamaShowCustom = ollamaCustomMode || !ollamaInCatalog;
  const ollamaRamWarn =
    deviceGB !== null && ollamaTier !== undefined && deviceGB < ollamaTier.minRamGB;

  const saveOllamaModel = (tag: string) => {
    save({ ollamaModel: tag });
    void setOllamaModel(tag).catch(() => undefined);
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

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">Cloud providers (bring your own key)</p>
        <p className="mt-0.5 text-xs text-zinc-500">
          Toggle providers on or off and set their priority with ▲▼. Keys are stored only in this browser.
        </p>
        <div className="mt-3 space-y-3">
          {PROVIDER_IDS.map((id) => {
            const meta = PROVIDER_META[id];
            const enabled = s.preferredOrder.includes(id);
            const rank = s.preferredOrder.indexOf(id);
            const needsKey = providerNeedsKeyField(id);
            return (
              <div key={id} className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Toggle label={`Enable ${meta.label}`} checked={enabled} onChange={(on) => toggleProvider(id, on)} />
                  {enabled && (
                    <span className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        aria-label={`Move ${meta.label} up`}
                        disabled={rank === 0}
                        onClick={() => moveProvider(id, -1)}
                        className="rounded bg-zinc-800 px-1.5 text-[10px] leading-tight text-zinc-300 hover:bg-zinc-700 disabled:opacity-30"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${meta.label} down`}
                        disabled={rank === s.preferredOrder.length - 1}
                        onClick={() => moveProvider(id, 1)}
                        className="rounded bg-zinc-800 px-1.5 text-[10px] leading-tight text-zinc-300 hover:bg-zinc-700 disabled:opacity-30"
                      >
                        ▼
                      </button>
                    </span>
                  )}
                  <div>
                    <p className="text-sm font-medium text-zinc-200">
                      {enabled && <span className="mr-1.5 font-mono text-xs text-zinc-500">#{rank + 1}</span>}
                      {meta.label}
                      {meta.local && (
                        <span className="ml-1.5 rounded bg-emerald-600/25 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          local
                        </span>
                      )}
                    </p>
                    <p className="font-mono text-[11px] text-zinc-500">{providerHint(id)}</p>
                  </div>
                </div>
                {needsKey ? (
                  <ApiKeyField
                    label={`${meta.label} API key`}
                    hasKey={keyState[id] ?? false}
                    saving={savingKey === id}
                    onSave={(key) => {
                      setSavingKey(id);
                      void setApiKey(id, key)
                        .then(() => refreshKey(id))
                        .finally(() => setSavingKey(null));
                    }}
                    onClear={() => {
                      setSavingKey(id);
                      void setApiKey(id, '')
                        .then(() => refreshKey(id))
                        .finally(() => setSavingKey(null));
                    }}
                  />
                ) : (
                  <span className="text-xs text-zinc-500">Runs locally — no API key required.</span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">Custom endpoints</p>
        <p className="mt-0.5 text-xs text-zinc-500">Base URLs used when the matching provider above is enabled.</p>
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
            hint={`Tag must be pulled first: ollama pull ${s.ollamaModel || 'llama3.1'}. Smaller tags fit small machines; larger tags restyle better. Fully offline after the pull.`}
            htmlFor="ai-ollama-model"
            control={
              <span className="flex flex-col gap-1.5">
                <Select
                  id="ai-ollama-model"
                  label="Ollama model"
                  value={ollamaShowCustom ? '__custom' : s.ollamaModel}
                  options={[
                    ...OLLAMA_MODEL_TIERS.map((t) => ({
                      value: t.id,
                      label: `${t.id} — ${t.pullSize} · needs ${t.minRamGB}+ GB RAM · quality ${t.quality}/5`,
                    })),
                    { value: '__custom', label: 'Custom tag…' },
                  ]}
                  onChange={(v) => {
                    if (v === '__custom') {
                      setOllamaCustomMode(true);
                    } else {
                      setOllamaCustomMode(false);
                      saveOllamaModel(v);
                    }
                  }}
                />
                {ollamaShowCustom && (
                  <TextField
                    id="ai-ollama-model-custom"
                    label="Custom Ollama model tag"
                    value={s.ollamaModel}
                    placeholder="llama3.1"
                    mono
                    onChange={(v) => saveOllamaModel(v)}
                  />
                )}
              </span>
            }
          />
          {ollamaTier && (
            <p className="text-xs text-zinc-500">
              {ollamaTier.note}. Pull size {ollamaTier.pullSize}.
            </p>
          )}
          {ollamaRamWarn && ollamaTier && (
            <p className="text-xs font-medium text-amber-300">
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

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">Local model</p>
        <p className="mt-0.5 text-xs text-zinc-500">
          Detected RAM tier: <span className="font-semibold text-zinc-300">{RAM_TIER_LABELS[tier]}</span>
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
        {localInfo?.note && <p className="mt-1.5 text-xs text-zinc-500">{localInfo.note}</p>}
        {tierWarn && localInfo && (
          <p className="mt-1.5 text-xs font-medium text-amber-300">
            Needs {RAM_TIER_LABELS[localInfo.minTier]} but this device is tier {RAM_TIER_LABELS[tier]} — expect failures
            or very slow loads.
          </p>
        )}
        {deviceWarn && (
          <p className="mt-1.5 text-xs font-medium text-amber-300">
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
