import { describe, it, expect } from 'vitest';
import {
  PRESENCE_MARKER_PREFIX,
  applyPresencePatch,
  buildPresenceSource,
  createPresenceMarker,
  enforcePresence,
} from '../src/auto/presence.js';

describe('presence marker', () => {
  it('creates unpredictable per-run markers with a fixed prefix', () => {
    const a = createPresenceMarker();
    const b = createPresenceMarker();
    expect(a).toMatch(/^__awm_[a-z0-9]+$/);
    expect(a.startsWith(PRESENCE_MARKER_PREFIX)).toBe(true);
    expect(a).not.toBe(b);
  });
});

describe('presence patch source', () => {
  it('parses as a complete program', () => {
    expect(() => new Function(buildPresenceSource('__awm_test'))).not.toThrow();
  });

  it('covers visibility, focus, blur suppression, and idle state', () => {
    const src = buildPresenceSource('__awm_test');
    for (const needle of [
      '__awm_test',
      'visibilityState',
      'hasFocus',
      'stopImmediatePropagation',
      'visibilitychange',
      'webkitvisibilitychange',
      'blur',
      'pagehide',
      'IdleDetector',
      'userState',
      'screenState',
      'dispatchEvent',
    ]) {
      expect(src, needle).toContain(needle);
    }
    // No synthetic focus dispatch: a focus event on a background tab would
    // itself leak (and hasFocus covers state readers).
    expect(src).not.toContain('FocusEvent');
  });

  it('is self-contained (no imports, no chrome APIs)', () => {
    const fnSrc = applyPresencePatch.toString();
    expect(fnSrc).not.toMatch(/^\s*import[ (]/m);
    expect(fnSrc).not.toContain('require(');
    expect(fnSrc).not.toContain('chrome.');
    expect(fnSrc).not.toContain('browser.');
  });
});

describe('enforcePresence', () => {
  it('reports unsupported without a scripting API', async () => {
    expect(await enforcePresence(123, null)).toBe('unsupported');
    expect(await enforcePresence(123, {})).toBe('unsupported');
  });

  it('reports failed when injection throws', async () => {
    const scripting = {
      executeScript: async () => {
        throw new Error('nope');
      },
    };
    expect(await enforcePresence(123, scripting)).toBe('failed');
  });

  it('applies via scripting into the MAIN world immediately, with marker args', async () => {
    const seen: unknown[] = [];
    const scripting = {
      executeScript: async (inj: unknown) => {
        seen.push(inj);
        return [];
      },
    };
    expect(await enforcePresence(7, scripting, '__awm_abc')).toBe('applied');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      target: { tabId: 7 },
      world: 'MAIN',
      injectImmediately: true,
      args: ['__awm_abc'],
    });
    const fn = (seen[0] as { func: unknown }).func;
    expect(typeof fn).toBe('function');
  });
});
