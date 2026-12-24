/**
 * AI Website Modifier — AI visual ad detection.
 *
 * Second ad-blocking pass: the model looks at a page screenshot plus a
 * list of suspicious element selectors and replies with JSON listing the
 * ones that are actually ads. Cloud models see the screenshot; on-device
 * models only see the candidate text (screenshots never leave the browser
 * without explicit consent — see the service-worker privacy gate).
 */

import type { ResolvedFeatureModel } from '../shared/featureModels.js';
import { scoreVisionCandidates } from '../adblock/detector.js';
import { generateLocal } from './localModels.js';
import { generateWithProvider } from './providers.js';
import type { ChatMessage, ProviderRef } from './providers.js';
import { extractJsonCandidate } from './jsonRepair.js';

export interface VisionCandidate {
  selector: string;
  text?: string;
}

export interface VisionCandidateRich extends VisionCandidate {
  screenDistance?: number;
  fixed?: boolean;
  height?: number;
}

/** Viewport-aware ranking (single home: ../adblock/detector.js). */
export function sortCandidatesForVision<T extends VisionCandidateRich>(
  items: ReadonlyArray<T>,
): T[] {
  return scoreVisionCandidates(items);
}

export interface VisionHit {
  selector: string;
  confidence: number;
}

export interface AdVisionInput {
  screenshotDataUrl?: string;
  /** Full-page sweep tiles (cloud only); falls back to screenshotDataUrl. */
  screenshots?: string[];
  candidates: VisionCandidate[];
  engine: ResolvedFeatureModel;
  /** Cloud provider preference order for auto fallback (unused when pinned). */
  apiKeyProviderOrder?: string[];
  minConfidence?: number;
}

/**
 * Build the vision prompt: screenshot + candidate list in, JSON-only
 * selector verdicts out.
 */
export function buildVisionPrompt(
  candidates: ReadonlyArray<VisionCandidate | VisionCandidateRich>,
  tileCount = 1,
): string {
  const lines = candidates
    .map((c) => {
      const rich = c as VisionCandidateRich;
      const dist =
        typeof rich.screenDistance === 'number'
          ? ` (~${rich.screenDistance.toFixed(1)} screens below the top)`
          : '';
      return `- ${c.selector}${c.text ? ` — "${c.text.slice(0, 120)}"` : ''}${dist}`;
    })
    .join('\n');
  const tiles =
    tileCount > 1
      ? `The screenshots show the page top-to-bottom in ${tileCount} screen tiles. `
      : '';
  return (
    `You are an ad detector. ${tiles}Look at the attached page screenshot and the candidate element list below. ` +
    `Reply with ONLY JSON, no other text: {"ads":[{"selector":"...","confidence":0.0}]}\n\n` +
    `Rules:\n` +
    `- Only list true ads, promotions, sponsored content, popups, and overlays pushing a product or signup.\n` +
    `- Never list navigation, search, login, checkout, video players, media players, article content, or comments.\n` +
    `- confidence is 0.0-1.0: 0.9+ certain ad, 0.75+ likely ad, 0.6+ suspicious, below 0.6 omit.\n` +
    `- Use each selector exactly as given.\n\n` +
    `Candidates:\n${lines || '(none)'}`
  );
}

function isVisionHitRecord(v: unknown): v is { selector: unknown; confidence: unknown } {
  return typeof v === 'object' && v !== null;
}

/**
 * Tolerant parse of the model's vision reply. Garbage in -> [] out.
 */
export function parseVisionResult(text: string, minConfidence: number): VisionHit[] {
  let parsed: unknown;
  try {
    const { candidate } = extractJsonCandidate(text);
    parsed = JSON.parse(candidate);
  } catch {
    return [];
  }
  const root = parsed as Record<string, unknown>;
  const raw = Array.isArray(root) ? root : root['ads'];
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: VisionHit[] = [];
  for (const item of raw) {
    if (!isVisionHitRecord(item)) continue;
    const { selector, confidence } = item;
    if (typeof selector !== 'string') continue;
    const sel = selector.trim();
    if (!sel || sel.length > 300) continue;
    if (typeof confidence !== 'number' || !Number.isFinite(confidence)) continue;
    if (confidence < minConfidence) continue;
    if (seen.has(sel)) continue;
    seen.add(sel);
    out.push({ selector: sel, confidence });
  }
  out.sort((a, b) => b.confidence - a.confidence);
  return out.slice(0, 20);
}

/**
 * Run the vision pass. Cloud: screenshot + prompt via the pinned provider.
 * Local (and inherit/auto): prompt text only via the on-device model —
 * the screenshot is never sent anywhere.
 */
export async function runAdVision(input: AdVisionInput): Promise<VisionHit[]> {
  const minConfidence = input.minConfidence ?? 0.75;
  const tiles = Array.isArray(input.screenshots) ? input.screenshots.filter((s) => typeof s === 'string' && s) : [];
  const prompt = buildVisionPrompt(input.candidates, tiles.length > 0 ? tiles.length : 1);
  if (input.engine.mode === 'cloud' && input.engine.providerId) {
    const images = tiles.length > 0 ? tiles : input.screenshotDataUrl ? [input.screenshotDataUrl] : [];
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: 'You are an ad detector. Reply with ONLY JSON, no other text.',
      },
      {
        role: 'user',
        content: prompt,
        ...(images.length > 0 ? { images } : {}),
      },
    ];
    const res = await generateWithProvider(input.engine.providerId as ProviderRef, messages, {
      ...(input.engine.model ? { model: input.engine.model } : {}),
      maxTokens: 800,
      temperature: 0.1,
    });
    return parseVisionResult(res.text, minConfidence);
  }
  if (input.engine.mode === 'local' || input.engine.mode === 'auto') {
    const local = await generateLocal(prompt, {
      ...(input.engine.localModelId ? { modelId: input.engine.localModelId } : {}),
      maxTokens: 800,
      temperature: 0.1,
    });
    return parseVisionResult(local.text, minConfidence);
  }
  throw new Error('local vision unsupported: no on-device model resolved for this feature');
}
