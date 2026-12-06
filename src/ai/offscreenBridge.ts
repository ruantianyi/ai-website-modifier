/**
 * AI Website Modifier — offscreen bridge (service-worker side).
 *
 * The on-device engines (Transformers.js WASM, WebLLM GPU) cannot run in an
 * MV3 service worker (no URL.createObjectURL, 30s idle kills vs multi-minute
 * inference), so they live behind an offscreen document with full window
 * APIs. This module owns that document's lifecycle and relays one request
 * at a time over a long-lived port.
 *
 * No dependency on @types/chrome: minimal structural interfaces only.
 */

import type { DownloadProgress, ProgressCallback } from './localModels';

export const OFFSCREEN_PATH = 'ai-offscreen.html';
export const OFFSCREEN_PORT = 'awm-transformers';

interface OffscreenApi {
  hasDocument?: () => Promise<boolean>;
  createDocument?: (params: {
    url: string;
    reasons: string[];
    justification: string;
  }) => Promise<void>;
  closeDocument?: () => Promise<void>;
}

interface RuntimePort {
  postMessage: (msg: unknown) => void;
  disconnect: () => void;
  onMessage: { addListener: (cb: (msg: unknown) => void) => void };
  onDisconnect: { addListener: (cb: () => void) => void };
}

interface ChromeForBridge {
  offscreen?: OffscreenApi;
  runtime?: {
    getURL?: (path: string) => string;
    connect?: (info: { name: string }) => RuntimePort;
    lastError?: { message?: string };
  };
}

function chromeApi(): ChromeForBridge {
  const g = globalThis as unknown as { chrome?: ChromeForBridge };
  return g.chrome ?? {};
}

export class OffscreenBridgeError extends Error {
  readonly code: 'UNSUPPORTED' | 'SETUP_FAILED' | 'REMOTE_FAILED' | 'ABORTED' | 'DISCONNECTED' | 'TIMEOUT';
  constructor(
    message: string,
    code: 'UNSUPPORTED' | 'SETUP_FAILED' | 'REMOTE_FAILED' | 'ABORTED' | 'DISCONNECTED' | 'TIMEOUT',
  ) {
    super(message);
    this.name = 'OffscreenBridgeError';
    this.code = code;
  }
}

export interface RemoteGenerateArgs {
  modelId: string;
  task?: string;
  dtype?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  /** False forces greedy decoding (tiny models: determinism over variety). */
  doSample?: boolean;
  signal?: AbortSignal;
  onProgress?: ProgressCallback;
}

interface WireResponse {
  id?: unknown;
  type?: unknown;
  report?: DownloadProgress;
  text?: unknown;
  message?: unknown;
  code?: unknown;
}

/** Create the offscreen document on demand (idempotent). */
export async function ensureOffscreenDocument(): Promise<void> {
  const api = chromeApi();
  if (!api.offscreen?.createDocument || !api.runtime?.getURL) {
    throw new OffscreenBridgeError(
      'Offscreen documents are unavailable in this browser — on-device Transformers.js needs Chrome 109+.',
      'UNSUPPORTED',
    );
  }
  try {
    if (api.offscreen.hasDocument && (await api.offscreen.hasDocument())) return;
  } catch {
    /* probe failed — try creating anyway */
  }
  try {
    await api.offscreen.createDocument({
      url: api.runtime.getURL(OFFSCREEN_PATH),
      reasons: ['BLOBS'],
      justification:
        'Run the bundled on-device language models (Transformers.js + WebAssembly, WebLLM + WebGPU) for local restyle generation.',
    });
  } catch (err) {
    throw new OffscreenBridgeError(
      `Could not start the on-device AI document: ${err instanceof Error ? err.message : String(err)}`,
      'SETUP_FAILED',
    );
  }
}

/** Upper bound per request: just above the popup's 60-minute ceiling. */
export const BRIDGE_RUN_TIMEOUT_MS = 65 * 60 * 1000;

// One pipeline, one request at a time: chain onto the tail.
let tail: Promise<unknown> = Promise.resolve();

function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const started = tail.then(run);
  // The chain itself must never reject (a failure must not wedge later runs).
  tail = started.catch(() => undefined);
  return started;
}

/** Run one Transformers.js generation inside the offscreen document. */
export function runTransformersRemote(args: RemoteGenerateArgs): Promise<string> {
  return enqueue(() => runOnce('generate', args));
}

/** Run one WebLLM (GPU) generation inside the offscreen document. */
export function runWebLLMRemote(args: RemoteGenerateArgs & { system?: string }): Promise<string> {
  return enqueue(() => runOnce('webllm', args));
}

async function runOnce(
  kind: 'generate' | 'webllm',
  args: RemoteGenerateArgs & { system?: string },
): Promise<string> {
  if (args.signal?.aborted) {
    throw new OffscreenBridgeError('generateFix aborted.', 'ABORTED');
  }
  await ensureOffscreenDocument();
  const api = chromeApi();
  const connect = api.runtime?.connect;
  if (!connect) {
    throw new OffscreenBridgeError('runtime.connect is unavailable.', 'SETUP_FAILED');
  }
  const id = `tf-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const port = connect({ name: OFFSCREEN_PORT });
    const finish = (err?: OffscreenBridgeError, text?: string): void => {
      if (settled) return;
      settled = true;
      clearWatchdog();
      try {
        port.disconnect();
      } catch {
        /* already gone */
      }
      if (err) reject(err);
      else resolve(text ?? '');
    };
    // Keepalive note: multi-minute CPU inference produces no progress
    // traffic between weight-load and first token. The offscreen document
    // (which has no idle kill) posts an 'alive' message every 10s for the
    // whole run; each receipt counts as worker activity and holds this
    // worker alive. The timer deliberately lives offscreen — a suspended
    // worker freezes its own timers, so an SW-side ping would stop exactly
    // when it is needed. Unknown reply types ('alive') are ignored below.
    // Backstop: a run that never settles must reject (and disconnect its
    // port via finish) instead of wedging this request and, through the
    // tail, every later one. The ceiling sits above the popup's 60 minutes
    // so legitimate slow runs always finish first.
    const watchdog =
      typeof setTimeout === 'function'
        ? setTimeout(() => {
            finish(
              new OffscreenBridgeError(
                `On-device AI timed out after ${Math.round(BRIDGE_RUN_TIMEOUT_MS / 60000)} minutes.`,
                'TIMEOUT',
              ),
            );
          }, BRIDGE_RUN_TIMEOUT_MS)
        : undefined;
    const clearWatchdog = (): void => {
      if (watchdog !== undefined) {
        try {
          clearTimeout(watchdog);
        } catch {
          /* already fired */
        }
      }
    };
    const onAbort = (): void => {
      finish(new OffscreenBridgeError('generateFix aborted.', 'ABORTED'));
    };
    if (args.signal) {
      if (args.signal.aborted) {
        finish(new OffscreenBridgeError('generateFix aborted.', 'ABORTED'));
        return;
      }
      args.signal.addEventListener('abort', onAbort, { once: true });
    }
    port.onMessage.addListener((raw: unknown) => {
      const msg = raw as WireResponse;
      if (!msg || typeof msg !== 'object' || msg.id !== id) return;
      if (msg.type === 'progress' && msg.report) {
        try {
          args.onProgress?.(msg.report);
        } catch {
          /* caller progress must never break generation */
        }
        return;
      }
      if (msg.type === 'done') {
        finish(undefined, typeof msg.text === 'string' ? msg.text : String(msg.text ?? ''));
        return;
      }
      if (msg.type === 'error') {
        finish(
          new OffscreenBridgeError(
            typeof msg.message === 'string' ? msg.message : 'Offscreen generation failed.',
            'REMOTE_FAILED',
          ),
        );
      }
    });
    port.onDisconnect.addListener(() => {
      const detail = api.runtime?.lastError?.message;
      finish(
        new OffscreenBridgeError(
          `On-device AI document disconnected${detail ? `: ${detail}` : ''}.`,
          'DISCONNECTED',
        ),
      );
    });
    port.postMessage({
      id,
      kind,
      modelId: args.modelId,
      ...(typeof args.task === 'string' ? { task: args.task } : {}),
      ...(typeof args.dtype === 'string' ? { dtype: args.dtype } : {}),
      ...(typeof args.system === 'string' ? { system: args.system } : {}),
      prompt: args.prompt,
      ...(typeof args.maxTokens === 'number' ? { maxTokens: args.maxTokens } : {}),
      ...(typeof args.temperature === 'number' ? { temperature: args.temperature } : {}),
      ...(typeof args.doSample === 'boolean' ? { doSample: args.doSample } : {}),
    });
  });
}

/** Drop the offscreen pipeline (fire-and-forget; safe when unsupported). */
export async function unloadTransformersRemote(): Promise<void> {
  await unloadRemote('unload');
}

/** Drop the offscreen WebLLM engine (fire-and-forget; safe when unsupported). */
export async function unloadWebLLMRemote(): Promise<void> {
  await unloadRemote('unload-webllm');
}

async function unloadRemote(kind: string): Promise<void> {
  try {
    const api = chromeApi();
    if (!api.offscreen?.hasDocument || !(await api.offscreen.hasDocument())) return;
    const connect = api.runtime?.connect;
    if (!connect) return;
    const port = connect({ name: OFFSCREEN_PORT });
    port.postMessage({ id: `unload-${Date.now().toString(36)}`, kind });
    setTimeout(() => {
      try {
        port.disconnect();
      } catch {
        /* ignore */
      }
    }, 2000);
  } catch {
    /* best-effort only */
  }
}
