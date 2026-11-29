/**
 * AI Website Modifier — unified fix pipeline.
 *
 * One entry point, `generateFix({ prompt, domSnapshot, screenshotBase64,
 * targetSelector, site })`, routing across every backend:
 *
 *   1. Local-first ($0, offline-capable): Chrome built-in Nano, WebLLM, or
 *      Transformers.js via localModels.generateLocal.
 *   2. Offline fallback chain: when local output is weak or the local backend
 *      fails, auto-switch to cloud BYOK (keys from on-device storage, never
 *      sent to our servers) — or, when cloud is unavailable, return the
 *      best-effort local result with a `fallbackOffer` describing the BYOK
 *      switch.
 *   3. Safety gates on every path: JSON repair → CSS sanitizer →
 *      don't-break-the-site checker (with autofix).
 *
 * MV3-safe: plain fetch, no remote code execution, no eval.
 */

import {
  generateAuto,
  listConfiguredProviders,
  PROVIDER_IDS,
  PROVIDER_LABELS,
  PROVIDER_META,
  ProviderError,
} from './providers';
import type { ChatMessage } from './providers';
import { checkOnline, generateLocal, getModelInfo } from './localModels';
import { buildRestylePrompt } from './promptBuilder';
import type { PageSnapshot } from './promptBuilder';
import { sanitizeCSS } from './cssSafety';
import { checkAndFix } from './siteSafety';
import { buildSystemPrompt } from './systemPrompt';
import { parseFixJson, parseLocalFix } from './jsonRepair';
import type { ParsedFix } from './jsonRepair';
import type {
  AiProviderId,
  ByokFallbackOffer,
  CloudProviderId,
  FixMode,
  FixStage,
  GenerateFixInput,
  GenerateFixOptions,
  GenerateFixResult,
} from './types';

export type FixErrorCode =
  | 'BAD_INPUT'
  | 'ABORTED'
  | 'LOCAL_FAILED'
  | 'CLOUD_FAILED'
  | 'PARSE_FAILED'
  | 'NO_PROVIDER';

export class FixError extends Error {
  readonly code: FixErrorCode;
  readonly fallbackOffer?: ByokFallbackOffer;
  constructor(message: string, code: FixErrorCode, fallbackOffer?: ByokFallbackOffer) {
    super(message);
    this.name = 'FixError';
    this.code = code;
    if (fallbackOffer) this.fallbackOffer = fallbackOffer;
  }
}

export const DEFAULT_CLOUD_ORDER: CloudProviderId[] = ['openai', 'anthropic', 'gemini'];

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new FixError('generateFix aborted.', 'ABORTED');
}

/* ------------------------------------------------------------------ */
/* Input normalization                                                   */
/* ------------------------------------------------------------------ */

/**
 * Normalize a screenshot to a data: URL. Accepts data: URLs (passed
 * through) and bare base64 (wrapped as PNG). Returns undefined for blank
 * or invalid input so callers simply proceed without vision.
 */
export function normalizeScreenshotToDataUrl(screenshotBase64?: string): string | undefined {
  if (!screenshotBase64) return undefined;
  const s = screenshotBase64.trim();
  if (!s) return undefined;
  if (/^data:image\/[a-zA-Z0-9.+-]+;base64,/.test(s)) return s;
  const compact = s.replace(/\s+/g, '');
  if (compact.length < 64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return undefined;
  return `data:image/png;base64,${compact}`;
}

export interface NormalizedSnapshot {
  snapshot: PageSnapshot;
  /** Present only when domSnapshot was raw text (no cleaner ran). */
  rawText?: string;
}

export function normalizeSnapshot(
  dom: PageSnapshot | string,
  site?: string,
): NormalizedSnapshot {
  if (typeof dom === 'string') {
    const host = (site ?? '').trim() || 'page';
    const raw = dom.trim();
    return {
      snapshot: { url: host, title: host, viewport: { width: 0, height: 0 }, elements: [] },
      ...(raw ? { rawText: raw.slice(0, 20000) } : {}),
    };
  }
  if (!dom || !Array.isArray(dom.elements)) {
    throw new FixError('generateFix: "domSnapshot" must be a PageSnapshot or raw text.', 'BAD_INPUT');
  }
  return { snapshot: dom };
}

/** Hard constraints derived from the picked selector + site scope. */
export function buildFixConstraints(input: {
  targetSelector?: string;
  site?: string;
}): string[] {
  const out: string[] = [];
  const target = input.targetSelector?.trim();
  if (target) {
    out.push(
      `Focus the restyle on "${target}" and its close context; do not restyle unrelated regions.`,
    );
  }
  const site = input.site?.trim();
  if (site) {
    out.push(
      `Generalize selectors so the fix works site-wide across "${site}" (all pages sharing this layout), not just one URL.`,
    );
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Safety finalizer                                                      */
/* ------------------------------------------------------------------ */

export interface FinalizeMeta {
  source: AiProviderId;
  model: string;
  weakLocal: boolean;
  weakReasons: string[];
  repairs: string[];
  fallbackOffer?: ByokFallbackOffer;
  onStage?: (stage: FixStage) => void;
}

/**
 * Run the safety gates over raw model output: CSS sanitizer, then the
 * don't-break-the-site checker (autofix + dangerous-JS blocking). Shared by
 * the local and cloud paths so every fix is gated identically.
 */
export function finalizeFix(
  cssRaw: string,
  jsRaw: string | undefined,
  explanation: string,
  modelFlags: string[],
  presentSelectors: string[],
  meta: FinalizeMeta,
): GenerateFixResult {
  meta.onStage?.('safety');
  const warnings: string[] = [];
  for (const repair of meta.repairs) warnings.push(`[REPAIR] ${repair}.`);
  const riskFlags: string[] = [...modelFlags];

  const sanitized = sanitizeCSS(cssRaw);
  for (const w of sanitized.warnings) {
    if (w.severity === 'info') warnings.push(`[CSS:INFO] ${w.reason}`);
    else riskFlags.push(`[CSS:${w.severity.toUpperCase()}] ${w.reason}`);
  }
  let css = sanitized.css;
  let blocked = false;
  if (!sanitized.ok) {
    blocked = true;
    css = '';
    riskFlags.push(`[BLOCKED] ${sanitized.rejected ?? 'CSS rejected as malicious.'}`);
  }

  const gate = checkAndFix({ css, js: jsRaw ?? '', presentSelectors });
  for (const w of gate.report.warnings) {
    if (w.startsWith('[AUTOFIX]')) warnings.push(w);
    else riskFlags.push(w);
  }
  if (gate.blocked) blocked = true;
  if (!gate.fixedCss.trim() && !gate.fixedJs.trim()) {
    warnings.push('[EMPTY] Model returned no CSS or JS — nothing to apply.');
  }

  meta.onStage?.('done');
  return {
    css: gate.fixedCss,
    ...(gate.fixedJs.trim() ? { js: gate.fixedJs } : {}),
    explanation: explanation.trim() || 'No explanation provided by the model.',
    riskFlags,
    source: meta.source,
    model: meta.model,
    warnings,
    blocked,
    autofixApplied: gate.report.autofixApplied,
    weakLocal: meta.weakLocal,
    weakReasons: meta.weakReasons,
    ...(meta.fallbackOffer ? { fallbackOffer: meta.fallbackOffer } : {}),
    report: gate.report,
  };
}

/* ------------------------------------------------------------------ */
/* BYOK fallback offer                                                   */
/* ------------------------------------------------------------------ */

export async function buildFallbackOffer(
  reason: string,
  detail: string,
): Promise<ByokFallbackOffer> {
  const configured = await listConfiguredProviders();
  // Only keyed cloud providers are offered (local/keyless backends need no key).
  const keyed = PROVIDER_IDS.filter((p) => PROVIDER_META[p].needsKey);
  return {
    reason,
    detail,
    providersReady: keyed.filter((p) => configured.includes(p)),
    providersMissingKeys: keyed.filter((p) => !configured.includes(p)),
  };
}

export function describeOffer(offer: ByokFallbackOffer): string {
  if (offer.providersReady.length > 0) {
    const names = offer.providersReady.map((p) => PROVIDER_LABELS[p]).join(', ');
    return `Cloud is ready (${names}); retry with cloud fallback enabled.`;
  }
  const names = offer.providersMissingKeys.map((p) => PROVIDER_LABELS[p]).join(', ');
  return (
    `Add a BYOK API key for ${names} in settings to use cloud — ` +
    `keys stay on this device and are never sent to our servers.`
  );
}

/* ------------------------------------------------------------------ */
/* Cloud path                                                            */
/* ------------------------------------------------------------------ */

interface CloudFixArgs {
  messages: ChatMessage[];
  options: GenerateFixOptions;
  presentSelectors: string[];
  weakLocal: boolean;
  weakReasons: string[];
  switchedFrom?: string;
}

async function runCloudFix(args: CloudFixArgs): Promise<GenerateFixResult> {
  const { messages, options, presentSelectors } = args;
  throwIfAborted(options.signal);

  let text: string;
  let provider: CloudProviderId;
  let model: string;
  try {
    const res = await generateAuto(messages, {
      ...(options.preferredOrder ? { preferredOrder: options.preferredOrder } : {}),
      ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
      ...(typeof options.maxTokens === 'number' ? { maxTokens: options.maxTokens } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onToken ? { onToken: options.onToken } : {}),
    });
    text = res.text;
    provider = res.provider;
    model = res.model;
  } catch (err) {
    throwIfAborted(options.signal);
    if (err instanceof ProviderError && err.provider === 'none') {
      const offer = await buildFallbackOffer('No cloud provider keys configured.', err.message);
      throw new FixError(
        `No cloud provider API keys configured. ${describeOffer(offer)}`,
        'NO_PROVIDER',
        offer,
      );
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new FixError(`All cloud providers failed (${detail}).`, 'CLOUD_FAILED');
  }

  let parsed: ParsedFix;
  try {
    parsed = parseFixJson(text);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new FixError(
      `Cloud model (${PROVIDER_LABELS[provider]}) returned unparseable output: ${detail}`,
      'PARSE_FAILED',
    );
  }
  const repairs = args.switchedFrom
    ? [`switched to cloud after weak local output (${args.switchedFrom})`, ...parsed.repairs]
    : parsed.repairs;
  return finalizeFix(
    parsed.css,
    parsed.js,
    parsed.explanation,
    [...parsed.warnings, ...parsed.riskFlags],
    presentSelectors,
    {
      source: provider,
      model,
      weakLocal: args.weakLocal,
      weakReasons: args.weakReasons,
      repairs,
      onStage: options.onStage,
    },
  );
}

/**
 * For tiny local models (catalog quality <= 2), relax the strict-JSON
 * instruction: they reliably emit raw CSS but fumble strict JSON, and the
 * local parser (parseLocalFix) accepts raw CSS. Larger models and cloud
 * paths keep the strict contract untouched.
 */
export function maybeSimplifyForTinyModel(system: string, localModelId?: string): string {
  if (!localModelId) return system;
  const info = getModelInfo(localModelId);
  if (!info || info.quality > 2) return system;
  return (
    `${system}\n\nIMPORTANT FOR SMALL MODELS: if you cannot write valid JSON, ` +
    `output ONLY the raw CSS code with no JSON, no explanation, and no prose ` +
    `(a fenced block is fine).`
  );
}

/* ------------------------------------------------------------------ */
/* Unified entry point                                                   */
/* ------------------------------------------------------------------ */

/**
 * Generate a restyle fix for a page.
 *
 * - `mode: 'auto'` (default): local-first ($0, offline-capable); when local
 *   output is weak or the local backend fails, auto-switch to cloud BYOK
 *   when keys + connectivity exist, else return best-effort local output
 *   with a `fallbackOffer` describing the BYOK switch.
 * - `mode: 'local'`: on-device only; never touches the network for AI, but
 *   still attaches a `fallbackOffer` when weak.
 * - `mode: 'cloud'`: BYOK cloud only (keys from on-device storage).
 */
export async function generateFix(
  input: GenerateFixInput,
  options: GenerateFixOptions = {},
): Promise<GenerateFixResult> {
  if (!input || typeof input.prompt !== 'string' || !input.prompt.trim()) {
    throw new FixError('generateFix: "prompt" must be a non-empty string.', 'BAD_INPUT');
  }
  throwIfAborted(options.signal);

  const mode: FixMode = options.mode ?? 'auto';
  const cloudFallback = options.cloudFallback ?? true;
  const { snapshot, rawText } = normalizeSnapshot(input.domSnapshot, input.site);
  const instruction = rawText
    ? `${input.prompt.trim()}\n\nRAW DOM SNAPSHOT (no cleaner ran; infer selectors conservatively):\n${rawText}`
    : input.prompt.trim();
  const screenshotDataUrl = normalizeScreenshotToDataUrl(input.screenshotBase64);

  const built = buildRestylePrompt({
    instruction,
    snapshot,
    ...(screenshotDataUrl ? { screenshotDataUrl } : {}),
    constraints: buildFixConstraints({ targetSelector: input.targetSelector, site: input.site }),
  });
  // Swap in the strict site/target-scoped system prompt (same JSON contract).
  const system = buildSystemPrompt({ site: input.site, targetSelector: input.targetSelector });
  built.messages[0] = {
    role: 'system',
    content: maybeSimplifyForTinyModel(system, options.localModelId),
  };
  // Live-probed selectors (when the caller probed the page) beat snapshot
  // selectors for the don't-break-the-site gate; fall back otherwise.
  const presentSelectors =
    input.presentSelectors && input.presentSelectors.length > 0
      ? [...input.presentSelectors]
      : snapshot.elements.map((el) => el.selector);

  if (mode === 'cloud') {
    options.onStage?.('cloud');
    return runCloudFix({
      messages: built.messages,
      options,
      presentSelectors,
      weakLocal: false,
      weakReasons: [],
    });
  }

  // --- Local-first: $0 and offline-capable. ---
  options.onStage?.('local');
  try {
    const local = await generateLocal(`${system}\n\n${built.user}`, {
      ...(options.localModelId ? { modelId: options.localModelId } : {}),
      ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
      ...(typeof options.maxTokens === 'number' ? { maxTokens: options.maxTokens } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    });
    const source: AiProviderId = local.backend === 'chrome-nano' ? 'chrome-ai' : 'local';
    const weakReasons = [...local.weakReasons];
    let parsed: ParsedFix | undefined;
    try {
      // Local path accepts raw CSS too (tiny models fumble strict JSON).
      parsed = parseLocalFix(local.text);
    } catch (err) {
      weakReasons.push(`model output unparseable (${err instanceof Error ? err.message : String(err)})`);
    }

    if (!local.weakOutput && parsed) {
      return finalizeFix(
        parsed.css,
        parsed.js,
        parsed.explanation,
        [...parsed.warnings, ...parsed.riskFlags],
        presentSelectors,
        {
          source,
          model: local.modelId,
          weakLocal: false,
          weakReasons: [],
          repairs: parsed.repairs,
          onStage: options.onStage,
        },
      );
    }

    // Weak local output: offer / attempt the BYOK cloud switch.
    const offer = await buildFallbackOffer(
      'Local output failed the quality gate.',
      weakReasons.join(' ') || 'The on-device model produced unusable output.',
    );
    const canTryCloud =
      mode === 'auto' && cloudFallback && offer.providersReady.length > 0;
    const online = canTryCloud ? await checkOnline() : false;
    if (canTryCloud && online) {
      options.onStage?.('cloud');
      try {
        return await runCloudFix({
          messages: built.messages,
          options,
          presentSelectors,
          weakLocal: true,
          weakReasons,
          switchedFrom: local.modelId,
        });
      } catch (err) {
        // Cloud also failed but we have parseable local output: ship it.
        if (parsed && err instanceof FixError) {
          return finalizeFix(
            parsed.css,
            parsed.js,
            parsed.explanation,
            [...parsed.warnings, ...parsed.riskFlags],
            presentSelectors,
            {
              source,
              model: local.modelId,
              weakLocal: true,
              weakReasons,
              repairs: parsed.repairs,
              fallbackOffer: err.fallbackOffer ?? offer,
              onStage: options.onStage,
            },
          );
        }
        throw err;
      }
    }
    if (canTryCloud && !online) {
      offer.detail += ' Device appears offline — reconnect to use cloud.';
    }
    if (parsed) {
      return finalizeFix(
        parsed.css,
        parsed.js,
        parsed.explanation,
        [...parsed.warnings, ...parsed.riskFlags],
        presentSelectors,
        {
          source,
          model: local.modelId,
          weakLocal: true,
          weakReasons,
          repairs: parsed.repairs,
          fallbackOffer: offer,
          onStage: options.onStage,
        },
      );
    }
    throw new FixError(
      `Local model output was unusable (${weakReasons.join('; ') || 'unknown reason'}). ${describeOffer(offer)}`,
      'LOCAL_FAILED',
      offer,
    );
  } catch (err) {
    throwIfAborted(options.signal);
    if (err instanceof FixError) throw err;
    // Local backend failure (no backend / download / load error).
    const failure = err instanceof Error ? err.message : String(err);
    const offer = await buildFallbackOffer('Local model failed.', failure);
    const canTryCloud =
      mode === 'auto' && cloudFallback && offer.providersReady.length > 0;
    if (canTryCloud && (await checkOnline())) {
      options.onStage?.('cloud');
      return runCloudFix({
        messages: built.messages,
        options,
        presentSelectors,
        weakLocal: true,
        weakReasons: [failure],
        switchedFrom: options.localModelId ?? 'local',
      });
    }
    if (canTryCloud) offer.detail += ' Device appears offline — reconnect to use cloud.';
    throw new FixError(
      `Local model failed (${failure}). ${describeOffer(offer)}`,
      'LOCAL_FAILED',
      offer,
    );
  }
}
