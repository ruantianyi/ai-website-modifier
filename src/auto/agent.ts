/**
 * AI Website Modifier  - anonymous auto-browse: AI planner loop.
 *
 * Runs one autonomous session at a time: observe the driven tab, ask the
 * configured AI what to do next, execute exactly one human-driven action,
 * repeat until done. Every action replays through DriveSession (trusted
 * debugger input + human motion), tabs live in their own "AI Browse" tab
 * group, and the session takes human-like breaks (up to a minute every
 * 5-15 minutes).
 *
 * Safety rails (hard rules, also in the planner prompt):
 *  - Never touch password or file inputs, never submit logins/payments.
 *  - Never attempt captchas (pause and report instead).
 *  - Never exfiltrate page content anywhere except the session log.
 *  - Bounded: max steps, max wall-clock, stop flag honored every step.
 */

import { generateAuto, listConfiguredProviders, PROVIDER_META } from '../ai/providers.js';
import type { ChatMessage, ProviderId } from '../ai/providers.js';
import { DriveSession, AutoBrowseError } from './driver.js';
import {
  closeOwnedTab,
  openGroupedTab,
  ownedTabIds,
  tabUrl,
} from './group.js';
import { createPresenceMarker, enforcePresence } from './presence.js';
import { mulberry32, nextBreakInMs, randomSeed, thinkPauseMs, type Rng } from './human.js';

export interface AutoTask {
  goal: string;
  startUrl?: string;
  maxSteps?: number;
  /** Close agent tabs when the goal completes. Default false (keep for review). */
  closeOnDone?: boolean;
  /** Pinned cloud provider for the planner (absent = current behaviour). */
  engine?: { providerId?: string; model?: string };
}

export type AutoAction =
  | { action: 'goto'; url: string; reason?: string }
  | { action: 'click'; selector: string; reason?: string }
  | { action: 'click_text'; text: string; reason?: string }
  | { action: 'type'; selector: string; text: string; mode?: 'human' | 'fast' | 'paste'; reason?: string }
  | { action: 'scroll'; pixels: number; reason?: string }
  | { action: 'wait'; ms: number; reason?: string }
  | { action: 'back'; reason?: string }
  | { action: 'open_tab'; url: string; reason?: string }
  | { action: 'close_tab'; reason?: string }
  | { action: 'done'; summary: string };

export interface AutoLogEntry {
  at: number;
  kind: 'plan' | 'action' | 'result' | 'break' | 'info' | 'error';
  text: string;
}

export type AutoStatus = 'idle' | 'running' | 'paused' | 'done' | 'error' | 'stopped';

export interface AutoSessionState {
  status: AutoStatus;
  goal: string;
  startedAt: number;
  steps: number;
  currentUrl: string | null;
  log: AutoLogEntry[];
  error?: string;
  /** Per-run presence marker (random: a fixed window key would fingerprint us). */
  presenceMarker?: string;
}

const STATE_KEY = 'awm_auto_state';
const STOP_KEY = 'awm_auto_stop';
const MAX_LOG = 120;
const DEFAULT_MAX_STEPS = 40;
const HARD_MAX_STEPS = 200;
const MAX_WALL_MS = 45 * 60 * 1000;

function storageArea(): {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
} | null {
  const g = globalThis as unknown as {
    browser?: { storage?: { local?: { get(k: string | string[]): Promise<Record<string, unknown>>; set(i: Record<string, unknown>): Promise<void>; remove(k: string | string[]): Promise<void> } } };
    chrome?: { storage?: { local?: { get(k: string | string[]): Promise<Record<string, unknown>>; set(i: Record<string, unknown>): Promise<void>; remove(k: string | string[]): Promise<void> } } };
  };
  return g.browser?.storage?.local ?? g.chrome?.storage?.local ?? null;
}

async function readState(): Promise<AutoSessionState> {
  const fallback: AutoSessionState = {
    status: 'idle',
    goal: '',
    startedAt: 0,
    steps: 0,
    currentUrl: null,
    log: [],
  };
  try {
    const area = storageArea();
    if (!area) return fallback;
    const out = await area.get(STATE_KEY);
    const s = out[STATE_KEY] as Partial<AutoSessionState> | undefined;
    if (!s || typeof s !== 'object') return fallback;
    return {
      status: (s.status as AutoStatus) ?? 'idle',
      goal: typeof s.goal === 'string' ? s.goal : '',
      startedAt: typeof s.startedAt === 'number' ? s.startedAt : 0,
      steps: typeof s.steps === 'number' ? s.steps : 0,
      currentUrl: typeof s.currentUrl === 'string' ? s.currentUrl : null,
      log: Array.isArray(s.log) ? (s.log as AutoLogEntry[]).slice(-MAX_LOG) : [],
      ...(typeof s.error === 'string' ? { error: s.error } : {}),
      ...(typeof s.presenceMarker === 'string' ? { presenceMarker: s.presenceMarker } : {}),
    };
  } catch {
    return fallback;
  }
}

async function writeState(state: AutoSessionState): Promise<void> {
  try {
    await storageArea()?.set({ [STATE_KEY]: { ...state, log: state.log.slice(-MAX_LOG) } });
  } catch {
    /* state is best-effort */
  }
}

async function tabsSend(tabId: number, message: Record<string, unknown>): Promise<void> {
  const g = globalThis as unknown as {
    browser?: { tabs?: { sendMessage?: (id: number, m: unknown) => Promise<unknown> } };
    chrome?: { tabs?: { sendMessage?: (...a: unknown[]) => unknown } };
  };
  try {
    if (g.browser?.tabs?.sendMessage) {
      await g.browser.tabs.sendMessage(tabId, message);
      return;
    }
    const chromeTabs = g.chrome?.tabs;
    const send = chromeTabs?.sendMessage;
    if (chromeTabs && typeof send === 'function') await send.call(chromeTabs, tabId, message);
  } catch {
    /* content script absent - driving still works via debugger */
  }
}

const PLANNER_SYSTEM = `You are the planner for a private browsing agent. The user gave a goal; you see the current page as a list of interactive elements. Reply with ONE JSON action only, no prose, no fences: {"action":"...","reason":"..."} plus action params.

Actions: goto{url} | click{selector} | click_text{text} | type{selector,text,mode?} (mode human|fast|paste) | scroll{pixels} | wait{ms<=8000} | back{} | open_tab{url} | close_tab{} | done{summary}.

Hard rules:
- Stay on task-relevant pages; prefer finishing over exploring.
- Use click_text for buttons/links by their visible text; use selector only from the observed list.
- Type only into search boxes, forms you were asked to fill, and address inputs. NEVER into password or file inputs, NEVER submit logins, payments, or personal data.
- NEVER attempt captchas or bot challenges: if one blocks you, reply done with a summary saying a captcha needs the human.
- If the page already shows the answer, reply done with the answer as summary.
- Keep summaries short (2-4 sentences).`;

/** Extract the first {...} JSON object from model text (fence-tolerant). */
export function extractActionJson(text: string): Record<string, unknown> | null {
  const stripped = text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(stripped.slice(start, end + 1)) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

const VALID_ACTIONS = new Set([
  'goto',
  'click',
  'click_text',
  'type',
  'scroll',
  'wait',
  'back',
  'open_tab',
  'close_tab',
  'done',
]);

export function coerceAction(raw: Record<string, unknown>): AutoAction | null {
  if (typeof raw.action !== 'string' || !VALID_ACTIONS.has(raw.action)) return null;
  const reason = typeof raw.reason === 'string' ? raw.reason.slice(0, 300) : undefined;
  const withReason = <T extends AutoAction>(o: T): T => (reason ? { ...o, reason } : o);
  switch (raw.action) {
    case 'goto':
      return typeof raw.url === 'string' && raw.url.trim()
        ? withReason({ action: 'goto', url: raw.url.trim().slice(0, 2000) })
        : null;
    case 'click':
      return typeof raw.selector === 'string' && raw.selector.trim()
        ? withReason({ action: 'click', selector: raw.selector.trim().slice(0, 500) })
        : null;
    case 'click_text':
      return typeof raw.text === 'string' && raw.text.trim()
        ? withReason({ action: 'click_text', text: raw.text.trim().slice(0, 200) })
        : null;
    case 'type':
      if (typeof raw.selector !== 'string' || typeof raw.text !== 'string') return null;
      if (raw.text.length > 4000) return null;
      const mode = raw.mode === 'fast' || raw.mode === 'paste' ? raw.mode : 'human';
      return withReason({ action: 'type', selector: raw.selector.trim().slice(0, 500), text: raw.text, mode });
    case 'scroll':
      return typeof raw.pixels === 'number' && Number.isFinite(raw.pixels)
        ? withReason({ action: 'scroll', pixels: Math.max(-4000, Math.min(4000, Math.round(raw.pixels))) })
        : null;
    case 'wait':
      return typeof raw.ms === 'number' && Number.isFinite(raw.ms)
        ? withReason({ action: 'wait', ms: Math.max(200, Math.min(8000, Math.round(raw.ms))) })
        : null;
    case 'back':
      return withReason({ action: 'back' });
    case 'open_tab':
      return typeof raw.url === 'string' && raw.url.trim()
        ? withReason({ action: 'open_tab', url: raw.url.trim().slice(0, 2000) })
        : null;
    case 'close_tab':
      return withReason({ action: 'close_tab' });
    case 'done':
      return withReason({
        action: 'done',
        summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 1000) : 'Done.',
      });
    default:
      return null;
  }
}

/** Guard: refuse password/file inputs even if the planner asks. */
async function isForbiddenField(session: DriveSession, selector: string): Promise<boolean> {
  try {
    const info = await session.resolveField(selector);
    if (!info) return false;
    const type = (info.type || '').toLowerCase();
    return type === 'password' || type === 'file';
  } catch {
    return false;
  }
}

let active: AutoRunner | null = null;

export function getActiveRunner(): AutoRunner | null {
  return active;
}

export async function getAutoState(): Promise<AutoSessionState> {
  if (active) return active.snapshot();
  return readState();
}

export async function requestAutoStop(): Promise<void> {
  try {
    await storageArea()?.set({ [STOP_KEY]: Date.now() });
  } catch {
    /* ignore */
  }
  active?.stop();
}

async function stopRequested(since: number): Promise<boolean> {
  try {
    const out = await storageArea()?.get(STOP_KEY);
    const at = out?.[STOP_KEY];
    return typeof at === 'number' && at >= since;
  } catch {
    return false;
  }
}

export class AutoRunner {
  private readonly task: AutoTask;
  private readonly rng: Rng;
  private state: AutoSessionState;
  private session: DriveSession | null = null;
  private tabId = 0;
  private stopFlag = false;
  private nextBreakAt = 0;
  private history: string[] = [];
  private readonly presenceMarker: string;

  constructor(task: AutoTask) {
    this.task = {
      ...task,
      maxSteps: Math.max(1, Math.min(HARD_MAX_STEPS, task.maxSteps ?? DEFAULT_MAX_STEPS)),
    };
    this.rng = mulberry32(randomSeed());
    this.presenceMarker = createPresenceMarker();
    this.state = {
      status: 'idle',
      goal: task.goal,
      startedAt: 0,
      steps: 0,
      currentUrl: null,
      log: [],
      presenceMarker: this.presenceMarker,
    };
  }

  snapshot(): AutoSessionState {
    return { ...this.state, log: [...this.state.log] };
  }

  stop(): void {
    this.stopFlag = true;
  }

  /**
   * Run a fixed action script without the LLM planner (macros, demos, and
   * AI-free end-to-end tests). Opens its own grouped tab and drives it.
   */
  async runScript(startUrl: string, actions: AutoAction[]): Promise<string[]> {
    if (active) throw new AutoBrowseError('An auto-browse session is already running.');
    active = this;
    const outcomes: string[] = [];
    try {
      this.state = {
        status: 'running',
        goal: `script (${actions.length} steps)`,
        startedAt: Date.now(),
        steps: 0,
        currentUrl: null,
        log: [],
        presenceMarker: this.presenceMarker,
      };
      await writeState(this.state);
      const first = await openGroupedTab(startUrl, false);
      await this.attachToTab(first);
      for (const action of actions) {
        if (this.stopFlag) {
          outcomes.push('stopped');
          break;
        }
        const outcome = await this.execute(action).catch((err: unknown) =>
          err instanceof Error ? `error: ${err.message}` : `error: ${String(err)}`,
        );
        outcomes.push(outcome);
        this.state.steps++;
        await this.log('action', `${action.action}: ${outcome.slice(0, 300)}`);
      }
      this.state.status = 'done';
      await writeState(this.state);
      return outcomes;
    } finally {
      if (this.session) {
        try {
          await tabsSend(this.tabId, { type: 'AWM_AUTOMATION_STOP', tabId: this.tabId });
        } catch {
          /* ignore */
        }
        await this.session.stop().catch(() => undefined);
        this.session = null;
      }
      if (active === this) active = null;
    }
  }

  private async log(kind: AutoLogEntry['kind'], text: string): Promise<void> {
    this.state.log.push({ at: Date.now(), kind, text: text.slice(0, 600) });
    if (this.state.log.length > MAX_LOG) this.state.log.splice(0, this.state.log.length - MAX_LOG);
    await writeState(this.state);
  }

  /**
   * Attach driving to a tab WITHOUT activating it: the user keeps their own
   * focused window while the site sees a focused, visible, active tab
   * (see presence.ts). Never call tabs.update({active}) here - stealing
   * focus is exactly what the masquerade exists to avoid.
   */
  private async attachToTab(tabId: number): Promise<void> {
    if (this.session) {
      try {
        await tabsSend(this.tabId, { type: 'AWM_AUTOMATION_STOP', tabId: this.tabId });
      } catch {
        /* ignore */
      }
      await this.session.stop().catch(() => undefined);
      this.session = null;
    }
    this.tabId = tabId;
    // Arm the active-tab masquerade before the first observation so the
    // page never sees a backgrounded tab - best effort, never fatal.
    const armed = await enforcePresence(tabId, null, this.presenceMarker).catch(
      () => 'failed' as const,
    );
    if (armed !== 'applied') {
      await this.log('error', `Presence masquerade ${armed} on attach; site may see a background tab.`);
    }
    // Wait for the content script (fresh tabs inject async) BEFORE telling
    // it to suspend - otherwise START is lost and artifacts leak in.
    const start = Date.now();
    while (Date.now() - start < 8000) {
      try {
        await tabsSend(tabId, { type: 'AWM_PING' });
        break;
      } catch {
        await sleep(300);
      }
    }
    try {
      await tabsSend(tabId, { type: 'AWM_AUTOMATION_START', tabId });
    } catch {
      /* content script may be absent; driving still works */
    }
    const session = new DriveSession(tabId, { seed: Math.floor(this.rng() * 4294967296) });
    await session.start();
    this.session = session;
    await session.waitForReady().catch(() => false);
  }

  private async plan(observation: string): Promise<AutoAction> {
    const configured = await listConfiguredProviders().catch(() => []);
    // Planning needs a capable model: cloud first, local as fallback.
    const cloud = configured.filter((p) => {
      try {
        return PROVIDER_META[p].needsKey;
      } catch {
        return true;
      }
    });
    const local = configured.filter((p) => !cloud.includes(p));
    const messages: ChatMessage[] = [
      { role: 'system', content: PLANNER_SYSTEM },
      {
        role: 'user',
        content:
          `Goal: ${this.task.goal.slice(0, 1000)}
` +
          `Step ${this.state.steps + 1} of ${this.task.maxSteps}.
${observation}
` +
          (this.history.length > 0 ? `Recent: ${this.history.slice(-6).join(' | ')}
` : '') +
          'Reply with ONE JSON action only.',
      },
    ];
    let lastErr = '';
    const pinned = this.task.engine?.providerId;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await generateAuto(
          messages,
          pinned
            ? {
                preferredOrder: [pinned as ProviderId, ...cloud.filter((p) => p !== pinned), ...local.filter((p) => p !== pinned)],
                ...(this.task.engine?.model ? { model: this.task.engine.model } : {}),
                temperature: 0.2,
                maxTokens: 600,
              }
            : {
                preferredOrder: [...cloud, ...local],
                temperature: 0.2,
                maxTokens: 600,
              },
        );
        const raw = extractActionJson(res.text);
        const action = raw ? coerceAction(raw) : null;
        if (action) return action;
        lastErr = 'unparseable planner output';
        messages.push({
          role: 'user',
          content: 'Your last reply was not a valid single JSON action. Reply again with JSON only.',
        });
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        break;
      }
    }
    throw new AutoBrowseError(`The planner failed (${lastErr}). Add a cloud AI key for reliable planning.`);
  }

  private describeElements(
    els: Array<{ tag: string; text: string; selector: string; x: number; y: number }>,
  ): string {
    if (els.length === 0) return 'No interactive elements observed.';
    return els
      .slice(0, 40)
      .map((e, i) => `${i + 1}. <${e.tag}> "${e.text || '(no text)'}" [${e.selector}] @${e.x},${e.y}`)
      .join('\n');
  }

  private async execute(action: AutoAction): Promise<string> {
    const session = this.session;
    if (!session) throw new AutoBrowseError('No driven tab.');
    switch (action.action) {
      case 'goto': {
        const url = /^https?:\/\//i.test(action.url) ? action.url : `https://${action.url}`;
        const id = await openGroupedTab(url, false);
        await this.attachToTab(id);
        await sleep(2500);
        return `opened ${url}`;
      }
      case 'open_tab': {
        const url = /^https?:\/\//i.test(action.url) ? action.url : `https://${action.url}`;
        const id = await openGroupedTab(url, false);
        return `opened background tab ${url} (id ${id})`;
      }
      case 'close_tab': {
        await session.stop().catch(() => undefined);
        this.session = null;
        await closeOwnedTab(this.tabId);
        const rest = ownedTabIds();
        if (rest.length > 0) {
          await this.attachToTab(rest[rest.length - 1]);
          return 'closed tab, switched to another agent tab';
        }
        return 'closed tab (no agent tabs left)';
      }
      case 'click': {
        const pt = await session.resolveClickPoint(() =>
          session.resolveSelector(action.selector, { onscreen: false }),
        );
        if (!pt) return `miss: selector not found (${action.selector})`;
        await session.click(pt);
        await session.waitForReady(10000).catch(() => false);
        return `clicked ${action.selector}`;
      }
      case 'click_text': {
        const pt = await session.resolveClickPoint(() =>
          session.resolveText(action.text, { onscreen: false }),
        );
        if (!pt) return `miss: text not found ("${action.text}")`;
        await session.click(pt);
        await session.waitForReady(10000).catch(() => false);
        return `clicked "${action.text}"`;
      }
      case 'type': {
        if (await isForbiddenField(session, action.selector)) {
          return 'refused: password/file fields are off-limits';
        }
        const pt = await session.resolveSelector(action.selector);
        if (!pt) return `miss: field not found (${action.selector})`;
        if (action.mode === 'paste') {
          await session.click(pt);
          await sleep(200);
          await session.paste(action.text);
        } else {
          await session.clickType(pt, action.text, action.mode ?? 'human');
        }
        return `typed ${action.text.length} chars (${action.mode ?? 'human'})`;
      }
      case 'scroll':
        await session.wheel(action.pixels);
        return `scrolled ${action.pixels}px`;
      case 'wait':
        await sleep(action.ms);
        return `waited ${action.ms}ms`;
      case 'back':
        await session.pressBack();
        await session.waitForReady(10000).catch(() => false);
        return 'pressed Alt+Left (back)';
      case 'done':
        return `done: ${action.summary}`;
    }
  }

  async run(): Promise<AutoSessionState> {
    if (active) throw new AutoBrowseError('An auto-browse session is already running.');
    active = this;
    this.state = {
      status: 'running',
      goal: this.task.goal,
      startedAt: Date.now(),
      steps: 0,
      currentUrl: null,
      log: [],
      presenceMarker: this.presenceMarker,
    };
    this.nextBreakAt = Date.now() + nextBreakInMs(this.rng);
    await writeState(this.state);
    try {
      await this.log('info', `Goal: ${this.task.goal.slice(0, 300)}`);
      const startUrl = this.task.startUrl?.trim() || 'https://www.google.com';
      const first = await openGroupedTab(startUrl, false);
      await this.attachToTab(first);
      await sleep(2500);

      while (this.state.steps < (this.task.maxSteps ?? DEFAULT_MAX_STEPS)) {
        if (this.stopFlag || (await stopRequested(this.state.startedAt))) {
          this.state.status = 'stopped';
          await this.log('info', 'Stopped by user.');
          break;
        }
        if (Date.now() - this.state.startedAt > MAX_WALL_MS) {
          this.state.status = 'stopped';
          await this.log('info', 'Wall-clock limit reached (45 min). Stopping.');
          break;
        }
        // Human break: up to a minute, every 5-15 minutes.
        if (Date.now() >= this.nextBreakAt && this.session) {
          this.state.status = 'paused';
          await writeState(this.state);
          await this.log('break', 'Taking a human-like break...');
          const took = await this.session.takeBreak().catch(() => 0);
          await this.log('break', `Break over (${Math.round(took / 1000)}s). Resuming.`);
          this.nextBreakAt = Date.now() + nextBreakInMs(this.rng);
          this.state.status = 'running';
        }

        const session = this.session;
        if (!session) {
          this.state.status = 'error';
          this.state.error = 'No driven tab (all agent tabs closed?).';
          break;
        }
        const url = (await tabUrl(this.tabId)) ?? '(unknown url)';
        this.state.currentUrl = url;
        // Re-arm the masquerade whenever it is missing. Patches die with
        // the document — including same-URL reloads, which a URL-equality
        // gate would miss — so probe every iteration (one cheap evaluate)
        // instead of tracking URLs.
        const armed = await session.probePresence(this.presenceMarker).catch(() => false);
        if (!armed) {
          const result = await enforcePresence(this.tabId, null, this.presenceMarker).catch(
            () => 'failed' as const,
          );
          if (result !== 'applied') {
            await this.log('error', `Presence masquerade ${result}; site may see a background tab.`);
          }
        }
        await sleep(thinkPauseMs(this.rng) / 2);
        const els = await session.listInteractives(60).catch(() => []);
        const scroll = await session.scrollState().catch(() => null);
        const observation =
          `URL: ${url}
` +
          (scroll ? `Scroll: y=${scroll.y}/${scroll.ph - scroll.vh} viewport=${scroll.vw}x${scroll.vh}
` : '') +
          `Interactive elements:
${this.describeElements(els)}`;
        const action = await this.plan(observation);
        await this.log(
          'plan',
          `${action.action}${action.action !== 'done' && 'reason' in action && action.reason ? ` - ${action.reason}` : ''}`,
        );
        if (action.action === 'done') {
          this.state.status = 'done';
          await this.log('result', action.summary);
          break;
        }
        const outcome = await this.execute(action).catch((err: unknown) =>
          err instanceof Error ? `error: ${err.message}` : `error: ${String(err)}`,
        );
        // Fatal session failures (dead debugger, stopped session) end the
        // run instead of burning the step budget on a dead tab.
        if (/error:.*(stopped|detached|Debugger|no driven|no target tab)/i.test(outcome)) {
          this.state.status = 'error';
          this.state.error = outcome;
          await this.log('error', outcome);
          break;
        }
        this.history.push(`${action.action} -> ${outcome.slice(0, 120)}`);
        this.state.steps++;
        await this.log('action', `${action.action}: ${outcome.slice(0, 300)}`);
        await writeState(this.state);
        await sleep(thinkPauseMs(this.rng));
      }

      if (this.state.status === 'running') {
        this.state.status = 'done';
        await this.log('info', 'Step budget reached.');
      }
    } catch (err) {
      this.state.status = 'error';
      this.state.error = err instanceof Error ? err.message : String(err);
      await this.log('error', this.state.error);
    } finally {
      if (this.session) {
        try {
          await tabsSend(this.tabId, { type: 'AWM_AUTOMATION_STOP', tabId: this.tabId });
        } catch {
          /* ignore */
        }
        await this.session.stop().catch(() => undefined);
        this.session = null;
      }
      if (this.task.closeOnDone && (this.state.status === 'done' || this.state.status === 'stopped')) {
        const ids = ownedTabIds();
        for (const id of ids) {
          try {
            await tabsSend(id, { type: 'AWM_AUTOMATION_STOP' });
          } catch {
            /* ignore */
          }
        }
        const { closeAllOwnedTabs } = await import('./group.js');
        await closeAllOwnedTabs().catch(() => undefined);
      }
      try {
        await storageArea()?.remove(STOP_KEY);
      } catch {
        /* ignore */
      }
      await writeState(this.state);
      if (active === this) active = null;
    }
    return this.snapshot();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
