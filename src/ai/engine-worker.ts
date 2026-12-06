/**
 * AI Website Modifier — engine worker entry (ai-worker.js).
 *
 * Runs the on-device engines (Transformers.js WASM, WebLLM GPU) on a
 * dedicated worker thread so multi-minute inference and the ~75 MB runtime
 * parse never block the offscreen page — let alone the sibling extension
 * pages that share its renderer. Communicates with the offscreen document
 * over plain worker messages; the offscreen document keeps relaying the
 * existing SW port protocol unchanged.
 *
 * No DOM access here (workers have none beyond messaging): all fetch /
 * Cache / WASM / Blob-URL APIs used by the engines exist in workers.
 */

import { generateWithTransformers, unloadTransformersEngine } from './transformersEngine.js';
import { generateWithWebLLM, unloadWebLLMEngine } from './webllmEngine.js';
import type { DownloadProgress } from './localModels';

interface Incoming {
  id?: unknown;
  kind?: unknown;
  engine?: unknown;
  modelId?: unknown;
  task?: unknown;
  dtype?: unknown;
  system?: unknown;
  prompt?: unknown;
  maxTokens?: unknown;
  temperature?: unknown;
  doSample?: unknown;
  wasmMjs?: unknown;
  wasmWasm?: unknown;
}

interface Outgoing {
  id: string;
  type: 'progress' | 'done' | 'error';
  report?: DownloadProgress;
  text?: string;
  message?: string;
}

const port = globalThis as unknown as {
  onmessage: ((ev: { data: Incoming }) => void) | null;
  postMessage: (msg: Outgoing) => void;
};

function reply(msg: Outgoing): void {
  try {
    port.postMessage(msg);
  } catch {
    /* page gone — drop */
  }
}

// Serializes generate starts (see below). Each link attaches with both
// fulfillment and rejection handlers, so one failure never wedges later
// runs; the per-request waiter below still reports the real outcome.
let runTail: Promise<string> = Promise.resolve('');

port.onmessage = (ev: { data: Incoming }): void => {
  const req = ev && typeof ev.data === 'object' ? ev.data : null;
  if (!req || typeof req.id !== 'string') return;
  const id = req.id;
  if (req.kind === 'init') {
    // Host page passes extension URLs (workers have no chrome.runtime).
    void (async () => {
      try {
        const { setWasmBaseUrls } = await import('./transformersEngine.js');
        if (typeof req.wasmMjs === 'string' && typeof req.wasmWasm === 'string') {
          setWasmBaseUrls({ mjs: req.wasmMjs, wasm: req.wasmWasm });
        }
        reply({ id, type: 'done', text: '' });
      } catch (err) {
        reply({ id, type: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return;
  }
  if (req.kind === 'cancel') {
    // Cooperative only: in-flight pipeline calls have no abort handle, so
    // cancellation means "drop my result" — the offscreen side already
    // discarded the waiter, and this reply goes nowhere.
    return;
  }
  if (req.kind === 'unload' || req.kind === 'unload-webllm') {
    try {
      const engine =
        req.kind === 'unload-webllm' || req.engine === 'webllm' ? 'webllm' : 'transformers';
      if (engine === 'webllm') unloadWebLLMEngine();
      else unloadTransformersEngine();
    } catch {
      /* best-effort */
    }
    return;
  }
  if (req.kind !== 'generate' || typeof req.modelId !== 'string' || !req.modelId || typeof req.prompt !== 'string') {
    reply({ id, type: 'error', message: 'Bad engine request.' });
    return;
  }
  // Hoist narrowed values: property narrowing does not survive into the
  // `start` closure below.
  const modelId: string = req.modelId;
  const promptText: string = req.prompt;
  const report = (r: DownloadProgress): void => {
    reply({ id, type: 'progress', report: r });
  };
  // Serialize generations: the SW-side queue can advance on cancel while
  // this worker is still inferring (cancel is cooperative), so without a
  // local chain two runs would share the singleton engine (2x RAM, mixed
  // progress). Starts are deferred until the tail clears.
  const start = (): Promise<string> =>
    req.engine === 'webllm'
      ? generateWithWebLLM({
          modelId,
          ...(typeof req.system === 'string' ? { system: req.system } : {}),
          prompt: promptText,
          ...(typeof req.maxTokens === 'number' ? { maxTokens: req.maxTokens as number } : {}),
          ...(typeof req.temperature === 'number' ? { temperature: req.temperature as number } : {}),
          onProgress: report,
        })
      : generateWithTransformers({
          modelId,
          ...(typeof req.task === 'string' ? { task: req.task } : {}),
          ...(typeof req.dtype === 'string' ? { dtype: req.dtype } : {}),
          prompt: promptText,
          ...(typeof req.maxTokens === 'number' ? { maxTokens: req.maxTokens as number } : {}),
          ...(typeof req.temperature === 'number' ? { temperature: req.temperature as number } : {}),
          ...(typeof req.doSample === 'boolean' ? { doSample: req.doSample as boolean } : {}),
          onProgress: report,
        });
  runTail = runTail.then(start, start);
  void runTail.then(
    (text) => reply({ id, type: 'done', text }),
    (err: unknown) => reply({ id, type: 'error', message: err instanceof Error ? err.message : String(err) }),
  );
};
