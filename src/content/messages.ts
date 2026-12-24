/**
 * AI Website Modifier — content-script message protocol.
 *
 * Typed envelopes for content <-> background communication plus tiny
 * runtime helpers that work with both `chrome` (Chrome MV3) and `browser`
 * (Firefox) namespaces without requiring @types/chrome.
 *
 * No dependency on background or storage modules: this file must stay
 * importable from any content-script module.
 */

export interface PickedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Serializable description of a picked element (no live DOM refs). */
export interface PickedElementPayload {
  /** Unique selector for this exact element (`>>` pierces open shadow roots). */
  selector: string;
  /** Generalized site-wide variant of the selector. */
  generalized: string;
  /** True when the selector crosses a shadow boundary. */
  piercesShadow: boolean;
  tag: string;
  classes: string[];
  attributes: Record<string, string>;
  text?: string;
  rect: PickedRect;
  url: string;
}

export interface ProbeOutcomePayload {
  selector: string;
  status: 'ok' | 'missing' | 'ambiguous';
  matchCount: number;
}

/** Messages the content script sends to the background service worker. */
export type AwmOutbound =
  | { type: 'AWM_CAPTURE_SCREENSHOT'; format: 'png' | 'jpeg'; quality: number }
  | { type: 'AWM_PICKED'; result: PickedElementPayload }
  | { type: 'AWM_PICK_CANCELLED'; url: string }
  | { type: 'AWM_HEAL_REPORT'; url: string; outcomes: ProbeOutcomePayload[] }
  | { type: 'AWM_CONTENT_ERROR'; where: string; message: string };

/** Messages the content script receives (background/popup -> content). */
export interface InboundMessage {
  type: string;
  [key: string]: unknown;
}

export type InboundHandler = (message: InboundMessage) => unknown | Promise<unknown>;

export class BackgroundUnreachableError extends Error {
  constructor(message = 'Background service worker is unreachable.') {
    super(message);
    this.name = 'BackgroundUnreachableError';
  }
}

type SendMessageFn = (message: unknown, callback?: (response: unknown) => void) => unknown;

interface RuntimeApi {
  sendMessage?: SendMessageFn;
  onMessage?: {
    addListener: (
      fn: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | undefined,
    ) => void;
  };
  lastError?: { message?: string };
}

function runtimeApi(): RuntimeApi | null {
  const scope = globalThis as unknown as {
    chrome?: { runtime?: RuntimeApi };
    browser?: { runtime?: RuntimeApi };
  };
  return scope.chrome?.runtime ?? scope.browser?.runtime ?? null;
}

function lastErrorText(): string | null {
  try {
    const scope = globalThis as unknown as { chrome?: { runtime?: { lastError?: { message?: string } } } };
    return scope.chrome?.runtime?.lastError?.message ?? null;
  } catch {
    return null;
  }
}

/**
 * Send a message to the background worker and await its response.
 * Uses the callback form with a promise fallback so the same code works
 * in Chrome MV3, Firefox `browser.*`, and Firefox `chrome.*` runtimes.
 * Besides the typed content-script messages, relay callers (the dashboard
 * bridge) may pass any `{ type, ...payload }` background request.
 */
export function sendToBackground<T = unknown>(
  message: AwmOutbound | ({ type: string } & Record<string, unknown>),
  timeoutMs = 15000,
): Promise<T> {
  const runtime = runtimeApi();
  const sender = runtime?.sendMessage;
  if (!runtime || typeof sender !== 'function') {
    return Promise.reject(new BackgroundUnreachableError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(
        new BackgroundUnreachableError(`Timed out after ${timeoutMs}ms waiting for background (${message.type}).`),
      );
    }, timeoutMs);
    const done = (value: unknown): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value as T);
    };
    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      reject(err instanceof Error ? err : new BackgroundUnreachableError(String(err)));
    };
    try {
      const maybePromise: unknown = sender(message, (response: unknown) => {
        const errText = lastErrorText();
        if (errText) fail(new BackgroundUnreachableError(errText));
        else done(response);
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
        (maybePromise as Promise<unknown>).then(done, fail);
      }
    } catch (err) {
      fail(err);
    }
  });
}

/** Register a background/popup -> content command handler. No-op when no runtime exists. */
export function onMessage(handler: InboundHandler): void {
  const listener = runtimeApi()?.onMessage;
  if (!listener || typeof listener.addListener !== 'function') return;
  listener.addListener((message: unknown, _sender: unknown, sendResponse: (response: unknown) => void) => {
    const inbound = (message ?? {}) as InboundMessage;
    if (typeof inbound.type !== 'string') return undefined;
    let result: unknown;
    try {
      result = handler(inbound);
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return undefined;
    }
    if (result instanceof Promise) {
      result.then(
        (value) => sendResponse({ ok: true, value }),
        (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
      return true;
    }
    sendResponse({ ok: true, value: result });
    return undefined;
  });
}

/** Report a content-script failure to the background worker (best effort). */
export function reportContentError(where: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  sendToBackground({ type: 'AWM_CONTENT_ERROR', where, message }, 5000).catch(() => undefined);
}
