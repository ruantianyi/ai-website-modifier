import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/ai/transformersEngine.js', () => ({
  generateWithTransformers: vi.fn(async () => 'TF-CSS'),
  unloadTransformersEngine: vi.fn(),
  setWasmBaseUrls: vi.fn(),
}));
vi.mock('../src/ai/webllmEngine.js', () => ({
  generateWithWebLLM: vi.fn(async () => 'WEBLLM-TEXT'),
  unloadWebLLMEngine: vi.fn(),
}));

import {
  generateWithTransformers,
  setWasmBaseUrls,
} from '../src/ai/transformersEngine.js';
import { generateWithWebLLM } from '../src/ai/webllmEngine.js';

const posted: unknown[] = [];
(globalThis as unknown as { postMessage: (m: unknown) => void }).postMessage = (m: unknown) => {
  posted.push(m);
};

// Import wires globalThis.onmessage (harmless outside a worker).
await import('../src/ai/engine-worker.js');

function handler() {
  return (globalThis as unknown as { onmessage: ((ev: { data: unknown }) => void) | null }).onmessage;
}

function lastPosted(): Record<string, unknown> {
  return posted[posted.length - 1] as Record<string, unknown>;
}

beforeEach(() => {
  posted.length = 0;
  vi.clearAllMocks();
});

describe('engine worker protocol', () => {
  it('routes generate to the transformers engine', async () => {
    handler()!({ data: { id: 'a', kind: 'generate', modelId: 'm', prompt: 'hi' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(generateWithTransformers).toHaveBeenCalledTimes(1);
    expect(lastPosted()).toMatchObject({ id: 'a', type: 'done', text: 'TF-CSS' });
  });

  it('routes engine=webllm to WebLLM', async () => {
    handler()!({ data: { id: 'b', kind: 'generate', engine: 'webllm', modelId: 'm', prompt: 'hi' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(generateWithWebLLM).toHaveBeenCalledTimes(1);
    expect(lastPosted()).toMatchObject({ id: 'b', type: 'done', text: 'WEBLLM-TEXT' });
  });

  it('answers init by pinning wasm URLs', async () => {
    handler()!({ data: { id: 'c', kind: 'init', wasmMjs: 'mjs-url', wasmWasm: 'wasm-url' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(setWasmBaseUrls).toHaveBeenCalledWith({ mjs: 'mjs-url', wasm: 'wasm-url' });
    expect(lastPosted()).toMatchObject({ id: 'c', type: 'done' });
  });

  it('errors unknown kinds (so callers never hang) and drops the rest silently', async () => {
    handler()!({ data: { id: 'd', kind: 'nope' } });
    handler()!({ data: null });
    handler()!({ data: { kind: 'generate' } });
    handler()!({ data: { id: 'e', kind: 'cancel' } });
    await new Promise((r) => setTimeout(r, 50));
    expect(posted).toEqual([{ id: 'd', type: 'error', message: 'Bad engine request.' }]);
  });

  it('reports engine failures as error replies', async () => {
    vi.mocked(generateWithTransformers).mockRejectedValueOnce(new Error('boom'));
    handler()!({ data: { id: 'f', kind: 'generate', modelId: 'm', prompt: 'hi' } });
    await new Promise((r) => setTimeout(r, 100));
    expect(lastPosted()).toMatchObject({ id: 'f', type: 'error', message: 'boom' });
  });
});
