/**
 * ReStyle AI — shared extension messaging protocol.
 *
 * Typed messages exchanged between popup, options page, background service
 * worker, and content scripts. Every helper degrades gracefully when the
 * `chrome` namespace is unavailable (plain-page dev preview): tab messaging
 * resolves `undefined` and the UI surfaces an explanatory status instead of
 * crashing.
 */

export type MessageType =
  | 'RESTYLE_PICK_ELEMENT'
  | 'RESTYLE_CANCEL_PICK'
  | 'RESTYLE_GET_PICK_STATE'
  | 'RESTYLE_GENERATE'
  | 'RESTYLE_APPLY_CSS'
  | 'RESTYLE_REMOVE_STYLE'
  | 'RESTYLE_TOGGLE_PREVIEW'
  | 'RESTYLE_UNDO'
  | 'RESTYLE_REDO'
  | 'RESTYLE_GET_HISTORY'
  | 'RESTYLE_LIST_STYLES'
  | 'RESTYLE_SAVE_STYLE'
  | 'RESTYLE_APPLY_SAVED'
  | 'RESTYLE_DELETE_SAVED'
  | 'RESTYLE_GET_ADBLOCK_STATS'
  | 'RESTYLE_OPEN_OPTIONS'
  | 'RESTYLE_SETTINGS_UPDATED';

export interface PickedTarget {
  tag: string;
  /** Short human-readable descriptor, e.g. `button.hero-cta`. */
  label: string;
  /** CSS selector path for the picked element. */
  selector: string;
  /** Truncated text content of the element. */
  snippet: string;
  pageUrl: string;
  pageTitle: string;
}

export interface HistoryEntry {
  id: string;
  label: string;
  prompt: string;
  selector: string;
  createdAt: number;
  undone: boolean;
}

export interface SavedStyle {
  id: string;
  name: string;
  prompt: string;
  css: string;
  selector: string;
  pageUrl: string;
  createdAt: number;
  updatedAt: number;
}

export interface AdBlockStats {
  blockedRequests: number;
  blockedTrackers: number;
  cosmeticHides: number;
  since: number;
}

export interface GeneratePayload {
  prompt: string;
  target: PickedTarget | null;
  pageUrl: string;
  pageTitle: string;
}

export interface GenerateResponse {
  ok: boolean;
  css?: string;
  explanation?: string;
  provider?: string;
  model?: string;
  error?: string;
}

interface ChromeRuntime {
  sendMessage(msg: unknown): Promise<unknown>;
  openOptionsPage?(): Promise<void>;
  getManifest?(): { version?: string };
}

interface ChromeTabs {
  query(q: Record<string, unknown>): Promise<Array<{ id?: number; url?: string; title?: string }>>;
  sendMessage(tabId: number, msg: unknown): Promise<unknown>;
}

interface ChromeCommands {
  getAll(): Promise<Array<{ name?: string; shortcut?: string; description?: string }>>;
}

function getChrome(): {
  runtime?: ChromeRuntime;
  tabs?: ChromeTabs;
  commands?: ChromeCommands;
} {
  const g = globalThis as unknown as {
    browser?: { runtime?: ChromeRuntime; tabs?: ChromeTabs; commands?: ChromeCommands };
    chrome?: { runtime?: ChromeRuntime; tabs?: ChromeTabs; commands?: ChromeCommands };
  };
  // browser.* first (Firefox native promises), chrome.* fallback.
  return g.browser ?? g.chrome ?? {};
}

export function isExtensionContext(): boolean {
  const { runtime } = getChrome();
  return Boolean(runtime && typeof runtime.sendMessage === 'function');
}

/** Active tab in the current window, or undefined outside extension contexts. */
export async function getActiveTab(): Promise<{ id?: number; url?: string; title?: string } | undefined> {
  const { tabs } = getChrome();
  if (!tabs) return undefined;
  try {
    const [tab] = await tabs.query({ active: true, currentWindow: true });
    return tab;
  } catch {
    return undefined;
  }
}

async function sendTabMessage<T>(tabId: number, msg: { type: MessageType; payload?: unknown }): Promise<T | undefined> {
  const { tabs } = getChrome();
  if (!tabs) return undefined;
  try {
    return (await tabs.sendMessage(tabId, msg)) as T;
  } catch {
    return undefined;
  }
}

async function sendRuntimeMessage<T>(msg: { type: MessageType; payload?: unknown }): Promise<T | undefined> {
  const { runtime } = getChrome();
  if (!runtime) return undefined;
  try {
    return (await runtime.sendMessage(msg)) as T;
  } catch {
    return undefined;
  }
}

/** Send to the active tab's content script with a runtime fallback. */
async function sendToPage<T>(msg: { type: MessageType; payload?: unknown }): Promise<T | undefined> {
  const tab = await getActiveTab();
  if (tab?.id !== undefined) {
    const direct = await sendTabMessage<T>(tab.id, msg);
    if (direct !== undefined) return direct;
  }
  return sendRuntimeMessage<T>(msg);
}

/* ------------------------- content-script actions ------------------------- */

export async function startElementPick(): Promise<boolean> {
  const res = await sendToPage<{ ok: boolean }>({ type: 'RESTYLE_PICK_ELEMENT' });
  return res?.ok ?? false;
}

export async function cancelElementPick(): Promise<void> {
  await sendToPage({ type: 'RESTYLE_CANCEL_PICK' });
}

export async function getPickState(): Promise<{ picking: boolean; target: PickedTarget | null }> {
  const res = await sendToPage<{ picking: boolean; target: PickedTarget | null }>({
    type: 'RESTYLE_GET_PICK_STATE',
  });
  return res ?? { picking: false, target: null };
}

export async function generateRestyle(payload: GeneratePayload): Promise<GenerateResponse> {
  const res = await sendToPage<GenerateResponse>({ type: 'RESTYLE_GENERATE', payload });
  return (
    res ?? {
      ok: false,
      error: 'ReStyle background service is not reachable. Reload the extension and try again.',
    }
  );
}

export async function applyCss(css: string, label: string): Promise<{ ok: boolean; entry?: HistoryEntry; error?: string }> {
  const res = await sendToPage<{ ok: boolean; entry?: HistoryEntry; error?: string }>({
    type: 'RESTYLE_APPLY_CSS',
    payload: { css, label },
  });
  return res ?? { ok: false, error: 'Content script is not reachable on this page.' };
}

export async function setPreviewEnabled(enabled: boolean): Promise<boolean> {
  const res = await sendToPage<{ ok: boolean }>({ type: 'RESTYLE_TOGGLE_PREVIEW', payload: { enabled } });
  return res?.ok ?? false;
}

export async function undoLast(): Promise<{ ok: boolean; entry?: HistoryEntry }> {
  const res = await sendToPage<{ ok: boolean; entry?: HistoryEntry }>({ type: 'RESTYLE_UNDO' });
  return res ?? { ok: false };
}

export async function redoLast(): Promise<{ ok: boolean; entry?: HistoryEntry }> {
  const res = await sendToPage<{ ok: boolean; entry?: HistoryEntry }>({ type: 'RESTYLE_REDO' });
  return res ?? { ok: false };
}

export async function getHistory(): Promise<{ entries: HistoryEntry[]; canUndo: boolean; canRedo: boolean }> {
  const res = await sendToPage<{ entries: HistoryEntry[]; canUndo: boolean; canRedo: boolean }>({
    type: 'RESTYLE_GET_HISTORY',
  });
  return res ?? { entries: [], canUndo: false, canRedo: false };
}

export async function listSavedStyles(): Promise<SavedStyle[]> {
  const res = await sendRuntimeMessage<{ styles: SavedStyle[] }>({ type: 'RESTYLE_LIST_STYLES' });
  return res?.styles ?? [];
}

export async function saveStyle(input: {
  name: string;
  prompt: string;
  css: string;
  selector: string;
  pageUrl: string;
}): Promise<{ ok: boolean; style?: SavedStyle; error?: string }> {
  const res = await sendRuntimeMessage<{ ok: boolean; style?: SavedStyle; error?: string }>({
    type: 'RESTYLE_SAVE_STYLE',
    payload: input,
  });
  return res ?? { ok: false, error: 'Background service is not reachable.' };
}

export async function applySavedStyle(id: string): Promise<boolean> {
  const res = await sendToPage<{ ok: boolean }>({ type: 'RESTYLE_APPLY_SAVED', payload: { id } });
  return res?.ok ?? false;
}

export async function deleteSavedStyle(id: string): Promise<boolean> {
  const res = await sendRuntimeMessage<{ ok: boolean }>({ type: 'RESTYLE_DELETE_SAVED', payload: { id } });
  return res?.ok ?? false;
}

export async function getAdBlockStats(): Promise<AdBlockStats> {
  const res = await sendRuntimeMessage<{ stats: AdBlockStats }>({ type: 'RESTYLE_GET_ADBLOCK_STATS' });
  return res?.stats ?? { blockedRequests: 0, blockedTrackers: 0, cosmeticHides: 0, since: Date.now() };
}

export async function openOptionsPage(): Promise<void> {
  const { runtime } = getChrome();
  if (runtime?.openOptionsPage) {
    await runtime.openOptionsPage();
    return;
  }
  // Dev-preview fallback: navigate the current tab to the options page.
  try {
    globalThis.open('src/options/index.html', '_blank');
  } catch {
    /* ignore */
  }
}

export function getExtensionVersion(): string {
  try {
    return getChrome().runtime?.getManifest?.()?.version ?? '0.0.0-dev';
  } catch {
    return '0.0.0-dev';
  }
}

/** Keyboard shortcut registered for `commandName` (default: open the popup). */
export async function getCommandShortcut(commandName = '_execute_action'): Promise<string | null> {
  const { commands } = getChrome();
  if (!commands) return null;
  try {
    const all = await commands.getAll();
    return all.find((c) => c.name === commandName)?.shortcut ?? null;
  } catch {
    return null;
  }
}
