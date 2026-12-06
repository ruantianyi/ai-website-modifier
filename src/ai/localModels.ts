/**
 * ReStyle AI — local / on-device models.
 *
 * Picks a model that fits the device's RAM tier, loads it through the best
 * available backend (Chrome built-in Nano, WebLLM, Transformers.js), reports
 * download progress, and falls back cleanly:
 *   - offline + no local model  -> LocalModelError('OFFLINE_NO_MODEL')
 *   - weak local output         -> caller-supplied cloud (BYOK) fallback
 *
 * Heavy runtimes (Transformers.js, WebLLM) bundle into the offscreen
 * document only and are reached through offscreenBridge: service workers
 * lack the Blob/WASM/WebGPU APIs the engines need, and their idle timeout
 * would kill multi-minute inference.
 */

import { OffscreenBridgeError, runTransformersRemote, runWebLLMRemote, unloadTransformersRemote, unloadWebLLMRemote } from './offscreenBridge';

// NOTE: engine execution always lives behind the offscreen bridge now —
// the engines run in a dedicated worker (ai-worker.js), never on the SW or
// page thread. There is intentionally no direct-engine path here.

export type RamTier = '2-4' | '4-8' | '8-16' | '16+';
export type LocalBackend = 'chrome-nano' | 'webllm' | 'transformers' | 'none';

export type LocalModelErrorCode =
  | 'NO_BACKEND'
  | 'OFFLINE_NO_MODEL'
  | 'DOWNLOAD_FAILED'
  | 'LOAD_FAILED'
  | 'UNSUPPORTED_TIER';

export class LocalModelError extends Error {
  readonly code: LocalModelErrorCode;
  constructor(message: string, code: LocalModelErrorCode) {
    super(message);
    this.name = 'LocalModelError';
    this.code = code;
  }
}

export type TransformersTask = 'text2text-generation' | 'text-generation';

export interface LocalModelInfo {
  id: string;
  label: string;
  backend: Exclude<LocalBackend, 'none'>;
  /** Approximate download size. */
  sizeMB: number;
  /** Minimum RAM tier that can run it. */
  minTier: RamTier;
  /** Relative output quality 1 (tiny) – 5 (large). */
  quality: 1 | 2 | 3 | 4 | 5;
  note?: string;
  /** Transformers.js pipeline task (default 'text2text-generation'). */
  task?: TransformersTask;
  /** Transformers.js weight dtype, e.g. 'q8' | 'q4' | 'q4f16' (default 'q4'). */
  dtype?: string;
}

export interface DownloadProgress {
  modelId: string;
  loadedBytes: number;
  totalBytes: number;
  /** 0–100 */
  percent: number;
  status: 'downloading' | 'loading' | 'ready' | 'cached';
}

export type ProgressCallback = (p: DownloadProgress) => void;

/** Hard token ceiling for tiny on-device models (see generateLocal). */
export const TINY_MAX_TOKENS = 256;

/**
 * Sampling cap for tiny on-device models. Browser-measured (the backend
 * that ships): 0.2 completes primed prompts with hiding CSS, while 0.01
 * fences — the opposite of Node/onnxruntime-node, where greedy/0.01 wins
 * and 0.2 derails. Lesson: Node predicts prompt STRUCTURE, never sampling
 * behavior; temperatures are validated on the browser backend only.
 * Larger local models and Chrome Nano keep the caller's temperature.
 */
export const TINY_MAX_TEMPERATURE = 0.2;

/**
 * Effective token budget for a model: tiny catalog models (quality <= 2,
 * except instant Chrome Nano) are capped so single-threaded CPU runs finish
 * inside the popup's timeout. Unknown models and larger ones pass through.
 */
export function clampMaxTokensForModel(requested: number, modelId?: string): number {
  if (!modelId) return requested;
  const info = getModelInfo(modelId);
  if (!info || info.backend === 'chrome-nano' || info.quality > 2) return requested;
  return Math.min(requested, TINY_MAX_TOKENS);
}

/** Effective sampling temperature: tiny models are capped for determinism. */
export function clampTemperatureForModel(requested: number, modelId?: string): number {
  if (!modelId) return requested;
  const info = getModelInfo(modelId);
  if (!info || info.backend === 'chrome-nano' || info.quality > 2) return requested;
  return Math.min(requested, TINY_MAX_TEMPERATURE);
}

export interface LocalGenerateOptions {
  modelId?: string;
  temperature?: number;
  maxTokens?: number;
  /** False forces greedy decoding (tiny Transformers models always use it). */
  doSample?: boolean;
  signal?: AbortSignal;
  onProgress?: ProgressCallback;
  /** System prompt prepended to the user input. */
  system?: string;
}

export interface LocalGenerateResult {
  text: string;
  backend: LocalBackend;
  modelId: string;
  /** Heuristic verdict: true means the caller should prefer cloud output. */
  weakOutput: boolean;
  weakReasons: string[];
}

/* ------------------------------------------------------------------ */
/* RAM tiers                                                             */
/* ------------------------------------------------------------------ */

const TIER_ORDER: RamTier[] = ['2-4', '4-8', '8-16', '16+'];

export const RAM_TIER_LABELS: Record<RamTier, string> = {
  '2-4': '2–4 GB RAM',
  '4-8': '4–8 GB RAM',
  '8-16': '8–16 GB RAM',
  '16+': '16+ GB RAM',
};

/** True when tier `a` satisfies a requirement of tier `b`. */
export function tierSatisfies(a: RamTier, b: RamTier): boolean {
  return TIER_ORDER.indexOf(a) >= TIER_ORDER.indexOf(b);
}

/** navigator.deviceMemory (Chrome-only, GB, bucketed) or null when unknown. */
export function getDeviceMemoryGB(): number | null {
  try {
    const nav = globalThis.navigator as Navigator & { deviceMemory?: number };
    return typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null;
  } catch {
    return null;
  }
}

export function detectRamTier(): RamTier {
  const gb = getDeviceMemoryGB();
  if (gb === null) return '4-8'; // unknown: assume modest laptop, verify on load
  if (gb < 4) return '2-4';
  if (gb < 8) return '4-8';
  if (gb < 16) return '8-16';
  return '16+';
}

/* ------------------------------------------------------------------ */
/* Model catalog                                                         */
/* ------------------------------------------------------------------ */

export const MODEL_CATALOG: LocalModelInfo[] = [
  {
    id: 'chrome-nano',
    label: 'Chrome built-in (Gemini Nano)',
    backend: 'chrome-nano',
    sizeMB: 0,
    minTier: '2-4',
    quality: 3,
    note: 'Zero download when already shipped with Chrome; requires the Prompt API.',
  },
  // --- 2-4 GB devices: tiniest GPU models (100-400 MB) ---
  {
    id: 'SmolLM2-135M-Instruct-q0f16-MLC',
    label: 'SmolLM2 135M (WebLLM)',
    backend: 'webllm',
    sizeMB: 300,
    minTier: '2-4',
    quality: 1,
    note: 'Smallest option; simple color/hide fixes only — cloud fallback recommended.',
  },
  {
    id: 'SmolLM2-360M-Instruct-q4f16_1-MLC',
    label: 'SmolLM2 360M (WebLLM)',
    backend: 'webllm',
    sizeMB: 350,
    minTier: '2-4',
    quality: 1,
    note: 'Fits weak hardware; expect weak CSS output — cloud fallback recommended.',
  },
  {
    id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 0.5B (WebLLM)',
    backend: 'webllm',
    sizeMB: 400,
    minTier: '2-4',
    quality: 1,
    note: 'Tiny; simple color / hide / font fixes only.',
  },
  {
    id: 'Qwen2.5-Coder-0.5B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 Coder 0.5B (WebLLM)',
    backend: 'webllm',
    sizeMB: 400,
    minTier: '2-4',
    quality: 2,
    note: 'Tiny and code-tuned — best tiny pick for CSS fixes.',
  },
  // --- 4-8 GB devices: 1-2B GPU models (~0.7-1.5 GB) ---
  {
    id: 'TinyLlama-1.1B-Chat-v0.4-q4f16_1-MLC',
    label: 'TinyLlama 1.1B (WebLLM)',
    backend: 'webllm',
    sizeMB: 750,
    minTier: '4-8',
    quality: 2,
  },
  {
    id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    label: 'Llama 3.2 1B (WebLLM)',
    backend: 'webllm',
    sizeMB: 800,
    minTier: '4-8',
    quality: 2,
  },
  {
    id: 'stablelm-2-zephyr-1_6b-q4f16_1-MLC',
    label: 'StableLM Zephyr 1.6B (WebLLM)',
    backend: 'webllm',
    sizeMB: 1000,
    minTier: '4-8',
    quality: 2,
  },
  {
    id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 1.5B (WebLLM)',
    backend: 'webllm',
    sizeMB: 1100,
    minTier: '4-8',
    quality: 2,
  },
  {
    id: 'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 Coder 1.5B (WebLLM)',
    backend: 'webllm',
    sizeMB: 1100,
    minTier: '4-8',
    quality: 3,
    note: 'Code-tuned 1.5B — strong CSS for its size.',
  },
  {
    id: 'SmolLM2-1.7B-Instruct-q4f16_1-MLC',
    label: 'SmolLM2 1.7B (WebLLM)',
    backend: 'webllm',
    sizeMB: 1100,
    minTier: '4-8',
    quality: 2,
  },
  // --- 8-16 GB devices: 2-4B GPU models (~1.5-2.5 GB) ---
  {
    id: 'gemma-2-2b-it-q4f16_1-MLC',
    label: 'Gemma 2 2B (WebLLM)',
    backend: 'webllm',
    sizeMB: 1600,
    minTier: '8-16',
    quality: 3,
  },
  {
    id: 'SmolLM3-3B-q4f16_1-MLC',
    label: 'SmolLM3 3B (WebLLM)',
    backend: 'webllm',
    sizeMB: 2000,
    minTier: '8-16',
    quality: 3,
  },
  {
    id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC',
    label: 'Llama 3.2 3B (WebLLM)',
    backend: 'webllm',
    sizeMB: 2200,
    minTier: '8-16',
    quality: 3,
  },
  {
    id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 3B (WebLLM)',
    backend: 'webllm',
    sizeMB: 2200,
    minTier: '8-16',
    quality: 3,
  },
  {
    id: 'Qwen2.5-Coder-3B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 Coder 3B (WebLLM)',
    backend: 'webllm',
    sizeMB: 2200,
    minTier: '8-16',
    quality: 3,
    note: 'Code-tuned 3B — best mid-size pick for layout changes.',
  },
  {
    id: 'Phi-3.5-mini-instruct-q4f16_1-MLC',
    label: 'Phi 3.5 mini (WebLLM)',
    backend: 'webllm',
    sizeMB: 2400,
    minTier: '8-16',
    quality: 3,
  },
  // --- 16 GB+ devices: 7-9B GPU models (~4-6 GB) ---
  {
    id: 'Mistral-7B-Instruct-v0.3-q4f16_1-MLC',
    label: 'Mistral 7B (WebLLM)',
    backend: 'webllm',
    sizeMB: 4500,
    minTier: '16+',
    quality: 4,
  },
  {
    id: 'Qwen2.5-7B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 7B (WebLLM)',
    backend: 'webllm',
    sizeMB: 4700,
    minTier: '16+',
    quality: 4,
  },
  {
    id: 'Llama-3.1-8B-Instruct-q4f16_1-MLC',
    label: 'Llama 3.1 8B (WebLLM)',
    backend: 'webllm',
    sizeMB: 5000,
    minTier: '16+',
    quality: 4,
  },
  {
    id: 'gemma-2-9b-it-q4f16_1-MLC',
    label: 'Gemma 2 9B (WebLLM)',
    backend: 'webllm',
    sizeMB: 5500,
    minTier: '16+',
    quality: 5,
    note: 'Best GPU quality; needs a fast GPU and patience.',
  },
  // --- WASM CPU fallback (no WebGPU needed): 800 MB, 4-8 GB devices ---
  {
    id: 'Xenova/Llama-3.2-1B-Instruct',
    label: 'Llama 3.2 1B (Transformers.js)',
    backend: 'transformers',
    sizeMB: 800,
    minTier: '4-8',
    quality: 2,
    task: 'text-generation',
    dtype: 'q4',
    note: 'Runs fully inside the extension via WASM (q4 quantized, ~800 MB one-time download); no WebGPU or extra installs needed. Best for simple prompts.',
  },
];

/** Models usable on `tier`, best quality first. */
export function recommendModels(tier: RamTier = detectRamTier()): LocalModelInfo[] {
  return MODEL_CATALOG.filter((m) => tierSatisfies(tier, m.minTier)).sort(
    (a, b) => b.quality - a.quality || a.sizeMB - b.sizeMB,
  );
}

export function getModelInfo(modelId: string): LocalModelInfo | undefined {
  return MODEL_CATALOG.find((m) => m.id === modelId);
}

/* ------------------------------------------------------------------ */
/* Backend detection                                                     */
/* ------------------------------------------------------------------ */

export interface NanoProbe {
  available: boolean;
  api: 'language-model' | 'window.ai' | 'none';
  detail: string;
}

/** Detect Chrome's built-in Gemini Nano prompt APIs (new + legacy). */
export async function detectChromeNano(): Promise<NanoProbe> {
  const g = globalThis as unknown as {
    LanguageModel?: { availability?: (o?: unknown) => Promise<string> };
    ai?: { canCreateTextSession?: () => Promise<string> };
  };
  try {
    if (g.LanguageModel?.availability) {
      const state = await g.LanguageModel.availability();
      return {
        available: state === 'available' || state === 'downloadable',
        api: 'language-model',
        detail: `LanguageModel.availability() = ${state}`,
      };
    }
  } catch (err) {
    return { available: false, api: 'language-model', detail: String(err) };
  }
  try {
    if (g.ai?.canCreateTextSession) {
      const state = await g.ai.canCreateTextSession();
      return {
        available: state === 'readily' || state === 'after-download',
        api: 'window.ai',
        detail: `ai.canCreateTextSession() = ${state}`,
      };
    }
  } catch (err) {
    return { available: false, api: 'window.ai', detail: String(err) };
  }
  return { available: false, api: 'none', detail: 'No built-in AI API found in this browser.' };
}

export function hasWebGPU(): boolean {
  const nav = globalThis.navigator as Navigator & { gpu?: unknown };
  return nav?.gpu !== undefined && nav.gpu !== null;
}

/** Best backend for this browser: nano > webllm (needs WebGPU) > transformers. */
export async function detectBestBackend(): Promise<LocalBackend> {
  const nano = await detectChromeNano();
  if (nano.available) return 'chrome-nano';
  if (hasWebGPU()) return 'webllm';
  // Transformers.js runs on WASM; always possible, just slow/weak.
  return 'transformers';
}

/* ------------------------------------------------------------------ */
/* Online / offline                                                      */
/* ------------------------------------------------------------------ */

export function isOffline(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch {
    return false;
  }
}

/** Active connectivity probe (navigator.onLine lies behind captive portals). */
export async function checkOnline(timeoutMs = 4000): Promise<boolean> {
  if (isOffline()) return false;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      await fetch('https://www.gstatic.com/generate_204', {
        method: 'GET',
        mode: 'no-cors',
        cache: 'no-store',
        signal: ctrl.signal,
      });
      return true;
    } finally {
      clearTimeout(t);
    }
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Engine singletons (dynamic imports — optional peer deps)              */
/* ------------------------------------------------------------------ */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyEngine = any;

let nanoSession: AnyEngine | undefined;
// NOTE: no engine caches here — the Transformers.js pipeline and WebLLM
// engine singletons live in the offscreen bundle and are reached via
// offscreenBridge (service workers lack the required Web APIs).

async function ensureNanoSession(system?: string): Promise<AnyEngine> {
  if (nanoSession) return nanoSession;
  const g = globalThis as unknown as {
    LanguageModel?: { create?: (o?: unknown) => Promise<AnyEngine> };
    ai?: { createTextSession?: (o?: unknown) => Promise<AnyEngine> };
  };
  try {
    if (g.LanguageModel?.create) {
      nanoSession = await g.LanguageModel.create(system ? { systemPrompt: system } : {});
    } else if (g.ai?.createTextSession) {
      nanoSession = await g.ai.createTextSession();
    } else {
      throw new Error('no built-in AI API');
    }
    return nanoSession;
  } catch (err) {
    throw new LocalModelError(`Could not start Chrome Nano session: ${String(err)}`, 'LOAD_FAILED');
  }
}

/**
 * Run one WebLLM generation via the offscreen worker. Bridge failures
 * surface as LocalModelError so the router's fallback chain treats them
 * like any other local failure.
 */
async function runWebLLM(
  model: LocalModelInfo,
  prompt: string,
  options: LocalGenerateOptions,
): Promise<string> {
  try {
    return await runWebLLMRemote({
      modelId: model.id,
      ...(options.system ? { system: options.system } : {}),
      prompt,
      ...(typeof options.maxTokens === 'number' ? { maxTokens: options.maxTokens } : {}),
      ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    });
  } catch (err) {
    if (err instanceof OffscreenBridgeError) {
      if (err.code === 'ABORTED') throw new DOMException('Aborted', 'AbortError');
      throw new LocalModelError(
        err.code === 'UNSUPPORTED'
          ? `WebLLM needs an offscreen-capable browser: ${err.message}`
          : `WebLLM failed to load ${model.id}: ${err.message}`,
        err.code === 'UNSUPPORTED' ? 'NO_BACKEND' : 'DOWNLOAD_FAILED',
      );
    }
    throw err;
  }
}

/**
 * Run one Transformers.js generation via the offscreen worker. Bridge
 * failures surface as LocalModelError so the router's fallback chain
 * treats them like any other local failure.
 */
async function runTransformers(
  model: LocalModelInfo,
  prompt: string,
  options: LocalGenerateOptions,
): Promise<string> {
  const task = model.task ?? 'text2text-generation';
  const dtype = model.dtype ?? 'q4';
  try {
    return await runTransformersRemote({
      modelId: model.id,
      task,
      dtype,
      prompt,
      ...(typeof options.maxTokens === 'number' ? { maxTokens: options.maxTokens } : {}),
      ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
      ...(typeof options.doSample === 'boolean' ? { doSample: options.doSample } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    });
  } catch (err) {
    if (err instanceof OffscreenBridgeError) {
      if (err.code === 'ABORTED') throw new DOMException('Aborted', 'AbortError');
      throw new LocalModelError(
        err.code === 'UNSUPPORTED'
          ? `Transformers.js needs an offscreen-capable browser: ${err.message}`
          : `Transformers.js failed to load ${model.id}: ${err.message}`,
        err.code === 'UNSUPPORTED' ? 'NO_BACKEND' : 'DOWNLOAD_FAILED',
      );
    }
    throw err;
  }
}

/** Drop cached engines (e.g. after settings change or memory pressure). */
export function unloadLocalModels(): void {
  nanoSession = undefined;
  void unloadTransformersRemote().catch(() => undefined);
  void unloadWebLLMRemote().catch(() => undefined);
}

/* ------------------------------------------------------------------ */
/* Generation                                                            */
/* ------------------------------------------------------------------ */

/**
 * Run `prompt` fully on-device. Picks Chrome Nano when available, else the
 * best catalog model for the device tier on WebLLM / Transformers.js.
 */
export async function generateLocal(
  prompt: string,
  options: LocalGenerateOptions = {},
): Promise<LocalGenerateResult> {
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  let info = options.modelId ? getModelInfo(options.modelId) : undefined;
  if (options.modelId && !info) {
    throw new LocalModelError(`Unknown local model "${options.modelId}".`, 'LOAD_FAILED');
  }
  if (!info) {
    const backend = await detectBestBackend();
    if (backend === 'none') {
      if (isOffline()) {
        throw new LocalModelError(
          'Offline and no local model backend is available. Connect to the internet or enable Chrome built-in AI.',
          'OFFLINE_NO_MODEL',
        );
      }
      throw new LocalModelError('No local model backend is available in this browser.', 'NO_BACKEND');
    }
    const tier = detectRamTier();
    const candidates = recommendModels(tier).filter((m) =>
      backend === 'chrome-nano' ? m.backend === 'chrome-nano' : m.backend !== 'chrome-nano',
    );
    info =
      candidates[0] ??
      (backend === 'chrome-nano'
        ? MODEL_CATALOG[0]
        : recommendModels('2-4').find((m) => m.backend !== 'chrome-nano'));
    if (!info) throw new LocalModelError(`No local model fits RAM tier "${tier}".`, 'UNSUPPORTED_TIER');
  }

  // Tiny models run single-threaded WASM at a few seconds per token (no
  // cross-origin isolation is available to MV3 pages), so an uncapped
  // budget means 30+ minute runs that outlast the popup's 60-minute
  // ceiling — and they fence-loop at higher temperatures. Both clamps keep
  // full values for larger models and Chrome Nano.
  const maxTokens = clampMaxTokensForModel(options.maxTokens ?? 512, info.id);
  const tinyInfo = getModelInfo(info.id);
  // Tiny Transformers models decode greedily: sampling excursions at any
  // temperature flip whole outputs (run19/run20), while the greedy argmax
  // completes primed prompts deterministically. Chrome Nano and larger
  // models keep sampling.
  const forceGreedy =
    info.backend === 'transformers' && !!tinyInfo && tinyInfo.quality <= 2;
  const childOptions: LocalGenerateOptions = {
    ...options,
    maxTokens,
    temperature: clampTemperatureForModel(options.temperature ?? 0.3, info.id),
    ...(forceGreedy ? { doSample: false } : {}),
  };

  const system = options.system;
  const fullPrompt = system ? `${system}\n\n${prompt}` : prompt;
  let text: string;

  if (info.backend === 'chrome-nano') {
    const session = await ensureNanoSession(system);
    text = String(await session.prompt(system ? prompt : fullPrompt));
  } else if (info.backend === 'webllm') {
    text = await runWebLLM(info, prompt, childOptions);
  } else {
    text = await runTransformers(info, fullPrompt, childOptions);
  }

  const assessment = assessLocalOutput(text, info);
  return {
    text,
    backend: info.backend,
    modelId: info.id,
    weakOutput: !assessment.ok,
    weakReasons: assessment.reasons,
  };
}

/* ------------------------------------------------------------------ */
/* Weak-model detection + BYOK fallback                                  */
/* ------------------------------------------------------------------ */

const APOLOGY_PATTERNS = [
  /as an ai\b/i,
  /i('m| am) (sorry|unable|not able)/i,
  /i (can't|cannot|don't) (help|do that|generate)/i,
  /language model/i,
];

const REFUSAL_PATTERNS = [/i cannot comply/i, /against my/i, /not allowed to/i];

/**
 * Heuristic quality gate for small local models. Checks for emptiness,
 * refusals/apologies, and — for restyle tasks — whether any CSS-like content
 * was produced at all.
 */
export function assessLocalOutput(
  text: string,
  model: LocalModelInfo,
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) reasons.push('empty output');
  if (trimmed.length > 0 && trimmed.length < 40) reasons.push('output too short (<40 chars)');
  if (APOLOGY_PATTERNS.some((re) => re.test(trimmed))) reasons.push('contains apology / self-reference');
  if (REFUSAL_PATTERNS.some((re) => re.test(trimmed))) reasons.push('looks like a refusal');
  const cssLike = /[{}:;]/.test(trimmed) || /```/.test(trimmed);
  if (trimmed.length >= 40 && !cssLike) reasons.push('no CSS/JSON-like content detected');
  if (model.quality <= 1 && trimmed.length < 200) {
    reasons.push(`tiny model (${model.label}) produced a suspiciously short answer`);
  }
  return { ok: reasons.length === 0, reasons };
}

export function shouldFallbackToCloud(result: LocalGenerateResult): boolean {
  return result.weakOutput;
}

/**
 * Run the local model, then delegate to `cloudGenerate` (BYOK) when the
 * local output fails the quality gate. The cloud callback is injected so this
 * module never imports the provider layer directly (no import cycle).
 */
export async function generateWithCloudFallback<TCloud>(
  prompt: string,
  localOptions: LocalGenerateOptions,
  cloudGenerate: () => Promise<TCloud>,
): Promise<
  | { source: 'local'; result: LocalGenerateResult }
  | { source: 'cloud'; cloud: TCloud; localWeakReasons: string[] }
> {
  const local = await generateLocal(prompt, localOptions);
  if (!shouldFallbackToCloud(local)) return { source: 'local', result: local };
  const cloud = await cloudGenerate();
  return { source: 'cloud', cloud, localWeakReasons: local.weakReasons };
}
