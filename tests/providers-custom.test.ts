import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  DEFAULT_MODELS,
  generateWithProvider,
  getCustomEndpointKey,
  getCustomEndpoints,
  getProviderModelOverride,
  listConfiguredProviders,
  listLMStudioModels,
  listOllamaModels,
  setApiKey,
  setCustomEndpointKey,
  setCustomEndpoints,
  setOllamaModel,
  setProviderModelOverride,
} from '../src/ai/providers.js';
import { DEFAULT_SETTINGS, mergeSettings } from '../src/shared/settings.js';

function stubJson(payload: unknown, ok = true) {
  vi.stubGlobal(
    'fetch',
    (async () => ({
      ok,
      json: async () => payload,
    })) as unknown as typeof fetch,
  );
}

function stubChatCapture(seen: { url?: string; headers?: Record<string, string>; body?: string }) {
  vi.stubGlobal(
    'fetch',
    (async (url: unknown, init?: { headers?: unknown; body?: unknown }) => {
      seen.url = String(url);
      seen.headers = { ...((init?.headers ?? {}) as Record<string, string>) };
      seen.body = String(init?.body ?? '');
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
    }) as unknown as typeof fetch,
  );
}

function stubAnthropicCapture(seen: { body?: string }) {
  vi.stubGlobal(
    'fetch',
    (async (_url: unknown, init?: { body?: unknown }) => {
      seen.body = String(init?.body ?? '');
      return {
        ok: true,
        json: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      };
    }) as unknown as typeof fetch,
  );
}

afterEach(async () => {
  await setCustomEndpoints([]);
  await setCustomEndpointKey('e1', '');
  await setCustomEndpointKey('e3', '');
  await setApiKey('openai', '');
  await setApiKey('anthropic', '');
  await setProviderModelOverride('openai', '');
  await setProviderModelOverride('anthropic', '');
  await setProviderModelOverride('custom:e1', '');
  await setOllamaModel('');
  vi.unstubAllGlobals();
});

describe('custom endpoint resolution', () => {
  it('lists a virtual custom:<id> when its baseUrl is set', async () => {
    await setCustomEndpoints([{ id: 'e1', label: 'E1', baseUrl: 'http://example.com/v1', model: 'm1' }]);
    const configured = await listConfiguredProviders();
    expect(configured).toContain('custom:e1');
  });

  it('omits entries with an empty baseUrl and lists nothing when unloaded', async () => {
    expect(await getCustomEndpoints()).toEqual([]);
    expect(await listConfiguredProviders()).not.toContain('custom:e1');
    await setCustomEndpoints([{ id: 'e1', label: 'E1', baseUrl: '   ', model: 'm1' }]);
    expect(await listConfiguredProviders()).not.toContain('custom:e1');
  });

  it('round-trips endpoints, per-entry keys, and overrides', async () => {
    await setCustomEndpoints([{ id: 'e1', label: 'E1', baseUrl: 'http://example.com/v1', model: 'm1' }]);
    expect(await getCustomEndpoints()).toEqual([
      { id: 'e1', label: 'E1', baseUrl: 'http://example.com/v1', model: 'm1' },
    ]);
    expect(await getCustomEndpointKey('e1')).toBeUndefined();
    await setCustomEndpointKey('e1', 'secret');
    expect(await getCustomEndpointKey('e1')).toBe('secret');
    expect(await getProviderModelOverride('openai')).toBeUndefined();
    await setProviderModelOverride('openai', 'ovr');
    expect(await getProviderModelOverride('openai')).toBe('ovr');
  });

  it('generates through the entry baseUrl with its stored key and model', async () => {
    await setCustomEndpoints([{ id: 'e1', label: 'E1', baseUrl: 'http://example.com/v1', model: 'm1' }]);
    await setCustomEndpointKey('e1', 'secret');
    const seen: { url?: string; headers?: Record<string, string>; body?: string } = {};
    stubChatCapture(seen);
    const res = await generateWithProvider('custom:e1', [{ role: 'user', content: 'hi' }]);
    expect(seen.url).toBe('http://example.com/v1/chat/completions');
    expect(seen.headers?.Authorization).toBe('Bearer secret');
    expect(JSON.parse(seen.body ?? '{}').model).toBe('m1');
    expect(res.model).toBe('m1');
    expect(res.provider).toBe('custom:e1');
  });

  it('sends no auth header when no key is stored and falls back to default model', async () => {
    await setCustomEndpoints([{ id: 'e3', label: 'E3', baseUrl: 'http://example.com/v1', model: '' }]);
    const seen: { url?: string; headers?: Record<string, string>; body?: string } = {};
    stubChatCapture(seen);
    const res = await generateWithProvider('custom:e3', [{ role: 'user', content: 'hi' }]);
    expect(seen.headers?.Authorization).toBeUndefined();
    expect(JSON.parse(seen.body ?? '{}').model).toBe('default');
    expect(res.model).toBe('default');
  });

  it('throws for unknown custom ids and endpoints without a baseUrl', async () => {
    await expect(generateWithProvider('custom:nope', [{ role: 'user', content: 'hi' }])).rejects.toThrow(
      /No endpoint/,
    );
    await setCustomEndpoints([{ id: 'e1', label: 'E1', baseUrl: '', model: 'm1' }]);
    await expect(generateWithProvider('custom:e1', [{ role: 'user', content: 'hi' }])).rejects.toThrow(
      /No endpoint/,
    );
  });
});

describe('per-model override precedence', () => {
  it('uses the default model when neither options.model nor an override is set', async () => {
    await setApiKey('openai', 'k');
    const seen: { body?: string } = {};
    stubChatCapture(seen);
    const res = await generateWithProvider('openai', [{ role: 'user', content: 'hi' }]);
    expect(JSON.parse(seen.body ?? '{}').model).toBe(DEFAULT_MODELS.openai);
    expect(res.model).toBe('gpt-4o-mini');
  });

  it('prefers options.model over the override over the default', async () => {
    await setApiKey('openai', 'k');
    await setProviderModelOverride('openai', 'override-model');
    const seen: { body?: string } = {};
    stubChatCapture(seen);
    const viaOverride = await generateWithProvider('openai', [{ role: 'user', content: 'hi' }]);
    expect(JSON.parse(seen.body ?? '{}').model).toBe('override-model');
    expect(viaOverride.model).toBe('override-model');
    const viaExplicit = await generateWithProvider('openai', [{ role: 'user', content: 'hi' }], {
      model: 'explicit-model',
    });
    expect(JSON.parse(seen.body ?? '{}').model).toBe('explicit-model');
    expect(viaExplicit.model).toBe('explicit-model');
    await setProviderModelOverride('openai', '');
    stubChatCapture(seen);
    const viaDefault = await generateWithProvider('openai', [{ role: 'user', content: 'hi' }]);
    expect(JSON.parse(seen.body ?? '{}').model).toBe(DEFAULT_MODELS.openai);
    expect(viaDefault.model).toBe(DEFAULT_MODELS.openai);
  });

  it('applies the same precedence to other keyed providers (anthropic)', async () => {
    await setApiKey('anthropic', 'k');
    const seen: { body?: string } = {};
    stubAnthropicCapture(seen);
    await generateWithProvider('anthropic', [{ role: 'user', content: 'hi' }]);
    expect(JSON.parse(seen.body ?? '{}').model).toBe(DEFAULT_MODELS.anthropic);
    await setProviderModelOverride('anthropic', 'claude-override');
    await generateWithProvider('anthropic', [{ role: 'user', content: 'hi' }]);
    expect(JSON.parse(seen.body ?? '{}').model).toBe('claude-override');
    await generateWithProvider('anthropic', [{ role: 'user', content: 'hi' }], { model: 'explicit' });
    expect(JSON.parse(seen.body ?? '{}').model).toBe('explicit');
  });

  it('applies the override to custom entries (options.model still wins)', async () => {
    await setCustomEndpoints([{ id: 'e1', label: 'E1', baseUrl: 'http://example.com/v1', model: 'm1' }]);
    await setProviderModelOverride('custom:e1', 'custom-override');
    const seen: { body?: string } = {};
    stubChatCapture(seen);
    const viaOverride = await generateWithProvider('custom:e1', [{ role: 'user', content: 'hi' }]);
    expect(JSON.parse(seen.body ?? '{}').model).toBe('custom-override');
    expect(viaOverride.model).toBe('custom-override');
    await generateWithProvider('custom:e1', [{ role: 'user', content: 'hi' }], { model: 'explicit' });
    expect(JSON.parse(seen.body ?? '{}').model).toBe('explicit');
  });
});

describe('dynamic model lists', () => {
  it('lists ollama tags from /api/tags', async () => {
    const seen: { url?: string } = {};
    vi.stubGlobal(
      'fetch',
      (async (url: unknown) => {
        seen.url = String(url);
        return { ok: true, json: async () => ({ models: [{ name: 'llama3.1' }] }) };
      }) as unknown as typeof fetch,
    );
    expect(await listOllamaModels('http://myhost:11434/')).toEqual(['llama3.1']);
    expect(seen.url).toBe('http://myhost:11434/api/tags');
  });

  it('lists lm studio models from /models', async () => {
    const seen: { url?: string } = {};
    vi.stubGlobal(
      'fetch',
      (async (url: unknown) => {
        seen.url = String(url);
        return { ok: true, json: async () => ({ data: [{ id: 'local-model' }] }) };
      }) as unknown as typeof fetch,
    );
    expect(await listLMStudioModels('http://myhost:1234')).toEqual(['local-model']);
    expect(seen.url).toBe('http://myhost:1234/v1/models');
  });

  it('returns [] on any dynamic-list failure', async () => {
    vi.stubGlobal(
      'fetch',
      (async () => {
        throw new Error('down');
      }) as unknown as typeof fetch,
    );
    expect(await listOllamaModels('http://localhost:11434')).toEqual([]);
    expect(await listLMStudioModels('http://localhost:1234')).toEqual([]);
    vi.stubGlobal(
      'fetch',
      (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch,
    );
    expect(await listOllamaModels('http://localhost:11434')).toEqual([]);
    expect(await listLMStudioModels('http://localhost:1234')).toEqual([]);
    stubJson({ nope: true });
    expect(await listOllamaModels('http://localhost:11434')).toEqual([]);
    expect(await listLMStudioModels('http://localhost:1234')).toEqual([]);
  });
});

describe('settings wiring', () => {
  it('defaults customEndpoints to [] and backfills legacy blobs', () => {
    expect(DEFAULT_SETTINGS.aiModel.customEndpoints).toEqual([]);
    const merged = mergeSettings({ aiModel: { mode: 'auto', preferredOrder: [] } });
    expect(merged.aiModel.customEndpoints).toEqual([]);
  });
});

describe('auth error guidance', () => {
  it('points 401 failures at Settings > AI Model', async () => {
    await setApiKey('openai', 'bad-key');
    vi.stubGlobal(
      'fetch',
      (async () => ({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        json: async () => ({ error: { message: 'Incorrect API key provided' } }),
      })) as unknown as typeof fetch,
    );
    await expect(generateWithProvider('openai', [{ role: 'user', content: 'hi' }])).rejects.toThrow(
      /Settings > AI Model/,
    );
  });

  it('leaves non-401 errors without key guidance', async () => {
    await setApiKey('openai', 'k');
    vi.stubGlobal(
      'fetch',
      (async () => ({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        json: async () => ({ error: { message: 'Rate limit reached' } }),
      })) as unknown as typeof fetch,
    );
    let message = '';
    try {
      await generateWithProvider('openai', [{ role: 'user', content: 'hi' }]);
      expect.unreachable('expected a 429 ProviderError');
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toContain('429');
    expect(message).not.toContain('Settings > AI Model');
  });
});
