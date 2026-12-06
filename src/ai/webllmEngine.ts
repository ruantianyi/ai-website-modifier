/**
 * AI Website Modifier — direct WebLLM engine (GPU via WebGPU).
 *
 * Imported ONLY by the engine worker (ai-worker.js, spawned by the
 * offscreen document). WebLLM needs window APIs (workers, WebGPU, Cache
 * Storage) that MV3 service workers lack.
 *
 * No imports from localModels (types only) to avoid bundle cycles.
 */

import type { ProgressCallback } from './localModels';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyEngine = any;

export class WebLLMEngineError extends Error {
  readonly code: 'LOAD_FAILED' | 'DOWNLOAD_FAILED' | 'GENERATE_FAILED' | 'NO_WEBGPU';
  constructor(message: string, code: 'LOAD_FAILED' | 'DOWNLOAD_FAILED' | 'GENERATE_FAILED' | 'NO_WEBGPU') {
    super(message);
    this.name = 'WebLLMEngineError';
    this.code = code;
  }
}

let engine: AnyEngine | undefined;
let engineModelId: string | undefined;

async function webllmLib(): Promise<AnyEngine> {
  try {
    // Inlined into the offscreen bundle at build time.
    return await import('@mlc-ai/web-llm');
  } catch {
    throw new WebLLMEngineError('WebLLM backend failed to load.', 'LOAD_FAILED');
  }
}

/** Load (or reuse) the GPU engine for `modelId`. Reports download progress. */
export async function ensureWebLLMEngine(
  modelId: string,
  onProgress?: ProgressCallback,
): Promise<AnyEngine> {
  if (engine && engineModelId === modelId) {
    onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent: 100, status: 'cached' });
    return engine;
  }
  const nav = globalThis.navigator as Navigator & { gpu?: unknown };
  if (nav?.gpu === undefined || nav.gpu === null) {
    throw new WebLLMEngineError(
      'WebGPU is unavailable in this browser — WebLLM needs a GPU (or SwiftShader fallback).',
      'NO_WEBGPU',
    );
  }
  const webllm = await webllmLib();
  try {
    const created = await webllm.CreateMLCEngine(modelId, {
      initProgressCallback: (report: { progress?: number }) => {
        const percent = Math.round((report.progress ?? 0) * 100);
        onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent, status: 'downloading' });
      },
    });
    onProgress?.({ modelId, loadedBytes: 0, totalBytes: 0, percent: 100, status: 'ready' });
    engine = created;
    engineModelId = modelId;
    return created;
  } catch (err) {
    throw new WebLLMEngineError(
      `WebLLM failed to load ${modelId}: ${String(err)}`,
      'DOWNLOAD_FAILED',
    );
  }
}

export interface WebLLMGenerateArgs {
  modelId: string;
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  onProgress?: ProgressCallback;
}

/** Generate one chat completion (loads the model on first use). */
export async function generateWithWebLLM(args: WebLLMGenerateArgs): Promise<string> {
  const eng = await ensureWebLLMEngine(args.modelId, args.onProgress);
  try {
    const completion = await eng.chat.completions.create({
      messages: [
        ...(args.system ? [{ role: 'system', content: args.system }] : []),
        { role: 'user', content: args.prompt },
      ],
      temperature: args.temperature ?? 0.3,
      max_tokens: args.maxTokens ?? 1024,
    });
    return String(completion?.choices?.[0]?.message?.content ?? '');
  } catch (err) {
    throw new WebLLMEngineError(
      `WebLLM generation failed: ${String(err)}`,
      'GENERATE_FAILED',
    );
  }
}

/** Drop the cached engine (memory pressure / settings change). */
export function unloadWebLLMEngine(): void {
  try {
    void engine?.unload?.()?.catch(() => undefined);
  } catch {
    /* best-effort */
  }
  engine = undefined;
  engineModelId = undefined;
}
