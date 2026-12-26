import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detachOrphanedDrivenTabs } from '../src/auto/driver';

/**
 * The browser's "debugging this browser" bar must only ever come from an
 * explicit Auto Browse session. Ad-blocker flows (clutter, detector, AI
 * vision) run on content scripts + captureVisibleTab and must never reach
 * the debugger API. These tests fail if any other module gains attach
 * capability, and if orphaned attachments stop being cleaned up.
 */

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.tsx?$/.test(name)) out.push(full.replace(/\\/g, '/'));
  }
  return out;
}

const ATTACH_CAPABLE = [/\.attach\s*\(/, /debuggerApi/, /chrome\?\.debugger/, /browser\?\.debugger/, /requireDebugger/];

describe('debugger scope', () => {
  it('only src/auto/driver.ts can attach the debugger', () => {
    const offenders: string[] = [];
    for (const file of listSourceFiles('src')) {
      if (file.endsWith('src/auto/driver.ts')) continue;
      const text = readFileSync(file, 'utf8');
      if (ATTACH_CAPABLE.some((re) => re.test(text))) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('ad-blocker and vision modules never mention the debugger', () => {
    const files = [
      'src/adblock/bridge.ts',
      'src/adblock/detector.ts',
      'src/adblock/dynamic.ts',
      'src/adblock/modes.ts',
      'src/ai/adVision.ts',
      'src/content/content.ts',
      'src/content/screenshot.ts',
    ];
    for (const file of files) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/debugger/i);
    }
  });
});

describe('detachOrphanedDrivenTabs', () => {
  const g = globalThis as unknown as { chrome?: unknown };

  afterEach(() => {
    delete g.chrome;
  });

  it('detaches exactly the persisted tab ids and clears the record', async () => {
    const detached: number[] = [];
    let stored: Record<string, unknown> = { 'awm:drivenTabs': [7, 12] };
    g.chrome = {
      debugger: {
        attach: async () => undefined,
        detach: async (t: { tabId: number }) => {
          detached.push(t.tabId);
        },
        sendCommand: async () => ({}),
      },
      storage: {
        session: {
          get: async (key: string) => ({ [key]: stored[key] }),
          set: async (items: Record<string, unknown>) => {
            stored = { ...stored, ...items };
          },
          remove: async (key: string) => {
            const next = { ...stored };
            delete next[key];
            stored = next;
          },
        },
      },
    };
    await expect(detachOrphanedDrivenTabs()).resolves.toBe(2);
    expect(detached).toEqual([7, 12]);
    expect(stored['awm:drivenTabs']).toBeUndefined();
  });

  it('does nothing without a record or without the debugger API', async () => {
    g.chrome = {
      storage: {
        session: {
          get: async () => ({}),
          set: async () => undefined,
          remove: async () => undefined,
        },
      },
    };
    await expect(detachOrphanedDrivenTabs()).resolves.toBe(0);
    delete g.chrome;
    await expect(detachOrphanedDrivenTabs()).resolves.toBe(0);
  });
});
