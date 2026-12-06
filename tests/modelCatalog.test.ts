import { describe, it, expect } from 'vitest';
import { prebuiltAppConfig } from '@mlc-ai/web-llm';
import {
  MODEL_CATALOG,
  detectRamTier,
  getModelInfo,
  recommendModels,
} from '../src/ai/localModels.js';
import { MODEL_REGISTRY, recommendForTier } from '../src/ai/modelRegistry.js';
import { OLLAMA_MODEL_TIERS } from '../src/ai/providers.js';
import { searchCatalogModels } from '../src/ai/modelDatabase.js';

const WEBLLM_IDS = new Set(
  (prebuiltAppConfig.model_list as Array<{ model_id?: string; model?: string }>).map(
    (m) => m.model_id ?? m.model ?? '',
  ),
);

describe('model catalog coverage', () => {
  it('ids are unique and span ~300MB–5.5GB', () => {
    const ids = MODEL_CATALOG.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    const sizes = MODEL_CATALOG.filter((m) => m.sizeMB > 0).map((m) => m.sizeMB);
    expect(Math.min(...sizes)).toBeLessThanOrEqual(350);
    expect(Math.max(...sizes)).toBeGreaterThanOrEqual(5000);
  });

  it('every WebLLM entry exists in the shipped prebuilt registry', () => {
    const missing = MODEL_CATALOG.filter(
      (m) => m.backend === 'webllm' && !WEBLLM_IDS.has(m.id),
    ).map((m) => m.id);
    expect(missing).toEqual([]);
  });

  it('every transformers entry declares task + dtype', () => {
    for (const m of MODEL_CATALOG.filter((m) => m.backend === 'transformers')) {
      expect(m.task).toBeTruthy();
      expect(m.dtype).toBeTruthy();
    }
  });

  it('each RAM tier has at least one model', () => {
    for (const tier of ['2-4', '4-8', '8-16', '16+'] as const) {
      expect(recommendModels(tier).length).toBeGreaterThan(0);
      expect(recommendForTier(tier).length).toBeGreaterThan(0);
    }
  });

  it('registry mirrors the catalog 1:1 with sane metadata', () => {
    expect(new Set(MODEL_REGISTRY.map((m) => m.id)).size).toBe(MODEL_CATALOG.length);
    for (const m of MODEL_CATALOG) {
      expect(getModelInfo(m.id)).toBeDefined();
      const r = MODEL_REGISTRY.find((x) => x.id === m.id);
      expect(r).toBeDefined();
      expect(r!.minRamGB).toBeGreaterThan(0);
      expect(r!.quality).toBeGreaterThanOrEqual(1);
      expect(r!.quality).toBeLessThanOrEqual(5);
      expect(r!.sizeLabel.length).toBeGreaterThan(0);
    }
  });

  it('recommendations prefer quality, fit tier', () => {
    const recs = recommendModels(detectRamTier());
    expect(recs.length).toBeGreaterThan(0);
    expect(recs[0].quality).toBeGreaterThanOrEqual(recs[recs.length - 1].quality);
  });
});

describe('ollama tiers', () => {
  it('span tiny to workstation with unique tags', () => {
    const ids = OLLAMA_MODEL_TIERS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.min(...OLLAMA_MODEL_TIERS.map((t) => t.minRamGB))).toBeLessThanOrEqual(2);
    expect(Math.max(...OLLAMA_MODEL_TIERS.map((t) => t.minRamGB))).toBeGreaterThanOrEqual(16);
  });
});

describe('searchCatalogModels', () => {
  it('prefix matches come first, capped, unknown provider empty', () => {
    const hits = searchCatalogModels('openai', 'gpt-4o');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThanOrEqual(8);
    expect(hits[0].id.startsWith('gpt-4o')).toBe(true);
    expect(searchCatalogModels('nope', 'x')).toEqual([]);
  });

  it('empty query returns the catalog head', () => {
    const hits = searchCatalogModels('gemini', '');
    expect(hits.length).toBeGreaterThan(0);
  });
});
