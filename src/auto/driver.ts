/**
 * AI Website Modifier — anonymous auto-browse: trusted input driver.
 *
 * Drives ONE tab per session through `chrome.debugger` (Chrome-only;
 * Firefox has no debugger API and reports unsupported). Debugger input
 * dispatches REAL trusted OS-level events (isTrusted, activation,
 * correct trails) that websites cannot distinguish from a physical
 * mouse/keyboard — unlike content-script synthetic events.
 *
 * Stealth posture (see docs + ARCHITECTURE for the full model):
 *  - All motion/typing/scroll timelines come from human.ts (seeded).
 *  - No DOM artifacts while driving: the content script is told to
 *    suspend style injection AND clutter observation (AWM_AUTOMATION_*).
 *  - No headers, UA, TLS, or fingerprint changes — the user's real
 *    browser profile is the least detectable configuration there is.
 *  - navigator.webdriver is verified false at session start; a true
 *    value degrades stealth and is logged loudly (user runs Chrome
 *    under automation — their choice, but we warn).
 *  - Driven tabs are skipped by the aggressive clutter pass (background
 *    checks the driven-tabs registry).
 *
 * The driver takes over the OS cursor while a session runs (like any
 * RPA tool): the user should not fight it for the mouse. A visible
 * Chrome debugging infobar is shown by the browser itself — required,
 * not hideable, and invisible to websites.
 */

import {
  breakDurationMs,
  clickHoldMs,
  hoverDwellMs,
  mulberry32,
  nextDriftDelayMs,
  planCursorPath,
  planIdleDrift,
  planScroll,
  planTyping,
  randomSeed,
  thinkPauseMs,
  type KeyStroke,
  type MouseMove,
  type Point,
  type Rng,
  type WheelTick,
} from './human.js';

export class AutoBrowseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AutoBrowseError';
  }
}

/* ------------------------------------------------------------------ */
/* Debugger access (Chrome-only, structural)                            */
/* ------------------------------------------------------------------ */

interface DebuggerApi {
  attach: (target: { tabId: number }, version: string) => Promise<void>;
  detach: (target: { tabId: number }) => Promise<void>;
  sendCommand: (
    target: { tabId: number },
    method: string,
    params?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  onDetach?: {
    addListener: (fn: (source: { tabId?: number }, reason: string) => void) => void;
  };
}

function debuggerApi(): DebuggerApi | null {
  const g = globalThis as unknown as {
    chrome?: { debugger?: DebuggerApi };
    browser?: { debugger?: DebuggerApi };
  };
  return g.chrome?.debugger ?? g.browser?.debugger ?? null;
}

export function isAutoBrowseSupported(): boolean {
  return debuggerApi() !== null;
}

function requireDebugger(): DebuggerApi {
  const api = debuggerApi();
  if (!api) {
    throw new AutoBrowseError(
      'Anonymous auto-browse needs Chrome: this browser has no debugger API for trusted input.',
    );
  }
  return api;
}

/* ------------------------------------------------------------------ */
/* Driven-tabs registry (consulted by the background clutter gate)      */
/* ------------------------------------------------------------------ */

const drivenTabs = new Set<number>();

export function isDrivenTab(tabId: number): boolean {
  return drivenTabs.has(tabId);
}

/* Orphan guard: if the service worker dies mid-session, Chrome keeps the
 * debugger attached (and its "debugging this browser" bar up) with nobody
 * left to detach. Driven tab ids are mirrored to session storage so the
 * next worker start can detach exactly the tabs WE attached — never
 * DevTools or another extension's sessions. */
const DRIVEN_TABS_KEY = 'awm:drivenTabs';

interface SessionStore {
  get?: (key: string) => Promise<Record<string, unknown>>;
  set?: (items: Record<string, unknown>) => Promise<void>;
  remove?: (key: string) => Promise<void>;
}

function sessionStore(): SessionStore | null {
  const g = globalThis as unknown as {
    chrome?: { storage?: { session?: SessionStore } };
    browser?: { storage?: { session?: SessionStore } };
  };
  return g.chrome?.storage?.session ?? g.browser?.storage?.session ?? null;
}

async function persistDrivenTabs(): Promise<void> {
  try {
    const store = sessionStore();
    if (!store) return;
    const list = [...drivenTabs];
    if (list.length === 0) {
      if (typeof store.remove === 'function') await store.remove(DRIVEN_TABS_KEY);
    } else if (typeof store.set === 'function') {
      await store.set({ [DRIVEN_TABS_KEY]: list });
    }
  } catch {
    /* best-effort — in-memory registry still applies */
  }
}

/** Detach debugger sessions orphaned by a previous worker's death. */
export async function detachOrphanedDrivenTabs(): Promise<number> {
  const dbg = debuggerApi();
  const store = sessionStore();
  if (!dbg || !store || typeof store.get !== 'function') return 0;
  let ids: number[] = [];
  try {
    const raw = await store.get(DRIVEN_TABS_KEY);
    const list = (raw as Record<string, unknown>)?.[DRIVEN_TABS_KEY];
    if (Array.isArray(list)) {
      ids = list.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0);
    }
  } catch {
    return 0;
  }
  let detached = 0;
  for (const tabId of ids) {
    try {
      await dbg.detach({ tabId });
      detached++;
    } catch {
      /* tab already closed or detached — nothing to release */
    }
    drivenTabs.delete(tabId);
  }
  try {
    if (typeof store.remove === 'function') await store.remove(DRIVEN_TABS_KEY);
  } catch {
    /* ignore */
  }
  return detached;
}

/* ------------------------------------------------------------------ */
/* Key mapping                                                          */
/* ------------------------------------------------------------------ */

interface KeyDef {
  key: string;
  code: string;
  windowsCode: number;
  shift?: boolean;
}

function keyDefFor(char: string): KeyDef {
  if (char >= 'a' && char <= 'z') {
    const upper = char.toUpperCase();
    return { key: char, code: `Key${upper}`, windowsCode: upper.charCodeAt(0) };
  }
  if (char >= 'A' && char <= 'Z') {
    return { key: char, code: `Key${char}`, windowsCode: char.charCodeAt(0), shift: true };
  }
  if (char >= '0' && char <= '9') {
    return { key: char, code: `Digit${char}`, windowsCode: char.charCodeAt(0) };
  }
  const shifted: Record<string, { code: string; windowsCode: number; base: string }> = {
    '!': { code: 'Digit1', windowsCode: 49, base: '1' },
    '@': { code: 'Digit2', windowsCode: 50, base: '2' },
    '#': { code: 'Digit3', windowsCode: 51, base: '3' },
    $: { code: 'Digit4', windowsCode: 52, base: '4' },
    '%': { code: 'Digit5', windowsCode: 53, base: '5' },
    '^': { code: 'Digit6', windowsCode: 54, base: '6' },
    '&': { code: 'Digit7', windowsCode: 55, base: '7' },
    '*': { code: 'Digit8', windowsCode: 56, base: '8' },
    '(': { code: 'Digit9', windowsCode: 57, base: '9' },
    ')': { code: 'Digit0', windowsCode: 48, base: '0' },
    _: { code: 'Minus', windowsCode: 189, base: '-' },
    '+': { code: 'Equal', windowsCode: 187, base: '=' },
    '{': { code: 'BracketLeft', windowsCode: 219, base: '[' },
    '}': { code: 'BracketRight', windowsCode: 221, base: ']' },
    '|': { code: 'Backslash', windowsCode: 220, base: '\\' },
    ':': { code: 'Semicolon', windowsCode: 186, base: ';' },
    '"': { code: 'Quote', windowsCode: 222, base: "'" },
    '<': { code: 'Comma', windowsCode: 188, base: ',' },
    '>': { code: 'Period', windowsCode: 190, base: '.' },
    '?': { code: 'Slash', windowsCode: 191, base: '/' },
    '~': { code: 'Backquote', windowsCode: 192, base: '`' },
  };
  const found = shifted[char];
  if (found) return { key: char, code: found.code, windowsCode: found.windowsCode, shift: true };
  const plain: Record<string, KeyDef> = {
    ' ': { key: ' ', code: 'Space', windowsCode: 32 },
    '.': { key: '.', code: 'Period', windowsCode: 190 },
    ',': { key: ',', code: 'Comma', windowsCode: 188 },
    '/': { key: '/', code: 'Slash', windowsCode: 191 },
    '-': { key: '-', code: 'Minus', windowsCode: 189 },
    '=': { key: '=', code: 'Equal', windowsCode: 187 },
    ';': { key: ';', code: 'Semicolon', windowsCode: 186 },
    "'": { key: "'", code: 'Quote', windowsCode: 222 },
    '[': { key: '[', code: 'BracketLeft', windowsCode: 219 },
    ']': { key: ']', code: 'BracketRight', windowsCode: 221 },
    '\\': { key: '\\', code: 'Backslash', windowsCode: 220 },
    '`': { key: '`', code: 'Backquote', windowsCode: 192 },
  };
  if (plain[char]) return plain[char];
  // Unknown glyph: best-effort text event (still trusted).
  return { key: char, code: '', windowsCode: 0 };
}

const SPECIAL_KEYS: Record<KeyStroke['kind'], KeyDef | null> = {
  char: null,
  backspace: { key: 'Backspace', code: 'Backspace', windowsCode: 8 },
  enter: { key: 'Enter', code: 'Enter', windowsCode: 13 },
  tab: { key: 'Tab', code: 'Tab', windowsCode: 9 },
};

/* ------------------------------------------------------------------ */
/* Drive session                                                        */
/* ------------------------------------------------------------------ */

export interface InteractiveElement {
  tag: string;
  text: string;
  selector: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DriveSessionOptions {
  seed?: number;
  /** Enable idle cursor drift between actions. Default true. */
  drift?: boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Evaluate JS in the driven tab and return the JSON value (or throw). */
async function evaluateJson<T>(
  dbg: DebuggerApi,
  tabId: number,
  expression: string,
  awaitPromise = true,
): Promise<T> {
  const res = await dbg.sendCommand(
    { tabId },
    'Runtime.evaluate',
    { expression, awaitPromise, returnByValue: true },
  );
  const result = res.result as
    | { type?: string; value?: unknown; description?: string }
    | undefined;
  const exception = res.exceptionDetails as { text?: string } | undefined;
  if (exception) throw new AutoBrowseError(`Page evaluation failed: ${exception.text ?? 'unknown'}`);
  if (!result || !('value' in result)) {
    throw new AutoBrowseError(`Page evaluation returned no value (${result?.description ?? 'void'}).`);
  }
  return result.value as T;
}

export class DriveSession {
  readonly tabId: number;
  readonly seed: number;
  private readonly rng: Rng;
  private readonly driftEnabled: boolean;
  private dbg: DebuggerApi | null = null;
  private attached = false;
  private stopped = false;
  private cursor: Point = { x: 0, y: 0 };
  private cursorKnown = false;
  private driftTimer: ReturnType<typeof setTimeout> | undefined;
  private lastActionAt = 0;
  private detachReason: string | null = null;

  constructor(tabId: number, options: DriveSessionOptions = {}) {
    this.tabId = tabId;
    this.seed = options.seed ?? randomSeed();
    this.rng = mulberry32(this.seed);
    this.driftEnabled = options.drift !== false;
  }

  get isAttached(): boolean {
    return this.attached && !this.stopped;
  }

  private assertLive(): void {
    if (this.stopped) throw new AutoBrowseError('Drive session was stopped.');
    if (!this.attached || !this.dbg) throw new AutoBrowseError('Debugger is not attached to the tab.');
    if (this.detachReason) throw new AutoBrowseError(`Debugger detached: ${this.detachReason}`);
  }

  /** Attach, verify stealth preconditions, and suspend page modifications. */
  async start(): Promise<void> {
    const dbg = requireDebugger();
    this.dbg = dbg;
    try {
      await dbg.attach({ tabId: this.tabId }, '1.3');
    } catch (err) {
      throw new AutoBrowseError(
        `Could not take over tab ${this.tabId} (already debugged elsewhere?): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.attached = true;
    drivenTabs.add(this.tabId);
    void persistDrivenTabs();
    try {
      dbg.onDetach?.addListener((source, reason) => {
        if (source.tabId === this.tabId) {
          this.detachReason = reason;
          this.attached = false;
          drivenTabs.delete(this.tabId);
          void persistDrivenTabs();
        }
      });
    } catch {
      /* onDetach optional */
    }
    // Stealth precondition: the automation flag must be off.
    try {
      const webdriver = await evaluateJson<boolean>(dbg, this.tabId, 'navigator.webdriver === true', false);
      if (webdriver === true) {
        throw new AutoBrowseError(
          'navigator.webdriver is true in this browser (it runs under automation) — stealth is degraded. Refusing to drive.',
        );
      }
    } catch (err) {
      if (err instanceof AutoBrowseError) throw err;
      // Evaluation failing here is non-fatal (odd page); continue driving.
    }
    // Assume the cursor starts at viewport center (websites have seen no
    // events yet, so the first dispatched point defines the trail start).
    try {
      const vp = await evaluateJson<{ w: number; h: number }>(
        dbg,
        this.tabId,
        '({ w: window.innerWidth || 1280, h: window.innerHeight || 800 })',
        false,
      );
      this.cursor = { x: Math.round(vp.w / 2), y: Math.round(vp.h / 2) };
      this.cursorKnown = true;
    } catch {
      this.cursor = { x: 640, y: 400 };
      this.cursorKnown = true;
    }
    this.lastActionAt = Date.now();
    this.scheduleDrift();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.driftTimer !== undefined) clearTimeout(this.driftTimer);
    drivenTabs.delete(this.tabId);
    void persistDrivenTabs();
    if (this.attached && this.dbg) {
      try {
        await this.dbg.detach({ tabId: this.tabId });
      } catch {
        /* already gone */
      }
      this.attached = false;
    }
  }

  /* ------------------------------ motion ---------------------------- */

  private scheduleDrift(): void {
    if (!this.driftEnabled || this.stopped) return;
    if (this.driftTimer !== undefined) clearTimeout(this.driftTimer);
    this.driftTimer = setTimeout(() => {
      void (async () => {
        if (this.stopped || !this.attached) return;
        // Only drift when genuinely idle (no action for a while).
        if (Date.now() - this.lastActionAt >= nextDriftDelayMs(this.rng) - 1500) {
          try {
            await this.mouseMovePath(planIdleDrift(this.cursor, this.rng));
          } catch {
            /* session ending — ignore */
          }
        }
        this.scheduleDrift();
      })().catch(() => undefined);
    }, nextDriftDelayMs(this.rng));
  }

  private touch(): void {
    this.lastActionAt = Date.now();
    this.scheduleDrift();
  }

  private async mouseMovePath(moves: MouseMove[]): Promise<void> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    const start = Date.now();
    for (const m of moves) {
      this.assertLive();
      const wait = start + m.t - Date.now();
      if (wait > 0) await sleep(wait);
      await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(m.x * 100) / 100,
        y: Math.round(m.y * 100) / 100,
        button: 'none',
        buttons: 0,
        pointerType: 'mouse',
      });
      this.cursor = { x: m.x, y: m.y };
    }
    this.touch();
  }

  async moveTo(point: Point): Promise<void> {
    if (!this.cursorKnown) throw new AutoBrowseError('Cursor position unknown.');
    await this.mouseMovePath(planCursorPath(this.cursor, point, { rng: this.rng }));
  }

  /** Human click: scroll-free move, hover dwell, press, hold, release. */
  async click(point: Point): Promise<void> {
    await this.moveTo(point);
    await sleep(hoverDwellMs(this.rng));
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    const at = { x: Math.round(this.cursor.x), y: Math.round(this.cursor.y) };
    await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...at,
      button: 'left',
      buttons: 1,
      clickCount: 1,
      pointerType: 'mouse',
    });
    await sleep(clickHoldMs(this.rng));
    await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      ...at,
      button: 'left',
      buttons: 0,
      clickCount: 1,
      pointerType: 'mouse',
    });
    this.touch();
    await sleep(thinkPauseMs(this.rng) / 3);
  }

  async wheel(distancePx: number): Promise<void> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    const ticks: WheelTick[] = planScroll(distancePx, { rng: this.rng });
    const start = Date.now();
    for (const w of ticks) {
      this.assertLive();
      const wait = start + w.t - Date.now();
      if (wait > 0) await sleep(wait);
      await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: Math.round(this.cursor.x),
        y: Math.round(this.cursor.y),
        button: 'none',
        buttons: 0,
        pointerType: 'mouse',
        deltaX: Math.round(w.dx),
        deltaY: Math.round(w.dy),
      });
    }
    this.touch();
  }

  /* ------------------------------ typing ---------------------------- */

  private async dispatchKey(def: KeyDef, text: string, holdMs: number): Promise<void> {
    const dbg = this.dbg as DebuggerApi;
    const params = (type: string, extra: Record<string, unknown> = {}) => ({
      type,
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.windowsCode,
      ...(def.shift ? { modifiers: 8 } : {}),
      ...extra,
    });
    if (def.shift) {
      await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Shift',
        code: 'ShiftLeft',
        windowsVirtualKeyCode: 16,
        modifiers: 8,
      });
    }
    await dbg.sendCommand(
      { tabId: this.tabId },
      'Input.dispatchKeyEvent',
      params('keyDown', text ? { text } : {}),
    );
    await sleep(holdMs);
    await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchKeyEvent', params('keyUp'));
    if (def.shift) {
      await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Shift',
        code: 'ShiftLeft',
        windowsVirtualKeyCode: 16,
      });
    }
  }

  /** Type with human rhythm (typos included unless mode is 'fast'). */
  async type(text: string, mode: 'human' | 'fast' = 'human'): Promise<void> {
    this.assertLive();
    const strokes = planTyping(text, { rng: this.rng, mode });
    const start = Date.now();
    for (const s of strokes) {
      this.assertLive();
      const wait = start + s.t - Date.now();
      if (wait > 0) await sleep(wait);
      if (s.kind === 'char') {
        const def = keyDefFor(s.char);
        await this.dispatchKey(def, s.char, 12 + Math.floor(this.rng() * 30));
      } else {
        const def = SPECIAL_KEYS[s.kind] as KeyDef;
        await this.dispatchKey(def, s.kind === 'enter' ? '\r' : '', 15 + Math.floor(this.rng() * 25));
      }
    }
    this.touch();
  }

  /** Paste-equivalent: trusted text insertion without key events. */
  async paste(text: string): Promise<void> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    // Chunk long pastes with think gaps (humans paste, read, paste).
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += 400) chunks.push(text.slice(i, i + 400));
    for (const chunk of chunks) {
      this.assertLive();
      await dbg.sendCommand({ tabId: this.tabId }, 'Input.insertText', { text: chunk });
      await sleep(Math.round(120 + this.rng() * 500));
    }
    this.touch();
  }

  /** Focus an element (click) then type into it. */
  async clickType(point: Point, text: string, mode: 'human' | 'fast' = 'human'): Promise<void> {
    await this.click(point);
    await sleep(150 + Math.floor(this.rng() * 250));
    await this.type(text, mode);
  }

  async pressEnter(): Promise<void> {
    this.assertLive();
    await sleep(120 + Math.floor(this.rng() * 280));
    await this.dispatchKey(SPECIAL_KEYS.enter as KeyDef, '\r', 20);
    this.touch();
  }

  /** Human "back": Alt+Left, like a real keyboard shortcut. */
  async pressBack(): Promise<void> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    await sleep(200 + Math.floor(this.rng() * 400));
    await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Alt',
      code: 'AltLeft',
      windowsVirtualKeyCode: 18,
      modifiers: 1,
    });
    await sleep(40 + Math.floor(this.rng() * 60));
    await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      windowsVirtualKeyCode: 37,
      modifiers: 1,
    });
    await sleep(30 + Math.floor(this.rng() * 40));
    await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      windowsVirtualKeyCode: 37,
      modifiers: 1,
    });
    await dbg.sendCommand({ tabId: this.tabId }, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Alt',
      code: 'AltLeft',
      windowsVirtualKeyCode: 18,
    });
    this.touch();
    await sleep(600 + Math.floor(this.rng() * 900));
  }

  /** Tag + input type of a selector (safety guard for typing). */
  async resolveField(selector: string): Promise<{ tag: string; type: string } | null> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    try {
      return await evaluateJson<{ tag: string; type: string } | null>(
        dbg,
        this.tabId,
        `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; return { tag: (el.tagName || '').toLowerCase(), type: ((el.getAttribute && el.getAttribute('type')) || '').toLowerCase() }; })()`,
        false,
      );
    } catch {
      return null;
    }
  }

  /* --------------------------- page queries -------------------------- */

  /** Viewport center in CSS px (for scroll targeting). */
  async viewportCenter(): Promise<Point> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    const vp = await evaluateJson<{ w: number; h: number }>(
      dbg,
      this.tabId,
      '({ w: window.innerWidth || 1280, h: window.innerHeight || 800 })',
      false,
    );
    return { x: Math.round(vp.w / 2), y: Math.round(vp.h / 2) };
  }

  /** Resolve a CSS selector to a click point (or null). */
  async resolveSelector(
    selector: string,
    options: { onscreen?: boolean } = {},
  ): Promise<(Point & { w: number; h: number }) | null> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    const onscreen = options.onscreen !== false;
    try {
      return await evaluateJson<(Point & { w: number; h: number }) | null>(
        dbg,
        this.tabId,
        `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return null; ${onscreen ? 'if (r.bottom <= 0 || r.top >= (window.innerHeight || 800)) return null;' : ''} return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`,
        false,
      );
    } catch {
      return null;
    }
  }

  /** Find text (link/button-ish) and return a click point. */
  async resolveText(needle: string, options: { onscreen?: boolean } = {}): Promise<Point | null> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    const onscreen = options.onscreen !== false;
    try {
      return await evaluateJson<Point | null>(
        dbg,
        this.tabId,
        `(() => { const want = ${JSON.stringify(needle.toLowerCase())}; const els = [...document.querySelectorAll('a, button, [role="button"], input[type="submit"], input[type="button"]')]; for (const el of els) { const t = (el.innerText || el.value || '').trim().toLowerCase(); if (t && (t === want || t.includes(want))) { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue; ${onscreen ? 'if (r.bottom <= 0 || r.top >= (window.innerHeight || 800)) continue;' : ''} return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; } } return null; })()`,
        false,
      );
    } catch {
      return null;
    }
  }

  /**
   * Resolve a target anywhere on the page, human-scroll it into view when
   * off-screen, and return an on-screen click point (or null).
   */
  async resolveClickPoint(
    resolve: () => Promise<(Point & { w?: number; h?: number }) | null>,
  ): Promise<Point | null> {
    const first = await resolve().catch(() => null);
    if (!first) return null;
    let vh = 800;
    try {
      vh = (await this.scrollState()).vh || 800;
    } catch {
      /* fall through with default */
    }
    if (first.y >= 0 && first.y <= vh) return { x: first.x, y: first.y };
    // Off-screen: wheel toward viewport center like a human would.
    await this.wheel(Math.round(first.y - vh / 2));
    await sleep(300);
    const second = await resolve().catch(() => null);
    if (!second) return null;
    try {
      vh = (await this.scrollState()).vh || 800;
    } catch {
      /* keep previous */
    }
    if (second.y < 0 || second.y > vh) return null;
    return { x: second.x, y: second.y };
  }

  /** Compact list of visible interactive elements for the planner. */
  async listInteractives(limit = 60): Promise<InteractiveElement[]> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    try {
      return await evaluateJson<InteractiveElement[]>(
        dbg,
        this.tabId,
        `(() => { const out = []; const els = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"], [tabindex]'); const cap = ${Math.max(10, Math.min(200, limit))}; for (const el of els) { if (out.length >= cap) break; const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue; const style = getComputedStyle(el); if (style.visibility === 'hidden' || style.display === 'none') continue; let sel = el.tagName.toLowerCase(); if (el.id) sel += '#' + el.id; const text = ((el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '') + '').trim().replace(/\\s+/g, ' ').slice(0, 80); out.push({ tag: el.tagName.toLowerCase(), text, selector: sel, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) }); } return out; })()`,
        false,
      );
    } catch {
      return [];
    }
  }

  /**
   * Wait for the page to finish loading (best-effort, never throws).
   * Returns true when readyState reached complete in time.
   */
  async waitForReady(timeoutMs = 15000): Promise<boolean> {
    const start = Date.now();
    try {
      while (Date.now() - start < timeoutMs) {
        if (this.stopped || !this.attached) return false;
        try {
          const ready = await evaluateJson<string>(
            this.dbg as DebuggerApi,
            this.tabId,
            'document.readyState',
            false,
          );
          if (ready === 'complete' || ready === 'interactive') {
            await sleep(400 + Math.floor(Math.random() * 400));
            return true;
          }
        } catch {
          /* target mid-navigation — keep polling */
        }
        await sleep(250);
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  /** Current scroll position + viewport/page heights. */
  async scrollState(): Promise<{ x: number; y: number; vw: number; vh: number; pw: number; ph: number }> {
    this.assertLive();
    const dbg = this.dbg as DebuggerApi;
    return evaluateJson(
      dbg,
      this.tabId,
      '({ x: window.scrollX, y: window.scrollY, vw: window.innerWidth, vh: window.innerHeight, pw: document.documentElement.scrollWidth, ph: document.documentElement.scrollHeight })',
      false,
    );
  }

  /** Whether the active-tab masquerade is armed in the driven tab. */
  async probePresence(marker: string): Promise<boolean> {
    try {
      this.assertLive();
    } catch {
      return false;
    }
    // Marker is interpolated into evaluated JS: accept identifiers only.
    if (typeof marker !== 'string' || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(marker)) return false;
    const dbg = this.dbg as DebuggerApi;
    try {
      return await evaluateJson<boolean>(dbg, this.tabId, `window.${marker} === true`, false);
    } catch {
      // Target mid-navigation (or gone): treat as unpatched so the agent re-arms.
      return false;
    }
  }

  /** Take a human break: up to a minute of (near) stillness. */
  async takeBreak(onTick?: (remainingMs: number) => void): Promise<number> {
    const total = breakDurationMs(this.rng);
    const driftAt = Date.now() + total * (0.3 + this.rng() * 0.4);
    let drifted = false;
    const end = Date.now() + total;
    while (Date.now() < end) {
      this.assertLive();
      const remaining = end - Date.now();
      onTick?.(remaining);
      // At most one tiny drift mid-break (humans fidget once, then settle).
      if (!drifted && Date.now() >= driftAt) {
        drifted = true;
        try {
          await this.mouseMovePath(planIdleDrift(this.cursor, this.rng));
        } catch {
          break;
        }
      }
      await sleep(Math.min(1000, remaining));
    }
    this.touch();
    return total;
  }
}
