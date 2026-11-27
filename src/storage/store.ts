/**
 * ReStyle AI — storage wrapper around `chrome.storage.local`.
 *
 * Typed get/set/remove, key namespacing (`restyle:*`), change listeners,
 * and safe fallbacks (in-memory + localStorage) for tests / non-extension
 * pages. No dependency on @types/chrome: chrome access is structural.
 *
 * Other builders: import { store } from '../storage/store' (or './store')
 * and use namespaced keys from './keys'. Never touch `chrome` directly.
 */

export interface StorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  clear?(): Promise<void>;
}

export type StorageChange = { oldValue?: unknown; newValue?: unknown };
export type ChangeListener = (changes: Record<string, StorageChange>) => void;

function chromeLocalArea(): StorageArea | undefined {
  const g = globalThis as unknown as {
    browser?: { storage?: { local?: StorageArea } };
    chrome?: { storage?: { local?: StorageArea } };
  };
  // browser.* first (Firefox native promises), chrome.* fallback.
  return g.browser?.storage?.local ?? g.chrome?.storage?.local;
}

function chromeOnChanged(): {
  add(cb: (c: Record<string, StorageChange>) => void): void;
  remove(cb: (c: Record<string, StorageChange>) => void): void;
} | undefined {
  const g = globalThis as unknown as {
    browser?: {
      storage?: {
        onChanged?: {
          addListener(cb: (c: Record<string, StorageChange>, area: string) => void): void;
          removeListener(cb: (c: Record<string, StorageChange>, area: string) => void): void;
        };
      };
    };
    chrome?: {
      storage?: {
        onChanged?: {
          addListener(cb: (c: Record<string, StorageChange>, area: string) => void): void;
          removeListener(cb: (c: Record<string, StorageChange>, area: string) => void): void;
        };
      };
    };
  };
  const ev = g.browser?.storage?.onChanged ?? g.chrome?.storage?.onChanged;
  if (!ev) return undefined;
  return {
    add: (cb) => ev.addListener((c, area) => area === 'local' && cb(c)),
    remove: (cb) => ev.removeListener(cb as never),
  };
}

/** In-memory fallback shared across module instances. */
const memory = new Map<string, unknown>();

function lsGet(key: string): unknown {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : (JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

function lsSet(key: string, value: unknown): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* unavailable — ignore */
  }
}

const memListeners = new Set<ChangeListener>();

export const store = {
  /** Raw typed read. Returns `fallback` when the key is missing. */
  async get<T>(key: string, fallback: T): Promise<T> {
    const area = chromeLocalArea();
    if (area) {
      const out = await area.get(key);
      const v = out[key];
      return (v === undefined ? fallback : v) as T;
    }
    if (memory.has(key)) return memory.get(key) as T;
    const v = lsGet(key);
    return (v === undefined ? fallback : v) as T;
  },

  /** Read several keys at once; missing keys map to `undefined`. */
  async getMany<T = unknown>(keys: string[]): Promise<Partial<Record<string, T>>> {
    const area = chromeLocalArea();
    if (area) return (await area.get(keys)) as Partial<Record<string, T>>;
    const out: Partial<Record<string, T>> = {};
    for (const k of keys) {
      const v = (memory.has(k) ? memory.get(k) : lsGet(k)) as T | undefined;
      if (v !== undefined) out[k] = v;
    }
    return out;
  },

  async set<T>(key: string, value: T): Promise<void> {
    const area = chromeLocalArea();
    if (area) {
      await area.set({ [key]: value });
      return;
    }
    const oldValue = memory.has(key) ? memory.get(key) : lsGet(key);
    memory.set(key, value);
    lsSet(key, value);
    emit({ [key]: { oldValue, newValue: value } });
  },

  async setMany(items: Record<string, unknown>): Promise<void> {
    const area = chromeLocalArea();
    if (area) {
      await area.set(items);
      return;
    }
    const changes: Record<string, StorageChange> = {};
    for (const [k, v] of Object.entries(items)) {
      changes[k] = { oldValue: memory.has(k) ? memory.get(k) : lsGet(k), newValue: v };
      memory.set(k, v);
      lsSet(k, v);
    }
    emit(changes);
  },

  async remove(keys: string | string[]): Promise<void> {
    const area = chromeLocalArea();
    if (area) {
      await area.remove(keys);
      return;
    }
    const list = Array.isArray(keys) ? keys : [keys];
    const changes: Record<string, StorageChange> = {};
    for (const k of list) {
      changes[k] = { oldValue: memory.has(k) ? memory.get(k) : lsGet(k) };
      memory.delete(k);
      lsSet(k, undefined);
    }
    emit(changes);
  },

  /** Update one key atomically-ish: read, transform, write. */
  async update<T>(key: string, fallback: T, fn: (prev: T) => T): Promise<T> {
    const prev = await store.get<T>(key, fallback);
    const next = fn(prev);
    await store.set(key, next);
    return next;
  },

  /** Subscribe to changes. Returns an unsubscribe function. */
  onChange(cb: ChangeListener): () => void {
    const ev = chromeOnChanged();
    if (ev) {
      ev.add(cb);
      return () => ev.remove(cb);
    }
    memListeners.add(cb);
    return () => {
      memListeners.delete(cb);
    };
  },
};

function emit(changes: Record<string, StorageChange>): void {
  for (const cb of memListeners) {
    try {
      cb(changes);
    } catch {
      /* listener threw — ignore */
    }
  }
}

/** True when running inside the real extension storage (not fallback). */
export function isExtensionStorage(): boolean {
  return chromeLocalArea() !== undefined;
}
