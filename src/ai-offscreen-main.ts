/**
 * AI Website Modifier — offscreen document entry.
 *
 * Hosts the Transformers.js engine with full window APIs (Blob URLs,
 * WASM, Cache Storage) and no service-worker idle timeout. Accepts
 * `{kind:'generate'|'unload'}` requests on the `awm-transformers` port and
 * streams `{type:'progress'|'done'|'error'}` replies. Bundled separately
 * (ai-offscreen.js) with __AWM_OFFSCREEN__ defined true.
 */

import { OFFSCREEN_PORT } from './ai/offscreenBridge.js';
import { getModelInfo } from './ai/localModels.js';
import type { DownloadProgress } from './ai/localModels';
import {
  TransformersEngineError,
  generateWithTransformers,
  unloadTransformersEngine,
} from './ai/transformersEngine.js';

interface OffscreenPort {
  name?: string;
  postMessage: (msg: unknown) => void;
  onMessage: { addListener: (cb: (msg: unknown) => void) => void };
}

interface ChromeForOffscreen {
  runtime?: {
    onConnect?: { addListener: (cb: (port: OffscreenPort) => void) => void };
  };
}

interface WireRequest {
  id?: unknown;
  kind?: unknown;
  modelId?: unknown;
  task?: unknown;
  dtype?: unknown;
  prompt?: unknown;
  maxTokens?: unknown;
  temperature?: unknown;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Built-in diagnostic (?selftest=1&model=...&prompt=...): runs one real
 * generation in-page and reports JSON into #selftest-result. Used by the
 * headless E2E (where chrome.offscreen is unavailable) and by users to
 * verify / pre-download the local model. Never runs during normal use.
 */
function maybeSelfTest(): boolean {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(window.location.search);
  } catch {
    return false;
  }
  if (params.get('selftest') !== '1') return false;
  const modelId = params.get('model') || 'Xenova/Llama-3.2-1B-Instruct';
  const catalog = getModelInfo(modelId);
  const task = params.get('task') || catalog?.task || 'text-generation';
  const dtype = params.get('dtype') || catalog?.dtype || 'q4';
  const prompt = params.get('prompt') || 'Say hello in CSS.';
  const maxTokens = Number(params.get('maxTokens') || '128');
  const started = Date.now();
  const done = (ok: boolean, text: string): void => {
    document.title = ok ? 'SELFTEST-OK' : 'SELFTEST-FAIL';
    const el = document.createElement('pre');
    el.id = 'selftest-result';
    el.textContent = JSON.stringify({
      ok,
      modelId,
      backend: 'transformers',
      ms: Date.now() - started,
      text,
    });
    document.body.appendChild(el);
  };
  document.title = 'SELFTEST-RUNNING';
  void generateWithTransformers({
    modelId,
    task,
    dtype,
    prompt,
    maxTokens: Number.isFinite(maxTokens) ? maxTokens : 128,
    temperature: 0.2,
  }).then(
    (text) => done(true, text),
    (err: unknown) => done(false, errorMessage(err)),
  );
  return true;
}

function main(): void {
  if (maybeSelfTest()) return;
  const api = (globalThis as unknown as { chrome?: ChromeForOffscreen }).chrome ?? {};
  api.runtime?.onConnect?.addListener((port: OffscreenPort) => {
    if (port.name !== OFFSCREEN_PORT) return;
    port.onMessage.addListener((raw: unknown) => {
      const req = raw as WireRequest;
      if (!req || typeof req !== 'object' || typeof req.id !== 'string') return;
      if (req.kind === 'unload') {
        try {
          unloadTransformersEngine();
        } catch {
          /* best-effort */
        }
        return;
      }
      if (req.kind !== 'generate') return;
      if (typeof req.modelId !== 'string' || !req.modelId || typeof req.prompt !== 'string') {
        port.postMessage({ id: req.id, type: 'error', message: 'Bad offscreen generate request.' });
        return;
      }
      const id = req.id;
      const report = (r: DownloadProgress): void => {
        try {
          port.postMessage({ id, type: 'progress', report: r });
        } catch {
          /* port gone — generation continues; result is dropped */
        }
      };
      void generateWithTransformers({
        modelId: req.modelId,
        ...(typeof req.task === 'string' ? { task: req.task } : {}),
        ...(typeof req.dtype === 'string' ? { dtype: req.dtype } : {}),
        prompt: req.prompt,
        ...(typeof req.maxTokens === 'number' ? { maxTokens: req.maxTokens } : {}),
        ...(typeof req.temperature === 'number' ? { temperature: req.temperature } : {}),
        onProgress: report,
      }).then(
        (text) => {
          try {
            port.postMessage({ id, type: 'done', text });
          } catch {
            /* port gone */
          }
        },
        (err: unknown) => {
          const message =
            err instanceof TransformersEngineError ? err.message : errorMessage(err);
          try {
            port.postMessage({ id, type: 'error', message });
          } catch {
            /* port gone */
          }
        },
      );
    });
  });
}

main();
