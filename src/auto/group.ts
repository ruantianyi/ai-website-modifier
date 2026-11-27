/**
 * AI Website Modifier — anonymous auto-browse: tab group management.
 *
 * Every auto-browse session gets its own tab group ("AI Browse") so agent
 * tabs are visually fenced off from the user's tabs. Chrome supports the
 * tabGroups API; where it is missing (Firefox), we fall back to tracking
 * the session's tab ids without a visual group.
 */

export const AUTO_GROUP_TITLE = 'AI Browse';

interface TabsApi {
  create?: (props: Record<string, unknown>) => Promise<{ id?: number }>;
  get?: (id: number) => Promise<{ id?: number; url?: string; windowId?: number }>;
  query?: (q: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>;
  remove?: (ids: number | number[]) => Promise<void>;
  group?: (opts: { tabIds: number | number[]; groupId?: number }) => Promise<number>;
  ungroup?: (tabIds: number | number[]) => Promise<void>;
  update?: (id: number, props: Record<string, unknown>) => Promise<unknown>;
}

interface TabGroupsApi {
  update?: (groupId: number, props: Record<string, unknown>) => Promise<unknown>;
  query?: (q: Record<string, unknown>) => Promise<Array<{ id: number; title?: string }>>;
}

function apis(): { tabs: TabsApi | null; groups: TabGroupsApi | null } {
  const g = globalThis as unknown as {
    chrome?: { tabs?: TabsApi; tabGroups?: TabGroupsApi };
    browser?: { tabs?: TabsApi; tabGroups?: TabGroupsApi };
  };
  return {
    tabs: g.chrome?.tabs ?? g.browser?.tabs ?? null,
    groups: g.chrome?.tabGroups ?? g.browser?.tabGroups ?? null,
  };
}

export function isTabGroupingSupported(): boolean {
  const { tabs } = apis();
  return typeof tabs?.group === 'function';
}

/** Session-owned tab ids (used for cleanup + the no-group fallback). */
const ownedTabs = new Set<number>();

export function ownedTabIds(): number[] {
  return [...ownedTabs];
}

export function forgetTab(tabId: number): void {
  ownedTabs.delete(tabId);
}

async function findGroupByTitle(title: string): Promise<number | null> {
  const { groups } = apis();
  if (!groups || typeof groups.query !== 'function') return null;
  try {
    const found = await groups.query({ title });
    return found.length > 0 ? found[0].id : null;
  } catch {
    return null;
  }
}

/** Open a tab inside the AI group (creating the group on first use). */
export async function openGroupedTab(url: string, active = true): Promise<number> {
  const { tabs, groups } = apis();
  if (!tabs || typeof tabs.create !== 'function') {
    throw new Error('Tabs API unavailable.');
  }
  const tab = await tabs.create({ url, active });
  if (tab.id === undefined) throw new Error('Tab creation failed.');
  ownedTabs.add(tab.id);
  if (typeof tabs.group === 'function') {
    try {
      const groupId = await findGroupByTitle(AUTO_GROUP_TITLE);
      const id = await tabs.group({
        tabIds: tab.id,
        ...(groupId !== null ? { groupId } : {}),
      });
      if (typeof groups?.update === 'function') {
        await groups.update(id, { title: AUTO_GROUP_TITLE, color: 'grey' }).catch(() => undefined);
      }
    } catch {
      /* grouping failed — the tab still works, just ungrouped */
    }
  }
  return tab.id;
}

/** Close one owned tab (no-op when already gone). */
export async function closeOwnedTab(tabId: number): Promise<void> {
  ownedTabs.delete(tabId);
  const { tabs } = apis();
  if (!tabs || typeof tabs.remove !== 'function') return;
  try {
    await tabs.remove(tabId);
  } catch {
    /* already closed */
  }
}

/** Close every tab the auto-browse session opened. */
export async function closeAllOwnedTabs(): Promise<number> {
  const ids = [...ownedTabs];
  ownedTabs.clear();
  const { tabs } = apis();
  if (!tabs || typeof tabs.remove !== 'function' || ids.length === 0) return 0;
  let closed = 0;
  for (const id of ids) {
    try {
      await tabs.remove(id);
      closed++;
    } catch {
      /* already closed */
    }
  }
  return closed;
}

/** Activate a tab (driven tabs stay visible — background tabs look bottish). */
export async function activateTab(tabId: number): Promise<void> {
  const { tabs } = apis();
  if (!tabs || typeof tabs.update !== 'function') return;
  try {
    await tabs.update(tabId, { active: true });
  } catch {
    /* tab gone */
  }
}

/** Current URL of a tab (null when unreadable). */
export async function tabUrl(tabId: number): Promise<string | null> {
  const { tabs } = apis();
  if (!tabs || typeof tabs.get !== 'function') return null;
  try {
    const tab = await tabs.get(tabId);
    return typeof tab.url === 'string' ? tab.url : null;
  } catch {
    return null;
  }
}
