import { afterEach, describe, expect, it } from 'vitest';
import {
  listLocalDesigns,
  saveLocalDesign,
  saveLocalFile,
} from '../dashboard/src/lib/localStore.js';
import type { LocalDesign, LocalFile } from '../dashboard/src/lib/types.js';

function installStorageThatThrows(): void {
  const g = globalThis as unknown as { localStorage?: unknown };
  g.localStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => undefined,
  };
}

function installWorkingStorage(): Map<string, string> {
  const map = new Map<string, string>();
  const g = globalThis as unknown as { localStorage?: unknown };
  g.localStorage = {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
  return map;
}

afterEach(() => {
  delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
});

const design: LocalDesign = {
  id: 'd1', site: 'example.com', title: 'T', description: '', prompt: 'p',
  css: '.a{color:red}', js: '', cloudId: null,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
};

const file: LocalFile = {
  id: 'f1', name: 'a.css', kind: 'text', content: '.a{}', mime: 'text/css', size: 4,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('dashboard localStore save failures', () => {
  it('throws instead of silently dropping a design when storage is full', () => {
    installStorageThatThrows();
    expect(() => saveLocalDesign(design)).toThrow(/storage/i);
    expect(listLocalDesigns()).toEqual([]);
  });

  it('throws instead of silently dropping a file when storage is full', () => {
    installStorageThatThrows();
    expect(() => saveLocalFile(file)).toThrow(/storage/i);
  });

  it('still round-trips when storage works', () => {
    installWorkingStorage();
    saveLocalDesign(design);
    expect(listLocalDesigns().map((d) => d.id)).toEqual(['d1']);
  });
});
