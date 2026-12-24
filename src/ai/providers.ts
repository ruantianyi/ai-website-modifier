/**
 * AI Website Modifier — universal BYOK provider layer.
 *
 * One interface over 16 cloud + local providers: OpenAI-chat-compatible
 * APIs (OpenAI, Mistral, Groq, Together, OpenRouter, DeepSeek, xAI,
 * Fireworks, Perplexity, LM Studio, Custom) plus Anthropic, Gemini,
 * Cohere, Azure OpenAI, and Ollama.
 *
 * Keys are user-supplied (Bring Your Own Key) and read from
 * `chrome.storage.local` (`restyle_key_<provider>`). All calls use plain
 * `fetch` so this works in MV3 service workers, content scripts, and pages.
 *
 * No dependency on @types/chrome: storage access goes through a minimal
 * structural interface resolved off `globalThis`.
 */

export type ProviderId =
  | 'openai' | 'anthropic' | 'gemini' | 'mistral'
  | 'groq' | 'together' | 'openrouter' | 'deepseek'
  | 'xai' | 'cohere' | 'fireworks' | 'perplexity'
  | 'azure-openai' | 'ollama' | 'lmstudio' | 'custom-openai';

/** Any built-in provider id, or a user-defined `custom:<endpointId>` reference. */
export type ProviderRef = ProviderId | `custom:${string}`;

/**
 * User-defined OpenAI-compatible endpoint. The API key (optional, per
 * endpoint) is stored separately under `restyle_custom_key_<id>` — never
 * inside this record and never in synced settings.
 */
export interface CustomEndpoint {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  /** Plain-text content. */
  content: string;
  /** Optional screenshots / reference images as data URLs. */
  images?: string[];
}

export interface GenerateOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** AbortSignal for cancellation / timeouts. */
  signal?: AbortSignal;
  /** When provided, responses stream and each token is pushed here. */
  onToken?: (token: string) => void;
  /** Override the provider base URL / endpoint for this call only. */
  baseUrl?: string;
}

export interface GenerateResult {
  text: string;
  provider: ProviderId;
  model: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export class ProviderError extends Error {
  readonly provider: ProviderId | 'none';
  readonly status?: number;
  readonly retryable: boolean;
  constructor(
    message: string,
    provider: ProviderId | 'none' = 'none',
    status?: number,
    retryable = false,
  ) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = status;
    this.retryable = retryable;
  }
}

export interface ProviderMeta {
  label: string;
  needsKey: boolean;
  keyUrl?: string;
  defaultBaseUrl: string;
  protocol: 'openai-chat' | 'anthropic' | 'gemini' | 'ollama' | 'cohere';
  defaultModel: string;
  local?: boolean;
}

export const PROVIDER_META: Record<ProviderId, ProviderMeta> = {
  openai: { label: 'OpenAI', needsKey: true, keyUrl: 'https://platform.openai.com/api-keys', defaultBaseUrl: 'https://api.openai.com/v1', protocol: 'openai-chat', defaultModel: 'gpt-4o-mini' },
  anthropic: { label: 'Anthropic', needsKey: true, keyUrl: 'https://console.anthropic.com/', defaultBaseUrl: 'https://api.anthropic.com', protocol: 'anthropic', defaultModel: 'claude-3-5-haiku-latest' },
  gemini: { label: 'Google Gemini', needsKey: true, keyUrl: 'https://aistudio.google.com/app/apikey', defaultBaseUrl: 'https://generativelanguage.googleapis.com', protocol: 'gemini', defaultModel: 'gemini-2.0-flash' },
  mistral: { label: 'Mistral', needsKey: true, keyUrl: 'https://console.mistral.ai/api-keys', defaultBaseUrl: 'https://api.mistral.ai/v1', protocol: 'openai-chat', defaultModel: 'mistral-small-latest' },
  groq: { label: 'Groq', needsKey: true, keyUrl: 'https://console.groq.com/keys', defaultBaseUrl: 'https://api.groq.com/openai/v1', protocol: 'openai-chat', defaultModel: 'llama-3.3-70b-versatile' },
  together: { label: 'Together AI', needsKey: true, keyUrl: 'https://api.together.xyz/settings/api-keys', defaultBaseUrl: 'https://api.together.xyz/v1', protocol: 'openai-chat', defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  openrouter: { label: 'OpenRouter', needsKey: true, keyUrl: 'https://openrouter.ai/keys', defaultBaseUrl: 'https://openrouter.ai/api/v1', protocol: 'openai-chat', defaultModel: 'openai/gpt-4o-mini' },
  deepseek: { label: 'DeepSeek', needsKey: true, keyUrl: 'https://platform.deepseek.com/api_keys', defaultBaseUrl: 'https://api.deepseek.com/v1', protocol: 'openai-chat', defaultModel: 'deepseek-chat' },
  xai: { label: 'xAI', needsKey: true, keyUrl: 'https://console.x.ai/', defaultBaseUrl: 'https://api.x.ai/v1', protocol: 'openai-chat', defaultModel: 'grok-3-mini' },
  cohere: { label: 'Cohere', needsKey: true, keyUrl: 'https://dashboard.cohere.com/api-keys', defaultBaseUrl: 'https://api.cohere.ai', protocol: 'cohere', defaultModel: 'command-r-plus' },
  fireworks: { label: 'Fireworks AI', needsKey: true, keyUrl: 'https://fireworks.ai/api-keys', defaultBaseUrl: 'https://api.fireworks.ai/inference/v1', protocol: 'openai-chat', defaultModel: 'accounts/fireworks/models/llama-v3p3-70b-instruct' },
  perplexity: { label: 'Perplexity', needsKey: true, keyUrl: 'https://www.perplexity.ai/settings/api', defaultBaseUrl: 'https://api.perplexity.ai', protocol: 'openai-chat', defaultModel: 'sonar' },
  'azure-openai': { label: 'Azure OpenAI', needsKey: true, keyUrl: 'https://portal.azure.com/', defaultBaseUrl: '', protocol: 'openai-chat', defaultModel: 'gpt-4o-mini' },
  ollama: { label: 'Ollama', needsKey: false, defaultBaseUrl: 'http://localhost:11434', protocol: 'ollama', defaultModel: 'llama3.1', local: true },
  lmstudio: { label: 'LM Studio', needsKey: false, defaultBaseUrl: 'http://localhost:1234', protocol: 'openai-chat', defaultModel: 'local-model', local: true },
  'custom-openai': { label: 'Custom OpenAI', needsKey: false, defaultBaseUrl: '', protocol: 'openai-chat', defaultModel: 'default' },
};

/** Default preference order: cloud providers first, local last. */
export const PROVIDER_IDS: ProviderId[] = [
  'openai', 'anthropic', 'gemini', 'mistral', 'groq', 'together',
  'openrouter', 'deepseek', 'xai', 'cohere', 'fireworks', 'perplexity',
  'azure-openai', 'ollama', 'lmstudio', 'custom-openai',
];

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  mistral: 'Mistral',
  groq: 'Groq',
  together: 'Together AI',
  openrouter: 'OpenRouter',
  deepseek: 'DeepSeek',
  xai: 'xAI',
  cohere: 'Cohere',
  fireworks: 'Fireworks AI',
  perplexity: 'Perplexity',
  'azure-openai': 'Azure OpenAI',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  'custom-openai': 'Custom OpenAI',
};

export const DEFAULT_MODELS: Record<ProviderId, string> = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  gemini: 'gemini-2.0-flash',
  mistral: 'mistral-small-latest',
  groq: 'llama-3.3-70b-versatile',
  together: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
  openrouter: 'openai/gpt-4o-mini',
  deepseek: 'deepseek-chat',
  xai: 'grok-3-mini',
  cohere: 'command-r-plus',
  fireworks: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
  perplexity: 'sonar',
  'azure-openai': 'gpt-4o-mini',
  ollama: 'llama3.1',
  lmstudio: 'local-model',
  'custom-openai': 'default',
};

/** Full key names inside chrome.storage.local. */
export const storageKeyFor = (p: ProviderId): string => `restyle_key_${p}`;

/** Storage keys for user-supplied endpoints (chrome.storage.local + fallbacks). */
export const CUSTOM_BASE_URL_KEY = 'restyle_custom_baseurl';
export const AZURE_BASE_URL_KEY = 'restyle_azure_baseurl';
export const OLLAMA_BASE_URL_KEY = 'restyle_ollama_baseurl';
export const LMSTUDIO_BASE_URL_KEY = 'restyle_lmstudio_baseurl';
/** Storage key for the user-picked Ollama model tag (default: DEFAULT_MODELS.ollama). */
export const OLLAMA_MODEL_KEY = 'restyle_ollama_model';
/** Storage key for the user-defined custom endpoint array (JSON). */
export const CUSTOM_ENDPOINTS_KEY = 'restyle_custom_endpoints';
/** Full key names for per-endpoint API keys inside chrome.storage.local. */
export const customEndpointKeyFor = (id: string): string => `restyle_custom_key_${id}`;
/** Full key name for a per-provider model override inside chrome.storage.local. */
export const modelOverrideKeyFor = (provider: string): string => `restyle_model_${provider}`;

/**
 * Curated Ollama tags by RAM tier (matches the in-extension RAM guidance:
 * 2-4 GB tiny, 4-8 GB small, 8-16 GB medium/large, 16 GB+ best quality).
 * Sizes are the default-quant `ollama pull` downloads, approximate.
 */
export interface OllamaModelTier {
  id: string;
  pullSize: string;
  minRamGB: number;
  quality: 1 | 2 | 3 | 4 | 5;
  note: string;
}

export const OLLAMA_MODEL_TIERS: OllamaModelTier[] = [
  { id: 'qwen2.5:0.5b', pullSize: '~400 MB', minRamGB: 2, quality: 1, note: 'tiny — simple color / hide / font fixes only' },
  { id: 'qwen2.5:1.5b', pullSize: '~1 GB', minRamGB: 4, quality: 2, note: 'small — most simple prompts' },
  { id: 'llama3.2:1b', pullSize: '~1.3 GB', minRamGB: 4, quality: 2, note: 'small — most simple prompts' },
  { id: 'qwen2.5:3b', pullSize: '~1.9 GB', minRamGB: 8, quality: 3, note: 'medium — most prompts' },
  { id: 'llama3.2:3b', pullSize: '~2 GB', minRamGB: 8, quality: 3, note: 'medium — most prompts' },
  { id: 'llama3.1', pullSize: '~4.7 GB', minRamGB: 8, quality: 4, note: 'large 8B — complex layout changes (default)' },
  { id: 'qwen2.5:7b', pullSize: '~4.7 GB', minRamGB: 16, quality: 5, note: 'best local quality' },
  { id: 'qwen2.5:14b', pullSize: '~9 GB', minRamGB: 32, quality: 5, note: 'xl 14B — workstation class, needs 32 GB RAM' },
];

/* ------------------------------------------------------------------ */
/* Storage (chrome.storage.local with safe fallbacks)                   */
/* ------------------------------------------------------------------ */

interface ChromeStorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function chromeLocalArea(): ChromeStorageArea | undefined {
  const g = globalThis as unknown as {
    browser?: { storage?: { local?: ChromeStorageArea } };
    chrome?: { storage?: { local?: ChromeStorageArea } };
  };
  // browser.* first (Firefox native promises), chrome.* fallback.
  return g.browser?.storage?.local ?? g.chrome?.storage?.local;
}

/** In-memory fallback for tests / non-extension pages. */
const memoryKeys = new Map<string, string>();
const memoryStrings = new Map<string, string>();

function localStorageGet(key: string): string | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function localStorageSet(key: string, value: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable (private mode, SW scope) — ignore */
  }
}

async function getStoredString(key: string): Promise<string> {
  const area = chromeLocalArea();
  if (area) {
    const out = await area.get(key);
    const v = out[key];
    return typeof v === 'string' ? v.trim() : '';
  }
  return (memoryStrings.get(key) ?? localStorageGet(key) ?? '').trim();
}

async function setStoredString(key: string, value: string): Promise<void> {
  const v = value.trim();
  const area = chromeLocalArea();
  if (area) {
    if (!v) await area.remove(key);
    else await area.set({ [key]: v });
    return;
  }
  if (!v) {
    memoryStrings.delete(key);
    localStorageSet(key, null);
  } else {
    memoryStrings.set(key, v);
    localStorageSet(key, v);
  }
}

export async function getApiKey(provider: ProviderId): Promise<string | undefined> {
  const area = chromeLocalArea();
  if (area) {
    const out = await area.get(storageKeyFor(provider));
    const v = out[storageKeyFor(provider)];
    if (typeof v === 'string' && v.trim()) return v.trim();
    return undefined;
  }
  return memoryKeys.get(provider) ?? localStorageGet(storageKeyFor(provider));
}

export async function setApiKey(provider: ProviderId, key: string): Promise<void> {
  const value = key.trim();
  const area = chromeLocalArea();
  if (area) {
    if (!value) await area.remove(storageKeyFor(provider));
    else await area.set({ [storageKeyFor(provider)]: value });
    return;
  }
  if (!value) {
    memoryKeys.delete(provider);
    localStorageSet(storageKeyFor(provider), null);
  } else {
    memoryKeys.set(provider, value);
    localStorageSet(storageKeyFor(provider), value);
  }
}

export async function hasApiKey(provider: ProviderId): Promise<boolean> {
  return (await getApiKey(provider)) !== undefined;
}

/** Stored endpoint for custom/azure/ollama/lmstudio, else the provider default. */
export async function getProviderBaseUrl(provider: ProviderId): Promise<string> {
  if (provider === 'custom-openai') return getStoredString(CUSTOM_BASE_URL_KEY);
  if (provider === 'azure-openai') return getStoredString(AZURE_BASE_URL_KEY);
  if (provider === 'ollama') {
    return (await getStoredString(OLLAMA_BASE_URL_KEY)) || PROVIDER_META.ollama.defaultBaseUrl;
  }
  if (provider === 'lmstudio') {
    return (await getStoredString(LMSTUDIO_BASE_URL_KEY)) || PROVIDER_META.lmstudio.defaultBaseUrl;
  }
  return PROVIDER_META[provider].defaultBaseUrl;
}

/** Effective Ollama model tag: explicit call override wins, then the stored pick, then default. */
export async function getOllamaModel(): Promise<string> {
  return (await getStoredString(OLLAMA_MODEL_KEY)) || DEFAULT_MODELS.ollama;
}

export async function setOllamaModel(model: string): Promise<void> {
  await setStoredString(OLLAMA_MODEL_KEY, model);
}

export async function setProviderBaseUrl(
  provider: 'custom-openai' | 'azure-openai' | 'ollama' | 'lmstudio',
  url: string,
): Promise<void> {
  const key =
    provider === 'azure-openai'
      ? AZURE_BASE_URL_KEY
      : provider === 'ollama'
        ? OLLAMA_BASE_URL_KEY
        : provider === 'lmstudio'
          ? LMSTUDIO_BASE_URL_KEY
          : CUSTOM_BASE_URL_KEY;
  await setStoredString(key, url);
}

function normalizeCustomEndpoint(e: unknown): CustomEndpoint | undefined {
  if (!e || typeof e !== 'object') return undefined;
  const rec = e as Record<string, unknown>;
  if (typeof rec.id !== 'string' || !rec.id.trim()) return undefined;
  if (typeof rec.baseUrl !== 'string') return undefined;
  return {
    id: rec.id.trim(),
    label: typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : rec.id.trim(),
    baseUrl: rec.baseUrl.trim(),
    model: typeof rec.model === 'string' ? rec.model.trim() : '',
  };
}

/** User-defined endpoints (JSON array under CUSTOM_ENDPOINTS_KEY). Never throws. */
export async function getCustomEndpoints(): Promise<CustomEndpoint[]> {
  const raw = await getStoredString(CUSTOM_ENDPOINTS_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: CustomEndpoint[] = [];
    for (const e of parsed) {
      const norm = normalizeCustomEndpoint(e);
      if (norm) out.push(norm);
    }
    return out;
  } catch {
    return [];
  }
}

export async function setCustomEndpoints(endpoints: CustomEndpoint[]): Promise<void> {
  const clean: CustomEndpoint[] = [];
  for (const e of endpoints ?? []) {
    const norm = normalizeCustomEndpoint(e);
    if (norm) clean.push(norm);
  }
  await setStoredString(CUSTOM_ENDPOINTS_KEY, JSON.stringify(clean));
}

/** Optional per-endpoint API key (undefined when unset). Mirrors getApiKey. */
export async function getCustomEndpointKey(id: string): Promise<string | undefined> {
  const v = await getStoredString(customEndpointKeyFor(id));
  return v || undefined;
}

export async function setCustomEndpointKey(id: string, key: string): Promise<void> {
  await setStoredString(customEndpointKeyFor(id), key);
}

/** Per-provider model override (undefined when unset). Empty string clears it. */
export async function getProviderModelOverride(provider: string): Promise<string | undefined> {
  const v = await getStoredString(modelOverrideKeyFor(provider));
  return v || undefined;
}

export async function setProviderModelOverride(provider: string, model: string): Promise<void> {
  await setStoredString(modelOverrideKeyFor(provider), model);
}

/** Providers usable right now: keyed cloud, stored custom endpoint, keyless local. */
export async function listConfiguredProviders(): Promise<ProviderId[]> {
  const out: ProviderRef[] = [];
  for (const p of PROVIDER_IDS) {
    if (p === 'custom-openai') {
      if (await getStoredString(CUSTOM_BASE_URL_KEY)) out.push(p);
    } else if (!PROVIDER_META[p].needsKey) {
      out.push(p);
    } else if (await hasApiKey(p)) {
      out.push(p);
    }
  }
  for (const e of await getCustomEndpoints()) {
    if (e.baseUrl) out.push(`custom:${e.id}`);
  }
  // Declared as ProviderId[] so existing consumers keep compiling; any
  // `custom:<id>` entries are honored at runtime by generateWithProvider.
  return out as ProviderId[];
}

/* ------------------------------------------------------------------ */
/* Generation                                                           */
/* ------------------------------------------------------------------ */

export async function generateWithProvider(
  provider: ProviderRef,
  messages: ChatMessage[],
  options: GenerateOptions = {},
): Promise<GenerateResult> {
  if (provider.startsWith('custom:')) {
    return generateCustomEndpoint(provider as `custom:${string}`, messages, options);
  }
  const pid = provider as ProviderId;
  const meta = PROVIDER_META[pid];
  const key = (await getApiKey(pid)) ?? '';
  if (meta.needsKey && !key) {
    throw new ProviderError(
      `No API key for ${meta.label}. Add one in AI Website Modifier settings.`,
      pid,
      401,
      false,
    );
  }
  switch (meta.protocol) {
    case 'anthropic':
      return generateAnthropic(key, messages, options);
    case 'gemini':
      return generateGemini(key, messages, options);
    case 'ollama':
      return generateOllama(messages, options);
    case 'cohere':
      return generateCohere(key, messages, options);
    case 'openai-chat':
      if (pid === 'azure-openai') return generateAzure(key, messages, options);
      return generateOpenAIChat(pid, key, messages, options);
  }
}

/**
 * User-defined endpoint (`custom:<id>`) over the OpenAI-chat protocol with
 * that entry's baseUrl, stored key (optional), and model. Precedence:
 * explicit options.model wins, then the per-provider override, then the
 * entry model, then 'default'.
 */
async function generateCustomEndpoint(
  provider: `custom:${string}`,
  messages: ChatMessage[],
  options: GenerateOptions,
): Promise<GenerateResult> {
  const id = provider.slice('custom:'.length);
  const entry = (await getCustomEndpoints()).find((e) => e.id === id);
  const base = options.baseUrl?.trim() || entry?.baseUrl || '';
  if (!entry || !base) {
    throw new ProviderError(
      `No endpoint for custom provider "${id}". Add one in AI Website Modifier settings.`,
      'custom-openai',
      400,
      false,
    );
  }
  const key = (await getCustomEndpointKey(id)) ?? '';
  const override = await getProviderModelOverride(provider);
  const model = options.model ?? (override || entry.model || 'default');
  const res = await generateOpenAIChat('custom-openai', key, messages, {
    ...options,
    baseUrl: base,
    model,
  });
  return { ...res, provider: provider as ProviderId };
}

/**
 * Try each configured provider in `preferredOrder` until one succeeds.
 * Throws the last ProviderError when every provider fails.
 */
export async function generateAuto(
  messages: ChatMessage[],
  options: GenerateOptions & { preferredOrder?: ProviderId[] } = {},
): Promise<GenerateResult> {
  const { preferredOrder, ...rest } = options;
  const configured = await listConfiguredProviders();
  if (configured.length === 0) {
    throw new ProviderError(
      'No AI providers configured. Add a key in settings or run Ollama / LM Studio locally.',
      'none',
      401,
      false,
    );
  }
  const order = (preferredOrder ?? []).filter((p) => configured.includes(p));
  for (const p of configured) if (!order.includes(p)) order.push(p);

  let lastError: ProviderError | undefined;
  for (const p of order) {
    try {
      return await generateWithProvider(p, messages, rest);
    } catch (err) {
      lastError = err instanceof ProviderError ? err : new ProviderError(String(err), p);
      // A different provider has a different key/endpoint, so keep trying.
    }
  }
  throw lastError as ProviderError;
}

/* --------------------- Generic OpenAI-chat-compatible ------------- */

type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

function toOpenAIMessages(messages: ChatMessage[]): Array<{
  role: string;
  content: string | OpenAIContentPart[];
}> {
  return messages.map((m) => {
    if (!m.images || m.images.length === 0) return { role: m.role, content: m.content };
    const parts: OpenAIContentPart[] = [{ type: 'text', text: m.content }];
    for (const url of m.images) parts.push({ type: 'image_url', image_url: { url } });
    return { role: m.role, content: parts };
  });
}

function chatCompletionsUrl(provider: ProviderId, base: string): string {
  const root = base.replace(/\/+$/, '');
  // LM Studio serves the OpenAI API under /v1.
  if (provider === 'lmstudio' && !root.endsWith('/v1')) return `${root}/v1/chat/completions`;
  return `${root}/chat/completions`;
}

async function resolveChatBase(provider: ProviderId, options: GenerateOptions): Promise<string> {
  const override = options.baseUrl?.trim();
  if (override) return override;
  if (provider === 'custom-openai') {
    const custom = await getStoredString(CUSTOM_BASE_URL_KEY);
    if (!custom) {
      throw new ProviderError(
        'No base URL for Custom OpenAI. Set one in AI Website Modifier settings.',
        provider,
        400,
        false,
      );
    }
    return custom;
  }
  if (provider === 'lmstudio' || provider === 'ollama') {
    return getProviderBaseUrl(provider);
  }
  return PROVIDER_META[provider].defaultBaseUrl;
}

/** Shared POST + SSE/streaming + parse for every chat/completions endpoint. */
async function postChatCompletions(
  provider: ProviderId,
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  model: string,
  options: GenerateOptions,
): Promise<GenerateResult> {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: options.signal,
  });
  if (!res.ok) throw await chatApiError(provider, res);
  if (options.onToken && res.body) {
    let text = '';
    for await (const data of sseDataLines(res.body)) {
      if (data === '[DONE]') break;
      try {
        const delta = (JSON.parse(data) as { choices?: Array<{ delta?: { content?: unknown } }> })
          .choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta) {
          text += delta;
          options.onToken?.(delta);
        }
      } catch {
        /* partial JSON chunk — skip */
      }
    }
    return { text, provider, model };
  }
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const text = json.choices?.[0]?.message?.content ?? '';
  if (!text) {
    throw new ProviderError(`${PROVIDER_META[provider].label} returned an empty response.`, provider);
  }
  return {
    text,
    provider,
    model,
    usage: { inputTokens: json.usage?.prompt_tokens, outputTokens: json.usage?.completion_tokens },
  };
}

async function generateOpenAIChat(
  provider: ProviderId,
  key: string,
  messages: ChatMessage[],
  options: GenerateOptions,
): Promise<GenerateResult> {
  const model = options.model ?? ((await getProviderModelOverride(provider)) || DEFAULT_MODELS[provider]);
  const base = await resolveChatBase(provider, options);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/ai-website-modifier';
    headers['X-Title'] = 'AI Website Modifier';
  }
  return postChatCompletions(
    provider,
    chatCompletionsUrl(provider, base),
    headers,
    {
      model,
      messages: toOpenAIMessages(messages),
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 2048,
      stream: Boolean(options.onToken),
    },
    model,
    options,
  );
}

async function chatApiError(provider: ProviderId, res: Response): Promise<ProviderError> {
  let detail = res.statusText;
  try {
    const j = (await res.json()) as { error?: { message?: string } | string; message?: string };
    if (typeof j.error === 'string') detail = j.error;
    else if (j.error?.message) detail = j.error.message;
    else if (typeof j.message === 'string') detail = j.message;
  } catch {
    /* keep statusText */
  }
  const hint =
    res.status === 401
      ? ' - this usually means the key is missing, wrong, or revoked: check or replace it in Settings > AI Model.'
      : '';
  return new ProviderError(
    `${PROVIDER_META[provider].label} error (${res.status}): ${detail}${hint}`,
    provider,
    res.status,
    res.status === 429 || res.status >= 500,
  );
}

/* ------------------------------ Azure ----------------------------- */

const AZURE_API_VERSION = '2024-08-01-preview';

async function generateAzure(
  key: string,
  messages: ChatMessage[],
  options: GenerateOptions,
): Promise<GenerateResult> {
  // For Azure, `model` is the deployment name.
  const model = options.model ?? ((await getProviderModelOverride('azure-openai')) || DEFAULT_MODELS['azure-openai']);
  const base = options.baseUrl?.trim() || (await getStoredString(AZURE_BASE_URL_KEY));
  if (!base) {
    throw new ProviderError(
      'No endpoint for Azure OpenAI. Set one in AI Website Modifier settings.',
      'azure-openai',
      400,
      false,
    );
  }
  const url =
    `${base.replace(/\/+$/, '')}/openai/deployments/${encodeURIComponent(model)}` +
    `/chat/completions?api-version=${AZURE_API_VERSION}`;
  return postChatCompletions(
    'azure-openai',
    url,
    { 'Content-Type': 'application/json', 'api-key': key },
    {
      messages: toOpenAIMessages(messages),
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 2048,
      stream: Boolean(options.onToken),
    },
    model,
    options,
  );
}

/* ------------------------------ Anthropic ------------------------- */

function dataUrlToBase64(dataUrl: string): { mediaType: string; data: string } | undefined {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) return undefined;
  if (m[2] !== ';base64') return undefined;
  return { mediaType: m[1] || 'image/png', data: m[3] };
}

function toAnthropicPayload(messages: ChatMessage[]): {
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: unknown[] }>;
} {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const rest = messages.filter((m) => m.role !== 'system');
  return {
    ...(system ? { system } : {}),
    messages: rest.map((m) => {
      const content: unknown[] = [{ type: 'text', text: m.content }];
      for (const url of m.images ?? []) {
        const parsed = dataUrlToBase64(url);
        if (parsed) {
          content.push({
            type: 'image',
            source: { type: 'base64', media_type: parsed.mediaType, data: parsed.data },
          });
        }
      }
      return { role: m.role === 'assistant' ? 'assistant' : 'user', content };
    }),
  };
}

async function generateAnthropic(
  key: string,
  messages: ChatMessage[],
  options: GenerateOptions,
): Promise<GenerateResult> {
  const model = options.model ?? ((await getProviderModelOverride('anthropic')) || DEFAULT_MODELS.anthropic);
  const stream = Boolean(options.onToken);
  const { system, messages: anthropicMessages } = toAnthropicPayload(messages);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      // Required for direct browser calls; harmless in service workers.
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model,
      max_tokens: options.maxTokens ?? 2048,
      temperature: options.temperature ?? 0.3,
      stream,
      ...(system ? { system } : {}),
      messages: anthropicMessages,
    }),
    signal: options.signal,
  });
  if (!res.ok) throw await chatApiError('anthropic', res);
  if (stream && res.body) {
    let text = '';
    for await (const data of sseDataLines(res.body)) {
      try {
        const evt = JSON.parse(data) as { type?: string; delta?: { text?: string } };
        if (evt.type === 'content_block_delta' && evt.delta?.text) {
          text += evt.delta.text;
          options.onToken?.(evt.delta.text);
        }
      } catch {
        /* partial chunk — skip */
      }
    }
    return { text, provider: 'anthropic', model };
  }
  const json = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const text = (json.content ?? [])
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text as string)
    .join('');
  if (!text) throw new ProviderError('Anthropic returned an empty response.', 'anthropic');
  return {
    text,
    provider: 'anthropic',
    model,
    usage: { inputTokens: json.usage?.input_tokens, outputTokens: json.usage?.output_tokens },
  };
}

/* -------------------------------- Gemini --------------------------- */

function toGeminiContents(messages: ChatMessage[]): Array<{
  role: 'user' | 'model';
  parts: unknown[];
}> {
  return messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      const parts: unknown[] = [{ text: m.content }];
      for (const url of m.images ?? []) {
        const parsed = dataUrlToBase64(url);
        if (parsed) {
          parts.push({ inline_data: { mime_type: parsed.mediaType, data: parsed.data } });
        }
      }
      return { role: m.role === 'assistant' ? ('model' as const) : ('user' as const), parts };
    });
}

async function generateGemini(
  key: string,
  messages: ChatMessage[],
  options: GenerateOptions,
): Promise<GenerateResult> {
  const model = options.model ?? ((await getProviderModelOverride('gemini')) || DEFAULT_MODELS.gemini);
  const stream = Boolean(options.onToken);
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const endpoint = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model,
  )}:${endpoint}&key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
      contents: toGeminiContents(messages),
      generationConfig: {
        temperature: options.temperature ?? 0.3,
        maxOutputTokens: options.maxTokens ?? 2048,
      },
    }),
    signal: options.signal,
  });
  if (!res.ok) throw await chatApiError('gemini', res);
  if (stream && res.body) {
    let text = '';
    for await (const data of sseDataLines(res.body)) {
      try {
        const parts = JSON.parse(data)?.candidates?.[0]?.content?.parts;
        if (Array.isArray(parts)) {
          for (const p of parts) {
            if (typeof p?.text === 'string' && p.text) {
              text += p.text;
              options.onToken?.(p.text);
            }
          }
        }
      } catch {
        /* partial chunk — skip */
      }
    }
    return { text, provider: 'gemini', model };
  }
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  };
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const text = parts.map((p) => p.text ?? '').join('');
  if (!text) throw new ProviderError('Gemini returned an empty response.', 'gemini');
  return {
    text,
    provider: 'gemini',
    model,
    usage: {
      inputTokens: json.usageMetadata?.promptTokenCount,
      outputTokens: json.usageMetadata?.candidatesTokenCount,
    },
  };
}

/* -------------------------------- Ollama --------------------------- */

function toOllamaMessages(
  messages: ChatMessage[],
): Array<{ role: string; content: string; images?: string[] }> {
  return messages.map((m) => {
    // Ollama wants raw base64 (no data: prefix) for image bytes.
    const images = (m.images ?? [])
      .filter((u) => u.startsWith('data:'))
      .map((u) => {
        const comma = u.indexOf(',');
        return comma >= 0 ? u.slice(comma + 1) : '';
      })
      .filter((b) => b.length > 0);
    return images.length > 0
      ? { role: m.role, content: m.content, images }
      : { role: m.role, content: m.content };
  });
}

async function generateOllama(
  messages: ChatMessage[],
  options: GenerateOptions,
): Promise<GenerateResult> {
  const model = options.model ?? ((await getProviderModelOverride('ollama')) || (await getOllamaModel()));
  const base = options.baseUrl?.trim() || (await getProviderBaseUrl('ollama'));
  const stream = Boolean(options.onToken);
  const res = await fetch(`${base.replace(/\/+$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: toOllamaMessages(messages),
      stream,
      options: { temperature: options.temperature ?? 0.3 },
    }),
    signal: options.signal,
  });
  if (!res.ok) throw await chatApiError('ollama', res);
  if (stream && res.body) {
    let text = '';
    for await (const line of ndjsonLines(res.body)) {
      try {
        const evt = JSON.parse(line) as { message?: { content?: unknown }; done?: boolean };
        const chunk = evt.message?.content;
        if (typeof chunk === 'string' && chunk) {
          text += chunk;
          options.onToken?.(chunk);
        }
        if (evt.done) break;
      } catch {
        /* partial chunk — skip */
      }
    }
    return { text, provider: 'ollama', model };
  }
  const json = (await res.json()) as {
    message?: { content?: string };
    prompt_eval_count?: number;
    eval_count?: number;
  };
  const text = json.message?.content ?? '';
  if (!text) throw new ProviderError('Ollama returned an empty response.', 'ollama');
  return {
    text,
    provider: 'ollama',
    model,
    usage: { inputTokens: json.prompt_eval_count, outputTokens: json.eval_count },
  };
}

/* -------------------------------- Cohere --------------------------- */

async function generateCohere(
  key: string,
  messages: ChatMessage[],
  options: GenerateOptions,
): Promise<GenerateResult> {
  const model = options.model ?? ((await getProviderModelOverride('cohere')) || DEFAULT_MODELS.cohere);
  const stream = Boolean(options.onToken);
  const preamble = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const convo = messages.filter((m) => m.role !== 'system');
  const last = convo[convo.length - 1];
  const history = convo.slice(0, -1).map((m) => ({
    role: m.role === 'assistant' ? 'CHATBOT' : 'USER',
    message: m.content,
  }));
  const res = await fetch('https://api.cohere.ai/v1/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      message: last?.content || 'Hello',
      ...(history.length > 0 ? { chat_history: history } : {}),
      ...(preamble ? { preamble } : {}),
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 2048,
      stream,
    }),
    signal: options.signal,
  });
  if (!res.ok) throw await chatApiError('cohere', res);
  if (stream && res.body) {
    let text = '';
    for await (const data of sseDataLines(res.body)) {
      try {
        const evt = JSON.parse(data) as { event_type?: string; text?: unknown };
        if (evt.event_type === 'text-generation' && typeof evt.text === 'string' && evt.text) {
          text += evt.text;
          options.onToken?.(evt.text);
        }
        if (evt.event_type === 'stream-end') break;
      } catch {
        /* partial chunk — skip */
      }
    }
    return { text, provider: 'cohere', model };
  }
  const json = (await res.json()) as {
    text?: string;
    meta?: { billed_units?: { input_tokens?: number; output_tokens?: number } };
  };
  const text = json.text ?? '';
  if (!text) throw new ProviderError('Cohere returned an empty response.', 'cohere');
  return {
    text,
    provider: 'cohere',
    model,
    usage: {
      inputTokens: json.meta?.billed_units?.input_tokens,
      outputTokens: json.meta?.billed_units?.output_tokens,
    },
  };
}

/* --------------------- Dynamic local model lists ------------------ */

/** Fetch with a ~5s timeout. Never throws: null on any failure. */
async function fetchJsonWithTimeout(url: string, timeoutMs = 5000): Promise<unknown | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return (await res.json()) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Model tags installed in Ollama (`GET <base>/api/tags`). Returns [] on any
 * failure (server down, timeout, bad payload) so callers simply fall back.
 */
export async function listOllamaModels(baseUrl?: string): Promise<string[]> {
  const root = (baseUrl?.trim() || (await getProviderBaseUrl('ollama'))).replace(/\/+$/, '');
  if (!root) return [];
  const json = await fetchJsonWithTimeout(`${root}/api/tags`);
  if (!json || typeof json !== 'object') return [];
  const models = (json as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  return models
    .map((m) => (m && typeof m === 'object' && typeof (m as { name?: unknown }).name === 'string'
      ? ((m as { name: string }).name.trim())
      : ''))
    .filter((n) => n.length > 0);
}

/**
 * Models loaded in LM Studio (`GET <base>/models`). Returns [] on any
 * failure so callers simply fall back.
 */
export async function listLMStudioModels(baseUrl?: string): Promise<string[]> {
  const root = (baseUrl?.trim() || (await getProviderBaseUrl('lmstudio'))).replace(/\/+$/, '');
  if (!root) return [];
  const url = root.endsWith('/v1') ? `${root}/models` : `${root}/v1/models`;
  const json = await fetchJsonWithTimeout(url);
  if (!json || typeof json !== 'object') return [];
  const data = (json as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  return data
    .map((m) => (m && typeof m === 'object' && typeof (m as { id?: unknown }).id === 'string'
      ? ((m as { id: string }).id.trim())
      : ''))
    .filter((n) => n.length > 0);
}

/* ------------------------------ Stream helpers -------------------- */

/** Yield each `data:` payload from a Server-Sent Events byte stream. */
async function* sseDataLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('data:')) yield trimmed.slice(5).trim();
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** Yield each non-empty line from a newline-delimited JSON byte stream. */
async function* ndjsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) yield trimmed;
      }
    }
    const tail = buffer.trim();
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}
