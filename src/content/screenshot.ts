/**
 * AI Website Modifier — screenshot helper (content-script side).
 *
 * Content scripts cannot capture pixels directly, so this module asks the
 * background service worker (tabs.captureVisibleTab) and validates the
 * returned data URL. Never throws: failures come back as { ok: false }.
 */

import { BackgroundUnreachableError, sendToBackground } from './messages.js';

export interface ScreenshotOptions {
  format?: 'png' | 'jpeg';
  quality?: number;
  timeoutMs?: number;
}

export type ScreenshotResult =
  | { ok: true; dataUrl: string; format: 'png' | 'jpeg' }
  | { ok: false; reason: string };

const DATA_URL_RE = /^data:image\/(png|jpeg);base64,/;

/** Accept a bare data URL or common response envelopes ({dataUrl}, {value}, {screenshot}). */
function extractDataUrl(response: unknown): string | null {
  if (typeof response === 'string') {
    return DATA_URL_RE.test(response) ? response : null;
  }
  if (typeof response === 'object' && response !== null) {
    const record = response as Record<string, unknown>;
    for (const key of ['dataUrl', 'value', 'screenshot']) {
      const found = extractDataUrl(record[key]);
      if (found) return found;
    }
  }
  return null;
}

export async function requestScreenshot(options: ScreenshotOptions = {}): Promise<ScreenshotResult> {
  const { format = 'png', quality = 92, timeoutMs = 15000 } = options;
  let response: unknown;
  try {
    response = await sendToBackground<unknown>({ type: 'AWM_CAPTURE_SCREENSHOT', format, quality }, timeoutMs);
  } catch (err) {
    if (err instanceof BackgroundUnreachableError) return { ok: false, reason: err.message };
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  const dataUrl = extractDataUrl(response);
  if (!dataUrl) return { ok: false, reason: 'Background returned no screenshot data.' };
  return { ok: true, dataUrl, format };
}
