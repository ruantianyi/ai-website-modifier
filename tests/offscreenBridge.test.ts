import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  BRIDGE_RUN_TIMEOUT_MS,
  OffscreenBridgeError,
  ensureOffscreenDocument,
  runTransformersRemote,
  runWebLLMRemote,
  unloadWebLLMRemote,
} from '../src/ai/offscreenBridge.js';
import { LocalModelError, generateLocal } from '../src/ai/localModels.js';

const G = globalThis as unknown as { chrome?: unknown };

afterEach(() => {
  delete G.chrome;
});

function fakePort(onPost: (msg: unknown, port: FakePort) => void): FakePort {
  const listeners: Array<(m: unknown) => void> = [];
  const drops: Array<() => void> = [];
  const port: FakePort = {
    posted: [],
    postMessage: (m: unknown) => {
      port.posted.push(m);
      onPost(m, port);
    },
    disconnect: () => undefined,
    onMessage: { addListener: (cb: (m: unknown) => void) => listeners.push(cb) },
    onDisconnect: { addListener: (cb: () => void) => drops.push(cb) },
    emit: (m: unknown) => listeners.forEach((cb) => cb(m)),
  };
  return port;
}

interface FakePort {
  posted: unknown[];
  postMessage: (m: unknown) => void;
  disconnect: () => void;
  onMessage: { addListener: (cb: (m: unknown) => void) => void };
  onDisconnect: { addListener: (cb: () => void) => void };
  emit: (m: unknown) => void;
}

function mockChrome(onPost: (msg: unknown, port: FakePort) => void): { ports: FakePort[] } {
  const ports: FakePort[] = [];
  G.chrome = {
    offscreen: {
      hasDocument: async () => true,
      createDocument: async () => undefined,
    },
    runtime: {
      getURL: (p: string) => `chrome-extension://x/${p}`,
      connect: () => {
        const port = fakePort(onPost);
        ports.push(port);
        return port;
      },
    },
  };
  return { ports };
}

describe('offscreen bridge', () => {
  it('ensureOffscreenDocument throws UNSUPPORTED without chrome.offscreen', async () => {
    await expect(ensureOffscreenDocument()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('runTransformersRemote rejects UNSUPPORTED without chrome', async () => {
    await expect(
      runTransformersRemote({ modelId: 'm', prompt: 'hi' }),
    ).rejects.toBeInstanceOf(OffscreenBridgeError);
    await expect(runTransformersRemote({ modelId: 'm', prompt: 'hi' })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });

  it('resolves text on done + streams progress', async () => {
    const seen: string[] = [];
    mockChrome((msg, port) => {
      const id = (msg as { id: string }).id;
      port.emit({ id, type: 'progress', report: { modelId: 'm', percent: 42 } });
      port.emit({ id, type: 'done', text: '{"css":"a{}"}' });
    });
    const percents: number[] = [];
    const text = await runTransformersRemote({
      modelId: 'm',
      prompt: 'hi',
      onProgress: (r) => percents.push(r.percent),
    });
    expect(text).toBe('{"css":"a{}"}');
    expect(percents).toEqual([42]);
    expect(seen).toEqual([]);
  });

  it('rejects REMOTE_FAILED on error replies, ignores foreign ids', async () => {
    mockChrome((msg, port) => {
      port.emit({ id: 'somebody-else', type: 'done', text: 'x' });
      port.emit({ id: (msg as { id: string }).id, type: 'error', message: 'boom' });
    });
    await expect(runTransformersRemote({ modelId: 'm', prompt: 'hi' })).rejects.toMatchObject({
      code: 'REMOTE_FAILED',
      message: 'boom',
    });
  });

  it('aborts on signal', async () => {
    mockChrome(() => undefined);
    const ctrl = new AbortController();
    const p = runTransformersRemote({ modelId: 'm', prompt: 'hi', signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('runWebLLMRemote posts kind=webllm with system passthrough', async () => {
    const seen: unknown[] = [];
    mockChrome((msg, port) => {
      seen.push(msg);
      port.emit({ id: (msg as { id: string }).id, type: 'done', text: 'css!' });
    });
    const text = await runWebLLMRemote({ modelId: 'SmolLM2-360M', system: 'sys', prompt: 'hi' });
    expect(text).toBe('css!');
    expect(seen[0]).toMatchObject({ kind: 'webllm', modelId: 'SmolLM2-360M', system: 'sys' });
  });

  it('unloadWebLLMRemote posts unload-webllm best-effort', async () => {
    const seen: unknown[] = [];
    mockChrome((msg) => seen.push(msg));
    await unloadWebLLMRemote();
    await new Promise((r) => setTimeout(r, 2100));
    expect(seen).toMatchObject([{ kind: 'unload-webllm' }]);
  });

  it('generateLocal forces greedy decoding for tiny transformers models', async () => {
    const seen: unknown[] = [];
    mockChrome((msg, port) => {
      seen.push(msg);
      port.emit({ id: (msg as { id: string }).id, type: 'done', text: '.x{}' });
    });
    await generateLocal('test', { modelId: 'Xenova/Llama-3.2-1B-Instruct' });
    expect(seen[0]).toMatchObject({ kind: 'generate', doSample: false });
  });

  it('generateLocal leaves sampling alone for larger models', async () => {
    const seen: unknown[] = [];
    mockChrome((msg, port) => {
      seen.push(msg);
      port.emit({ id: (msg as { id: string }).id, type: 'done', text: '.x{}' });
    });
    await generateLocal('test', { modelId: 'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC' });
    expect(seen[0]).toMatchObject({ kind: 'webllm' });
    expect(seen[0]).not.toHaveProperty('doSample');
  });

  it('generateLocal routes webllm models over the bridge', async () => {
    const seen: unknown[] = [];
    mockChrome((msg, port) => {
      seen.push(msg);
      port.emit({ id: (msg as { id: string }).id, type: 'done', text: '.x{display:none}' });
    });
    const res = await generateLocal('hide it', { modelId: 'SmolLM2-360M-Instruct-q4f16_1-MLC' });
    expect(res.backend).toBe('webllm');
    expect(res.modelId).toBe('SmolLM2-360M-Instruct-q4f16_1-MLC');
    expect(seen[0]).toMatchObject({ kind: 'webllm' });
  });
});

describe('generateLocal transformers delegation', () => {
  it('maps missing offscreen support to LocalModelError NO_BACKEND (no crash)', async () => {
    await expect(
      generateLocal('test', { modelId: 'Xenova/Llama-3.2-1B-Instruct' }),
    ).rejects.toBeInstanceOf(LocalModelError);
    await expect(
      generateLocal('test', { modelId: 'Xenova/Llama-3.2-1B-Instruct' }),
    ).rejects.toMatchObject({ code: 'NO_BACKEND' });
  });

  it('times out a wedged run and keeps the tail usable', async () => {
    vi.useFakeTimers();
    try {
      expect(BRIDGE_RUN_TIMEOUT_MS).toBe(65 * 60 * 1000);
      let n = 0;
      mockChrome((msg, port) => {
        n += 1;
        // First run never settles (wedged); later runs succeed.
        if (n > 1) {
          port.emit({ id: (msg as { id: string }).id, type: 'done', text: 'recovered' });
        }
      });
      const p1 = runTransformersRemote({ modelId: 'm', prompt: 'hi' });
      const assertion = expect(p1).rejects.toMatchObject({ code: 'TIMEOUT' });
      await vi.advanceTimersByTimeAsync(BRIDGE_RUN_TIMEOUT_MS + 1000);
      await assertion;
      await expect(runTransformersRemote({ modelId: 'm', prompt: 'hi-again' })).resolves.toBe(
        'recovered',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores offscreen keepalive chatter, still resolves on done', async () => {
    // The offscreen doc posts { type: 'alive' } every 10s during long runs
    // so the SW never idles out; the bridge must not treat it as a result.
    let captured: FakePort | null = null;
    mockChrome((_msg, port) => {
      captured = port;
    });
    const p = runTransformersRemote({ modelId: 'm', prompt: 'hi' });
    await new Promise((r) => setTimeout(r, 50));
    expect(captured).not.toBeNull();
    const id = (await Promise.race([
      p.then(() => 'settled-early'),
      new Promise((r) => setTimeout(() => r('pending'), 20)),
    ])) as string;
    expect(id).toBe('pending');
    captured!.emit({ id: 'unknown-id', type: 'done', text: 'nope' });
    // Re-read the real id from the port's first post then drive the flow.
    const firstPost = (captured as unknown as { posted: unknown[] }).posted[0] as { id: string };
    captured!.emit({ id: firstPost.id, type: 'alive' });
    captured!.emit({ id: firstPost.id, type: 'progress', report: { modelId: 'm', percent: 50 } });
    await new Promise((r) => setTimeout(r, 20));
    captured!.emit({ id: firstPost.id, type: 'done', text: 'ok' });
    await expect(p).resolves.toBe('ok');
  });

  it('forwards catalog task+dtype over the bridge', async () => {
    const seen: unknown[] = [];
    mockChrome((msg, port) => {
      seen.push(msg);
      port.emit({ id: (msg as { id: string }).id, type: 'done', text: '.x{}' });
    });
    await generateLocal('test', { modelId: 'Xenova/Llama-3.2-1B-Instruct' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      kind: 'generate',
      modelId: 'Xenova/Llama-3.2-1B-Instruct',
      task: 'text-generation',
      dtype: 'q4',
    });
  });
});
