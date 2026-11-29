/**
 * ReStyle AI — local / on-device models.
 *
 * Picks a model that fits the device's RAM tier, loads it through the best
 * available backend (Chrome built-in Nano, WebLLM, Transformers.js), reports
 * download progress, and falls back cleanly:
 *   - offline + no local model  -> LocalModelError('OFFLINE_NO_MODEL')
 *   - weak local output         -> caller-supplied cloud (BYOK) fallback
 *
 * Heavy runtimes load via dynamic import: WebLLM stays an optional peer
 * (missing package rejects and falls back), while Transformers.js is
 * bundled into the offscreen document and reached through offscreenBridge
 * (service workers lack the Blob/WASM APIs onnxruntime needs, and its idle
 * timeout would kill multi-minute CPU inference).
 */

import { OffscreenBridgeError, runTransformersRemote, unloadTransformersRemote } from './offscreenBridge';

// Build-time flag (vite `define`): true only in the ai-offscreen.js bundle.
// The opposite branch tree-shakes away, so Transformers.js ships exactly once.
declare const __AWM_OFFSCREEN__: boolean | undefined;
const OFFSCREEN_BUILD: boolean =
  typeof __AWM_OFFSCREEN__ !== 'undefined' && __AWM_OFFSCREEN__ === true;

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

export interface LocalGenerateOptions {
  modelId?: string;
  temperature?: number;
  maxTokens?: number;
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
    id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 1.5B (WebLLM)',
    backend: 'webllm',
    sizeMB: 1100,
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
    id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    label: 'Qwen 2.5 3B (WebLLM)',
    backend: 'webllm',
    sizeMB: 2200,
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
    id: 'Mistral-7B-Instruct-v0.3-q4f16_1-MLC',
    label: 'Mistral 7B (WebLLM)',
    backend: 'webllm',
    sizeMB: 4500,
    minTier: '16+',
    quality: 4,
  },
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
let webllmEngine: AnyEngine | undefined;
let webllmModelId: string | undefined;
// NOTE: no Transformers.js cache here — the pipeline singleton lives in
// transformersEngine (offscreen bundle) and is reached via offscreenBridge.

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

async function ensureWebLLM(modelId: string, onProgress?: ProgressCallback): Promise<AnyEngine> {
  if (webllmEngine && webllmModelId === modelId) {
    onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent: 100, status: 'cached' });
    return webllmEngine;
  }
  let webllm: AnyEngine;
  try {
    webllm = await import(/* @vite-ignore */ '@mlc-ai/web-llm');
  } catch {
    throw new LocalModelError(
      'WebLLM backend needs the optional dependency "@mlc-ai/web-llm". Install it to run local GPU models.',
      'LOAD_FAILED',
    );
  }
  try {
    const engine = await webllm.CreateMLCEngine(modelId, {
      initProgressCallback: (report: { progress?: number; text?: string }) => {
        const percent = Math.round((report.progress ?? 0) * 100);
        onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent, status: 'downloading' });
      },
    });
    onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent: 100, status: 'ready' });
    webllmEngine = engine;
    webllmModelId = modelId;
    return engine;
  } catch (err) {
    throw new LocalModelError(`WebLLM failed to load ${modelId}: ${String(err)}`, 'DOWNLOAD_FAILED');
  }
}

/**
 * Run one Transformers.js generation on the caller's behalf.
 *
 * Offscreen bundle: drive the pipeline directly (full window APIs).
 * Everywhere else (service worker, pages, tests): relay through the
 * offscreen document. Bridge failures surface as LocalModelError so the
 * router's fallback chain treats them like any other local failure.
 */
async function runTransformers(
  model: LocalModelInfo,
  prompt: string,
  options: LocalGenerateOptions,
): Promise<string> {
  const task = model.task ?? 'text2text-generation';
  const dtype = model.dtype ?? 'q4';
  if (OFFSCREEN_BUILD) {
    // Tree-shaken out of every non-offscreen bundle (see top of file).
    const engine = await import('./transformersEngine.js');
    try {
      return await engine.generateWithTransformers({
        modelId: model.id,
        task,
        dtype,
        prompt,
        ...(typeof options.maxTokens === 'number' ? { maxTokens: options.maxTokens } : {}),
        ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: string }).code;
      throw new LocalModelError(
        message,
        code === 'LOAD_FAILED' ? 'LOAD_FAILED' : 'DOWNLOAD_FAILED',
      );
    }
  }
  try {
    return await runTransformersRemote({
      modelId: model.id,
      task,
      dtype,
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
  webllmEngine = undefined;
  webllmModelId = undefined;
  if (OFFSCREEN_BUILD) {
    // Fires the offscreen singleton drop without importing the engine here.
    void import('./transformersEngine.js')
      .then((m) => m.unloadTransformersEngine())
      .catch(() => undefined);
  } else {
    void unloadTransformersRemote().catch(() => undefined);
  }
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

  const system = options.system;
  const fullPrompt = system ? `${system}\n\n${prompt}` : prompt;
  let text: string;

  if (info.backend === 'chrome-nano') {
    const session = await ensureNanoSession(system);
    text = String(await session.prompt(system ? prompt : fullPrompt));
  } else if (info.backend === 'webllm') {
    const engine: AnyEngine = await ensureWebLLM(info.id, options.onProgress);
    const completion = await engine.chat.completions.create({
      messages: [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: prompt },
      ],
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 1024,
    });
    text = String(completion.choices?.[0]?.message?.content ?? '');
  } else {
    text = await runTransformers(info, fullPrompt, options);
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
