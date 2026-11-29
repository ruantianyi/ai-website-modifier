import { describe, it, expect, afterEach } from 'vitest';
import {
  OffscreenBridgeError,
  ensureOffscreenDocument,
  runTransformersRemote,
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
