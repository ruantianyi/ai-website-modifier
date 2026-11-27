/**
 * AI Website Modifier — unified AI layer types.
 *
 * Single contract for the "generate a fix" pipeline: one input shape in, one
 * result shape out, no matter which backend produced it (cloud BYOK, local
 * on-device model, or Chrome built-in AI).
 */

import type { DownloadProgress } from './localModels';
import type { PageSnapshot } from './promptBuilder';
import type { ProviderId } from './providers';
import type { RiskReport } from './siteSafety';

/**
 * Cloud providers. Keys are BYOK, stored on-device, never sent to our
 * servers. Aliased to the universal provider id so the pipeline routes to
 * every supported backend (OpenAI-compatible APIs, Anthropic, Gemini,
 * Cohere, Azure, Ollama, LM Studio, custom endpoints).
 */
export type CloudProviderId = ProviderId;

/** Every backend the unified pipeline can route to. */
export type AiProviderId = CloudProviderId | 'local' | 'chrome-ai';

/** Routing mode for generateFix. 'auto' = local-first ($0), cloud fallback. */
export type FixMode = 'auto' | 'local' | 'cloud';

export interface GenerateFixInput {
  /** User instruction, e.g. "make the header dark and sticky". */
  prompt: string;
  /** Cleaned DOM snapshot, or raw snapshot text when no cleaner ran. */
  domSnapshot: PageSnapshot | string;
  /** Screenshot as raw base64 or a data: URL (vision-capable backends). */
  screenshotBase64?: string;
  /** Selector the user picked; the fix must focus on it. */
  targetSelector?: string;
  /** Canonical site key (e.g. "example.com") for site-wide generalization. */
  site?: string;
  /**
   * Selectors known to exist on the page (e.g. from a live probe). Used by
   * the don't-break-the-site gate; defaults to the snapshot's selectors.
   */
  presentSelectors?: string[];
}

export type FixStage = 'local' | 'cloud' | 'safety' | 'done';

export interface GenerateFixOptions {
  mode?: FixMode;
  /** Cloud preference order (BYOK keys required). */
  preferredOrder?: CloudProviderId[];
  /** Local model id from the registry (see modelRegistry.ts). */
  localModelId?: string;
  /** Auto-switch to cloud BYOK when local output is weak. Default true. */
  cloudFallback?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Streaming token callback (cloud providers). */
  onToken?: (token: string) => void;
  /** Local model download/load progress. */
  onProgress?: (p: DownloadProgress) => void;
  /** Pipeline stage transitions (for spinners / progress UI). */
  onStage?: (stage: FixStage) => void;
}

/** Attached when local output was weak/failed and no cloud call was made. */
export interface ByokFallbackOffer {
  reason: string;
  detail: string;
  providersReady: CloudProviderId[];
  providersMissingKeys: CloudProviderId[];
}

export interface GenerateFixResult {
  /** Safety-checked CSS, autofixed when possible. Never malicious. */
  css: string;
  /** Safety-checked JS snippet, or undefined when none was needed/blocked. */
  js?: string;
  explanation: string;
  /** Risk notes (model warnings + CSS safety + don't-break-site findings). */
  riskFlags: string[];
  /** Backend that produced this fix. */
  source: AiProviderId;
  /** Model id / name that produced this fix. */
  model: string;
  /** Non-risk notes (repairs applied, autofixes, fallbacks used). */
  warnings: string[];
  /** True when dangerous JS was neutralized or CSS was rejected. */
  blocked: boolean;
  autofixApplied: boolean;
  /** True when the local attempt failed the quality gate. */
  weakLocal: boolean;
  weakReasons: string[];
  fallbackOffer?: ByokFallbackOffer;
  report: RiskReport;
}
