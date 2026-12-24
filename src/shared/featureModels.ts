/**
 * AI Website Modifier — per-feature model resolution (pure, no I/O).
 *
 * Each AI-backed feature (auto-heal, AI visual ad detection, auto browse)
 * can inherit the global chat/default model, pin an API provider, or pin an
 * on-device model. This module resolves a stored choice to concrete
 * generation options without touching storage or network.
 */

import type { FeatureModelChoice, ReStyleSettings } from './settings.js';

export type FeatureKey = 'heal' | 'adVision' | 'autoBrowse';

export interface ResolvedFeatureModel {
  mode: 'auto' | 'cloud' | 'local';
  providerId?: string;
  model?: string;
  localModelId?: string;
}

/**
 * Resolve a feature's model choice to concrete generation options.
 * inherit -> global aiModel.mode, no overrides. cloud -> pinned provider
 * (defaulting to the global preferredOrder head) + optional model.
 * local -> pinned on-device model (defaulting to the global localModelId).
 */
export function resolveFeatureModel(
  settings: ReStyleSettings,
  feature: FeatureKey,
): ResolvedFeatureModel {
  const choice: FeatureModelChoice = settings.featureModels?.[feature] ?? { kind: 'inherit' };
  if (choice.kind === 'cloud') {
    const providerId = choice.providerId ?? settings.aiModel.preferredOrder[0];
    const out: ResolvedFeatureModel = { mode: 'cloud' };
    if (providerId) out.providerId = providerId;
    if (choice.model) out.model = choice.model;
    return out;
  }
  if (choice.kind === 'local') {
    const out: ResolvedFeatureModel = { mode: 'local' };
    const localModelId = choice.localModelId ?? settings.aiModel.localModelId;
    if (localModelId) out.localModelId = localModelId;
    return out;
  }
  const mode = settings.aiModel.mode;
  return { mode: mode === 'cloud' || mode === 'local' ? mode : 'auto' };
}

/**
 * True when running this feature may send page data to a cloud provider:
 * resolved mode is 'cloud', or mode 'auto' with an explicit cloud choice
 * (auto + cloud choice prefers cloud with fallback).
 */
export function featureUsesCloud(settings: ReStyleSettings, feature: FeatureKey): boolean {
  const choice: FeatureModelChoice = settings.featureModels?.[feature] ?? { kind: 'inherit' };
  const resolved = resolveFeatureModel(settings, feature);
  if (resolved.mode === 'cloud') return true;
  if (resolved.mode === 'auto' && choice.kind === 'cloud') return true;
  return false;
}

/** 30-day online-consent window (matches the settings re-prompt copy). */
export const CONSENT_TTL_MS = 30 * 24 * 3600 * 1000;

/**
 * True when online-screenshot consent was given and is still fresh:
 * consentOnline plus a consentAt timestamp less than 30 days old.
 */
export function consentValid(
  aiVision: { consentOnline?: boolean; consentAt?: number },
  now: number = Date.now(),
): boolean {
  return (
    aiVision.consentOnline === true &&
    typeof aiVision.consentAt === 'number' &&
    Number.isFinite(aiVision.consentAt) &&
    now - aiVision.consentAt >= 0 &&
    now - aiVision.consentAt < CONSENT_TTL_MS
  );
}

/** Short human label for the model a feature will use. */
export function featureModelLabel(settings: ReStyleSettings, feature: FeatureKey): string {
  const choice: FeatureModelChoice = settings.featureModels?.[feature] ?? { kind: 'inherit' };
  if (choice.kind === 'cloud') {
    const providerId = choice.providerId ?? settings.aiModel.preferredOrder[0] ?? 'cloud';
    return `${providerId} · ${choice.model || 'default model'}`;
  }
  if (choice.kind === 'local') {
    const id = choice.localModelId ?? settings.aiModel.localModelId ?? 'on-device';
    const tail = id.length > 24 ? `…${id.slice(-23)}` : id;
    return `On-device · ${tail}`;
  }
  return 'Chat/default model';
}
