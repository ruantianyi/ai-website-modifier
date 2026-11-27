/**
 * AI Website Modifier — suspended-tabs registry for anonymous auto-browse.
 *
 * Driven tabs must stay artifact-free across same-tab navigations (which
 * reload the content script and reset its in-memory flags). This registry
 * persists suspended tab ids in chrome.storage.session (no permission
 * needed, cleared on browser restart) with a local-area fallback.
 *
 * Stale ids are harmless but wrong (tab ids get reused), so every writer
 * removes its id on stop, and the background scrubs the set on tab close.
 * No DOM access: safe to import from content scripts and workers alike.
 */

const KEY = 'awm_suspended_tabs';

interface Area {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function areas(): { session: Area | null; local: Area | null } {
  const g = globalThis as unknown as {
    browser?: { storage?: { session?: Area; local?: Area } };
    chrome?: { storage?: { session?: Area; local?: Area } };
  };
  return {
    session: g.browser?.storage?.session ?? g.chrome?.storage?.session ?? null,
    local: g.browser?.storage?.local ?? g.chrome?.storage?.local ?? null,
  };
}

async function readSet(): Promise<Set<number>> {
  const { session, local } = areas();
  const out = new Set<number>();
  for (const area of [session, local]) {
    if (!area) continue;
    try {
      const raw = await area.get(KEY);
      const list = raw[KEY];
      if (Array.isArray(list)) {
        for (const id of list) {
          if (typeof id === 'number' && Number.isInteger(id) && id >= 0) out.add(id);
        }
      }
    } catch {
      /* area unreadable — try the next */
    }
  }
  return out;
}

async function writeSet(ids: Set<number>): Promise<void> {
  const { session, local } = areas();
  const list = [...ids];
  // Prefer session; mirror to local so readers never disagree.
  for (const area of [session, local]) {
    if (!area) continue;
    try {
      if (list.length === 0) await area.remove(KEY);
      else await area.set({ [KEY]: list });
    } catch {
      /* ignore */
    }
  }
}

export async function isTabSuspended(tabId: number): Promise<boolean> {
  if (!Number.isInteger(tabId) || tabId < 0) return false;
  try {
    return (await readSet()).has(tabId);
  } catch {
    return false;
  }
}

export async function suspendTab(tabId: number): Promise<void> {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  try {
    const set = await readSet();
    set.add(tabId);
    await writeSet(set);
  } catch {
    /* best-effort */
  }
}

export async function unsuspendTab(tabId: number): Promise<void> {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  try {
    const set = await readSet();
    if (set.delete(tabId)) await writeSet(set);
  } catch {
    /* best-effort */
  }
}
