/**
 * AI Website Modifier — offscreen document entry.
 *
 * Hosts the on-device engines in a dedicated Web Worker (ai-worker.js) so
 * multi-minute inference never blocks this page — let alone the sibling
 * extension pages (popup, options) that share its renderer. This module only
 * relays: SW port <-> worker messages, plus the ?selftest diagnostic.
 */

import { OFFSCREEN_PORT } from './ai/offscreenBridge.js';
import { getModelInfo } from './ai/localModels.js';
import type { DownloadProgress } from './ai/localModels';

interface OffscreenPort {
  name?: string;
  postMessage: (msg: unknown) => void;
  onMessage: { addListener: (cb: (msg: unknown) => void) => void };
}

interface ChromeForOffscreen {
  runtime?: {
    onConnect?: { addListener: (cb: (port: OffscreenPort) => void) => void };
    getURL?: (path: string) => string;
  };
}

interface WireRequest {
  id?: unknown;
  kind?: unknown;
  modelId?: unknown;
  task?: unknown;
  dtype?: unknown;
  system?: unknown;
  prompt?: unknown;
  maxTokens?: unknown;
  temperature?: unknown;
  doSample?: unknown;
}

interface WireReply {
  id?: unknown;
  type?: unknown;
  report?: DownloadProgress;
  text?: unknown;
  message?: unknown;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function chromeApi(): NonNullable<ChromeForOffscreen['runtime']> {
  const api = (globalThis as unknown as { chrome?: ChromeForOffscreen }).chrome ?? {};
  if (!api.runtime) throw new Error('Extension runtime unavailable.');
  return api.runtime;
}

/* ------------------------------------------------------------------ */
/* Engine worker (singleton per offscreen document)                    */
/* ------------------------------------------------------------------ */

let worker: Worker | null = null;
let workerReady: Promise<void> | null = null;
const pending = new Map<
  string,
  {
    resolve: (text: string) => void;
    reject: (err: Error) => void;
    onProgress?: (r: DownloadProgress) => void;
  }
>();

function ensureWorker(): Promise<void> {
  if (workerReady) return workerReady;
  workerReady = (async () => {
    const runtime = chromeApi();
    if (typeof Worker === 'undefined' || !runtime.getURL) {
      throw new Error('Web Workers unavailable in this context.');
    }
    const w = new Worker(runtime.getURL('ai-worker.js'), { type: 'module' });
    worker = w;
    w.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as WireReply;
      if (!msg || typeof msg !== 'object' || typeof msg.id !== 'string') return;
      const p = pending.get(msg.id);
      if (!p) return;
      if (msg.type === 'progress' && msg.report) {
        try {
          p.onProgress?.(msg.report);
        } catch {
          /* caller progress must never break generation */
        }
        return;
      }
      pending.delete(msg.id);
      if (msg.type === 'done') p.resolve(typeof msg.text === 'string' ? msg.text : '');
      else p.reject(new Error(typeof msg.message === 'string' ? msg.message : 'Engine failed.'));
    };
    w.onerror = () => {
      for (const [id, p] of [...pending]) {
        pending.delete(id);
        p.reject(new Error('Engine worker crashed.'));
      }
      worker = null;
      workerReady = null;
    };
    // Pin the ORT WASM location (workers have no chrome.runtime.getURL).
    await new Promise<void>((resolve, reject) => {
      const id = `init-${Date.now().toString(36)}`;
      const timer = window.setTimeout(() => {
        if (pending.delete(id)) reject(new Error('Engine worker init timed out.'));
      }, 60000);
      pending.set(id, {
        resolve: () => {
          window.clearTimeout(timer);
          resolve();
        },
        reject: (e) => {
          window.clearTimeout(timer);
          reject(e);
        },
      });
      w.postMessage({
        id,
        kind: 'init',
        wasmMjs: runtime.getURL?.('ort/ort-wasm-simd-threaded.asyncify.mjs'),
        wasmWasm: runtime.getURL?.('ort/ort-wasm-simd-threaded.asyncify.wasm'),
      });
    });
  })().catch((err: unknown) => {
    workerReady = null;
    worker = null;
    throw err;
  });
  return workerReady;
}

function runEngineRemote(args: {
  engine: 'transformers' | 'webllm';
  modelId: string;
  task?: string;
  dtype?: string;
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  doSample?: boolean;
  signal?: AbortSignal;
  onProgress?: (r: DownloadProgress) => void;
}): Promise<string> {
  return ensureWorker().then(
    () =>
      new Promise<string>((resolve, reject) => {
        const w = worker;
        if (!w) {
          reject(new Error('Engine worker unavailable.'));
          return;
        }
        const id = `gen-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
        if (args.signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const onAbort = (): void => {
          pending.delete(id);
          try {
            w.postMessage({ id, kind: 'cancel' });
          } catch {
            /* gone */
          }
          reject(new DOMException('Aborted', 'AbortError'));
        };
        args.signal?.addEventListener('abort', onAbort, { once: true });
        pending.set(id, {
          resolve: (text) => {
            args.signal?.removeEventListener('abort', onAbort);
            resolve(text);
          },
          reject: (err) => {
            args.signal?.removeEventListener('abort', onAbort);
            reject(err);
          },
          ...(args.onProgress ? { onProgress: args.onProgress } : {}),
        });
        w.postMessage({
          id,
          kind: 'generate',
          engine: args.engine,
          modelId: args.modelId,
          ...(typeof args.task === 'string' ? { task: args.task } : {}),
          ...(typeof args.dtype === 'string' ? { dtype: args.dtype } : {}),
          ...(typeof args.system === 'string' ? { system: args.system } : {}),
          prompt: args.prompt,
          ...(typeof args.maxTokens === 'number' ? { maxTokens: args.maxTokens } : {}),
          ...(typeof args.temperature === 'number' ? { temperature: args.temperature } : {}),
          ...(typeof args.doSample === 'boolean' ? { doSample: args.doSample } : {}),
        });
      }),
  );
}

function unloadEngineRemote(engine: 'transformers' | 'webllm'): void {
  const w = worker;
  if (!w) return;
  try {
    w.postMessage({
      id: `unload-${Date.now().toString(36)}`,
      kind: engine === 'webllm' ? 'unload-webllm' : 'unload',
    });
  } catch {
    /* gone */
  }
}

/* ------------------------------------------------------------------ */
/* Self-test (?selftest=1)                                             */
/* ------------------------------------------------------------------ */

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
  const engineParam = params.get('engine') || catalog?.backend || 'transformers';
  const engineKind = engineParam === 'webllm' ? 'webllm' : 'transformers';
  const task = params.get('task') || catalog?.task || 'text-generation';
  const dtype = params.get('dtype') || catalog?.dtype || 'q4';
  const prompt = params.get('prompt') || 'Say hello in CSS.';
  const maxTokens = Number(params.get('maxTokens') || '128');
  const doSampleParam = params.get('doSample');
  const doSample = doSampleParam === null ? undefined : doSampleParam !== '0';
  const started = Date.now();
  const done = (ok: boolean, text: string): void => {
    document.title = ok ? 'SELFTEST-OK' : 'SELFTEST-FAIL';
    const el = document.createElement('pre');
    el.id = 'selftest-result';
    el.textContent = JSON.stringify({
      ok,
      modelId,
      backend: engineKind,
      ms: Date.now() - started,
      text,
    });
    document.body.appendChild(el);
  };
  document.title = 'SELFTEST-RUNNING';
  void runEngineRemote({
    engine: engineKind,
    modelId,
    task,
    dtype,
    prompt,
    maxTokens: Number.isFinite(maxTokens) ? maxTokens : 128,
    temperature: 0.2,
    ...(doSample === undefined ? {} : { doSample }),
  }).then(
    (text) => done(true, text),
    (err: unknown) => done(false, errorMessage(err)),
  );
  return true;
}

/* ------------------------------------------------------------------ */
/* SW relay                                                            */
/* ------------------------------------------------------------------ */

function main(): void {
  if (maybeSelfTest()) return;
  const api = (globalThis as unknown as { chrome?: ChromeForOffscreen }).chrome ?? {};
  api.runtime?.onConnect?.addListener((port: OffscreenPort) => {
    if (port.name !== OFFSCREEN_PORT) return;
    port.onMessage.addListener((raw: unknown) => {
      const req = raw as WireRequest;
      if (!req || typeof req !== 'object' || typeof req.id !== 'string') return;
      const id = req.id;
      if (req.kind === 'unload') {
        unloadEngineRemote('transformers');
        return;
      }
      if (req.kind === 'unload-webllm') {
        unloadEngineRemote('webllm');
        return;
      }
      if (req.kind !== 'generate' && req.kind !== 'webllm') return;
      if (typeof req.modelId !== 'string' || !req.modelId || typeof req.prompt !== 'string') {
        port.postMessage({ id, type: 'error', message: 'Bad offscreen generate request.' });
        return;
      }
      const report = (r: DownloadProgress): void => {
        try {
          port.postMessage({ id, type: 'progress', report: r });
        } catch {
          /* port gone — generation continues; result is dropped */
        }
      };
      // Offscreen-initiated keepalive: this page has no idle kill, but the
      // SW dies after ~30s without an event — orphaning the request and
      // closing the caller's channel mid-inference. A lightweight 'alive'
      // every 10s counts as SW activity for the whole run. The SW-side
      // bridge ignores unknown reply types by design, so nothing else
      // changes. Originating here (not on an SW timer) matters: a suspended
      // worker freezes its own timers, but this page is never suspended.
      const aliveTimer = window.setInterval(() => {
        try {
          port.postMessage({ id, type: 'alive' });
        } catch {
          /* port gone — runEngineRemote settles below regardless */
        }
      }, 10000);
      const stopAlive = (): void => {
        window.clearInterval(aliveTimer);
      };
      const engine = req.kind === 'webllm' ? 'webllm' : 'transformers';
      void runEngineRemote({
        engine,
        modelId: req.modelId,
        ...(typeof req.task === 'string' ? { task: req.task } : {}),
        ...(typeof req.dtype === 'string' ? { dtype: req.dtype } : {}),
        ...(typeof req.system === 'string' ? { system: req.system } : {}),
        prompt: req.prompt,
        ...(typeof req.maxTokens === 'number' ? { maxTokens: req.maxTokens } : {}),
        ...(typeof req.temperature === 'number' ? { temperature: req.temperature } : {}),
        ...(typeof req.doSample === 'boolean' ? { doSample: req.doSample } : {}),
        onProgress: report,
      }).then(
        (text) => {
          stopAlive();
          try {
            port.postMessage({ id, type: 'done', text });
          } catch {
            /* port gone */
          }
        },
        (err: unknown) => {
          stopAlive();
          try {
            port.postMessage({ id, type: 'error', message: errorMessage(err) });
          } catch {
            /* port gone */
          }
        },
      );
    });
  });
}

main();
