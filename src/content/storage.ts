/**
 * AI Website Modifier — tiny content-script key/value store.
 *
 * Prefers chrome.storage.local (shared with background/popup, survives
 * reload) and falls back to an in-memory map when no extension runtime is
 * available (e.g. unit tests). Values must be JSON-serializable.
 */

interface StorageArea {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (key: string) => Promise<void>;
}

function storageArea(): StorageArea | null {
  const scope = globalThis as unknown as {
    chrome?: { storage?: { local?: StorageArea } };
    browser?: { storage?: { local?: StorageArea } };
  };
  return scope.chrome?.storage?.local ?? scope.browser?.storage?.local ?? null;
}

function isPromise(value: unknown): value is Promise<unknown> {
  return (
    typeof value === 'object' && value !== null && typeof (value as Promise<unknown>).then === 'function'
  );
}

export class AwmStorage {
  private readonly memory = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    const area = storageArea();
    if (area) {
      try {
        const raw: unknown = area.get(key);
        const record = (isPromise(raw) ? await raw : {}) as Record<string, unknown>;
        if (record[key] !== undefined) {
          this.memory.set(key, record[key]);
          return record[key] as T;
        }
      } catch {
        /* fall through to memory */
      }
    }
    return this.memory.get(key) as T | undefined;
  }

  async set(key: string, value: unknown): Promise<void> {
    this.memory.set(key, value);
    const area = storageArea();
    if (!area) return;
    try {
      const raw: unknown = area.set({ [key]: value });
      if (isPromise(raw)) await raw;
    } catch {
      /* memory copy already saved */
    }
  }

  async remove(key: string): Promise<void> {
    this.memory.delete(key);
    const area = storageArea();
    if (!area) return;
    try {
      const raw: unknown = area.remove(key);
      if (isPromise(raw)) await raw;
    } catch {
      /* memory copy already removed */
    }
  }
}

/** Shared store instance for content-script modules. */
export const awmStorage = new AwmStorage();
