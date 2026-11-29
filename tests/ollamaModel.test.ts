import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  DEFAULT_MODELS,
  OLLAMA_MODEL_TIERS,
  generateWithProvider,
  getOllamaModel,
  setOllamaModel,
} from '../src/ai/providers.js';
import { DEFAULT_SETTINGS, mergeSettings } from '../src/shared/settings.js';

afterEach(async () => {
  await setOllamaModel('');
  vi.unstubAllGlobals();
});

describe('ollama model override', () => {
  it('defaults to llama3.1 when nothing is stored', async () => {
    expect(await getOllamaModel()).toBe('llama3.1');
    expect(DEFAULT_MODELS.ollama).toBe('llama3.1');
    expect(DEFAULT_SETTINGS.aiModel.ollamaModel).toBe('llama3.1');
  });

  it('round-trips a stored tag', async () => {
    await setOllamaModel('qwen2.5:1.5b');
    expect(await getOllamaModel()).toBe('qwen2.5:1.5b');
  });

  it('sends the stored tag to /api/chat', async () => {
    await setOllamaModel('qwen2.5:1.5b');
    let seenBody = '';
    vi.stubGlobal('fetch', (async (_url: unknown, init?: { body?: unknown }) => {
      seenBody = String((init?.body as string) ?? '');
      return { ok: true, json: async () => ({ message: { content: '{"css":"body{}"}' } }) };
    }) as unknown as typeof fetch);

    const res = await generateWithProvider('ollama', [{ role: 'user', content: 'hi' }]);
    expect(res.provider).toBe('ollama');
    expect(res.model).toBe('qwen2.5:1.5b');
    expect(JSON.parse(seenBody).model).toBe('qwen2.5:1.5b');
  });

  it('explicit options.model wins over the stored tag', async () => {
    await setOllamaModel('qwen2.5:1.5b');
    vi.stubGlobal('fetch', (async () => ({
      ok: true,
      json: async () => ({ message: { content: 'ok' } }),
    })) as unknown as typeof fetch);
    const res = await generateWithProvider(
      'ollama',
      [{ role: 'user', content: 'hi' }],
      { model: 'llama3.2:3b' },
    );
    expect(res.model).toBe('llama3.2:3b');
  });

  it('tier catalog covers the default and stays sane', () => {
    const ids = OLLAMA_MODEL_TIERS.map((t) => t.id);
    expect(ids).toContain('llama3.1');
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of OLLAMA_MODEL_TIERS) {
      expect(t.minRamGB).toBeGreaterThan(0);
      expect(t.quality).toBeGreaterThanOrEqual(1);
      expect(t.quality).toBeLessThanOrEqual(5);
      expect(t.pullSize.length).toBeGreaterThan(0);
      expect(t.note.length).toBeGreaterThan(0);
    }
  });

  it('mergeSettings backfills ollamaModel for pre-field blobs', () => {
    const legacy = { aiModel: { mode: 'auto', preferredOrder: [] } };
    const merged = mergeSettings(legacy);
    expect(merged.aiModel.ollamaModel).toBe('llama3.1');
  });
});
