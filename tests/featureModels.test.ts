import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type ReStyleSettings } from '../src/shared/settings';
import {
  consentValid,
  featureModelLabel,
  featureUsesCloud,
  resolveFeatureModel,
} from '../src/shared/featureModels';

function withSettings(patch: Partial<ReStyleSettings>): ReStyleSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...patch,
    aiModel: { ...DEFAULT_SETTINGS.aiModel, ...(patch.aiModel ?? {}) },
    featureModels: { ...DEFAULT_SETTINGS.featureModels, ...(patch.featureModels ?? {}) },
  };
}

describe('resolveFeatureModel', () => {
  it('inherit maps global auto mode with no overrides', () => {
    const r = resolveFeatureModel(withSettings({}), 'heal');
    expect(r).toEqual({ mode: 'auto' });
  });

  it('inherit maps global cloud mode', () => {
    const s = withSettings({ aiModel: { ...DEFAULT_SETTINGS.aiModel, mode: 'cloud' } });
    expect(resolveFeatureModel(s, 'adVision')).toEqual({ mode: 'cloud' });
  });

  it('inherit maps global local mode', () => {
    const s = withSettings({ aiModel: { ...DEFAULT_SETTINGS.aiModel, mode: 'local' } });
    expect(resolveFeatureModel(s, 'autoBrowse')).toEqual({ mode: 'local' });
  });

  it('cloud pins provider and model', () => {
    const s = withSettings({
      featureModels: {
        ...DEFAULT_SETTINGS.featureModels,
        heal: { kind: 'cloud', providerId: 'anthropic', model: 'claude-3-5-haiku-latest' },
      },
    });
    expect(resolveFeatureModel(s, 'heal')).toEqual({
      mode: 'cloud',
      providerId: 'anthropic',
      model: 'claude-3-5-haiku-latest',
    });
  });

  it('cloud falls back to preferredOrder head and omits empty model', () => {
    const s = withSettings({
      featureModels: {
        ...DEFAULT_SETTINGS.featureModels,
        adVision: { kind: 'cloud' },
      },
    });
    expect(resolveFeatureModel(s, 'adVision')).toEqual({
      mode: 'cloud',
      providerId: 'openai',
    });
  });

  it('local pins the on-device model id', () => {
    const s = withSettings({
      featureModels: {
        ...DEFAULT_SETTINGS.featureModels,
        autoBrowse: { kind: 'local', localModelId: 'gemma-2-2b-it-q4f16_1-MLC' },
      },
    });
    expect(resolveFeatureModel(s, 'autoBrowse')).toEqual({
      mode: 'local',
      localModelId: 'gemma-2-2b-it-q4f16_1-MLC',
    });
  });

  it('local falls back to the global localModelId', () => {
    const s = withSettings({
      featureModels: { ...DEFAULT_SETTINGS.featureModels, heal: { kind: 'local' } },
    });
    expect(resolveFeatureModel(s, 'heal')).toEqual({
      mode: 'local',
      localModelId: 'chrome-nano',
    });
  });
});

describe('featureUsesCloud', () => {
  it('false for inherit + global auto', () => {
    expect(featureUsesCloud(withSettings({}), 'heal')).toBe(false);
  });

  it('false for inherit + global local', () => {
    const s = withSettings({ aiModel: { ...DEFAULT_SETTINGS.aiModel, mode: 'local' } });
    expect(featureUsesCloud(s, 'heal')).toBe(false);
  });

  it('true for explicit cloud choice', () => {
    const s = withSettings({
      featureModels: {
        ...DEFAULT_SETTINGS.featureModels,
        adVision: { kind: 'cloud', providerId: 'openai' },
      },
    });
    expect(featureUsesCloud(s, 'adVision')).toBe(true);
  });

  it('true for inherit + global cloud', () => {
    const s = withSettings({ aiModel: { ...DEFAULT_SETTINGS.aiModel, mode: 'cloud' } });
    expect(featureUsesCloud(s, 'autoBrowse')).toBe(true);
  });

  it('false for explicit local choice', () => {
    const s = withSettings({
      featureModels: {
        ...DEFAULT_SETTINGS.featureModels,
        heal: { kind: 'local', localModelId: 'chrome-nano' },
      },
    });
    expect(featureUsesCloud(s, 'heal')).toBe(false);
  });
});

describe('consentValid', () => {
  const DAY = 24 * 3600 * 1000;
  const NOW = 1_700_000_000_000;

  it('is true for fresh consent', () => {
    expect(consentValid({ consentOnline: true, consentAt: NOW - DAY }, NOW)).toBe(true);
  });

  it('is false when consent was never given', () => {
    expect(consentValid({ consentOnline: false }, NOW)).toBe(false);
    expect(consentValid({}, NOW)).toBe(false);
  });

  it('is false when consentAt is missing', () => {
    expect(consentValid({ consentOnline: true }, NOW)).toBe(false);
  });

  it('is false when consent expired (30+ days)', () => {
    expect(consentValid({ consentOnline: true, consentAt: NOW - 30 * DAY }, NOW)).toBe(false);
    expect(consentValid({ consentOnline: true, consentAt: NOW - 60 * DAY }, NOW)).toBe(false);
  });
});

describe('featureModelLabel', () => {
  it('labels inherit, cloud, and local choices', () => {
    const base = withSettings({});
    expect(featureModelLabel(base, 'heal')).toBe('Chat/default model');
    const cloud = withSettings({
      featureModels: {
        ...DEFAULT_SETTINGS.featureModels,
        heal: { kind: 'cloud', providerId: 'openai' },
      },
    });
    expect(featureModelLabel(cloud, 'heal')).toContain('openai');
    const local = withSettings({
      featureModels: {
        ...DEFAULT_SETTINGS.featureModels,
        heal: { kind: 'local', localModelId: 'chrome-nano' },
      },
    });
    expect(featureModelLabel(local, 'heal')).toContain('chrome-nano');
  });
});
