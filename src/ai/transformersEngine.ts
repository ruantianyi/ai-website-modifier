/**
 * AI Website Modifier — direct Transformers.js engine.
 *
 * Imported ONLY by the engine worker (ai-worker.js, spawned by the
 * offscreen document). Runs the text pipeline with full window APIs
 * (URL.createObjectURL etc.), which MV3 service workers lack.
 *
 * No imports from localModels (types only) to avoid bundle cycles.
 */

import type { ProgressCallback } from './localModels';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyEngine = any;

export class TransformersEngineError extends Error {
  readonly code: 'LOAD_FAILED' | 'DOWNLOAD_FAILED' | 'GENERATE_FAILED';
  constructor(message: string, code: 'LOAD_FAILED' | 'DOWNLOAD_FAILED' | 'GENERATE_FAILED') {
    super(message);
    this.name = 'TransformersEngineError';
    this.code = code;
  }
}

let pipe: AnyEngine | undefined;
let pipeKey: string | undefined;

async function transformersLib(): Promise<AnyEngine> {
  try {
    // Inlined into the offscreen bundle at build time.
    return await import('@huggingface/transformers');
  } catch {
    throw new TransformersEngineError('Transformers.js backend failed to load.', 'LOAD_FAILED');
  }
}

export interface EngineLoadSpec {
  modelId: string;
  /** Pipeline task: encoder-decoder vs decoder-only models. */
  task?: string;
  /** Weight quantization, e.g. 'q8' | 'q4' | 'q4f16' (default 'q4'). */
  dtype?: string;
}

export interface WasmBaseUrls {
  mjs: string;
  wasm: string;
}

let wasmBaseOverride: WasmBaseUrls | null = null;

/**
 * Pin the onnxruntime WASM location (used inside workers, where
 * chrome.runtime.getURL does not exist — the host page passes its own
 * extension URLs down before the first load).
 */
export function setWasmBaseUrls(urls: WasmBaseUrls | null): void {
  wasmBaseOverride = urls;
}

function readWasmBaseUrls(): WasmBaseUrls | null {
  return wasmBaseOverride;
}

/** Load (or reuse) the pipeline for `modelId`. Reports download progress. */
export async function ensureTransformersEngine(
  spec: EngineLoadSpec,
  onProgress?: ProgressCallback,
): Promise<AnyEngine> {
  const modelId = spec.modelId;
  const task = spec.task ?? 'text2text-generation';
  const dtype = spec.dtype ?? 'q4';
  const key = `${task} ${dtype} ${modelId}`;
  if (pipe && pipeKey === key) {
    onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent: 100, status: 'cached' });
    return pipe;
  }
  const transformers = await transformersLib();
  try {
    // Point onnxruntime at the WASM binaries bundled with the extension
    // (dist/ort/*, copied by the build). Without this, transformers.js
    // fetches them from a CDN — breaking offline use after the download.
    // v4 expects { mjs, wasm }; the asyncify pair works in every browser.
    const getURL = (
      globalThis as unknown as { chrome?: { runtime?: { getURL?: (p: string) => string } } }
    ).chrome?.runtime?.getURL;
    // v4's wasm cache rewrites the factory to a blob: URL, which the MV3
    // content-security-policy blocks inside workers. Disable it: the factory
    // loads directly from its same-origin URL instead.
    try {
      transformers.env.useWasmCache = false;
    } catch {
      /* older runtime: ignore */
    }
    const backends = transformers?.env?.backends?.onnx?.wasm;
    if (backends) {
      const override = readWasmBaseUrls();
      if (override) {
        backends.wasmPaths = override;
      } else if (typeof getURL === 'function') {
        backends.wasmPaths = {
          mjs: getURL('ort/ort-wasm-simd-threaded.asyncify.mjs'),
          wasm: getURL('ort/ort-wasm-simd-threaded.asyncify.wasm'),
        };
      }
    }
  } catch {
    /* non-extension host — keep the default CDN paths */
  }
  try {
    onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent: 5, status: 'downloading' });
    // Quantized weights keep the one-time download and RAM small enough
    // for an extension process. Device defaults to wasm in browsers.
    // Single-threaded inference: ORT's threaded backend spawns proxy
    // workers via blob: URLs, which the MV3 content-security-policy blocks
    // ("Failed to fetch dynamically imported module: blob:…"). One thread
    // also keeps the extension sandbox a good citizen on weak machines.
    const loaded = await transformers.pipeline(task, modelId, {
      dtype,
      session_options: { intraOpNumThreads: 1, interOpNumThreads: 1 },
      progress_callback: (report: { progress?: number }) => {
        const percent = Math.round(report.progress ?? 50);
        onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent, status: 'downloading' });
      },
    });
    onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent: 100, status: 'ready' });
    pipe = loaded;
    pipeKey = key;
    return loaded;
  } catch (err) {
    throw new TransformersEngineError(
      `Transformers.js failed to load ${modelId}: ${String(err)}`,
      'DOWNLOAD_FAILED',
    );
  }
}

export interface TransformersGenerateArgs {
  modelId: string;
  task?: string;
  dtype?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  /** False forces greedy decoding (deterministic; tiny models). */
  doSample?: boolean;
  onProgress?: ProgressCallback;
}

/**
 * Generate one completion (loads the model on first use). Returns raw text.
 * For decoder-only ('text-generation') models the echoed prompt is stripped.
 */
export async function generateWithTransformers(args: TransformersGenerateArgs): Promise<string> {
  const engine = await ensureTransformersEngine(
    {
      modelId: args.modelId,
      ...(typeof args.task === 'string' ? { task: args.task } : {}),
      ...(typeof args.dtype === 'string' ? { dtype: args.dtype } : {}),
    },
    args.onProgress,
  );
  try {
    const out = await engine(args.prompt, {
      max_new_tokens: args.maxTokens ?? 512,
      temperature: args.temperature ?? 0.3,
      // Mild repetition penalty: 1B models degenerate into fence-loops
      // ("``` ``` ``..." for 256 tokens) without it; 1.15 breaks the loop
      // without hurting valid CSS (repeats of `display:` across rules are
      // long-range, not the local n-grams this penalizes).
      repetition_penalty: 1.15,
      ...(typeof args.doSample === 'boolean' ? { do_sample: args.doSample } : {}),
      // Decoder-only models echo the prompt without this.
      return_full_text: false,
    });
    const raw = Array.isArray(out) ? out[0]?.generated_text : out?.generated_text;
    const text = typeof raw === 'string' ? raw : String(raw ?? '');
    // Defensive: strip a prompt echo some pipelines keep despite
    // return_full_text:false (whitespace-tolerant on both sides).
    if (args.task === 'text-generation') {
      const trimmed = text.trimStart();
      const pr = args.prompt.trim();
      if (pr && trimmed.startsWith(pr)) {
        return trimmed.slice(pr.length);
      }
    }
    return text;
  } catch (err) {
    throw new TransformersEngineError(
      `Transformers.js generation failed: ${String(err)}`,
      'GENERATE_FAILED',
    );
  }
}

/** Drop the cached pipeline (memory pressure / settings change). */
export function unloadTransformersEngine(): void {
  pipe = undefined;
  pipeKey = undefined;
}
