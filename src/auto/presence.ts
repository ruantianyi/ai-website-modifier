/**
 * AI Website Modifier — anonymous auto-browse: active-tab masquerade.
 *
 * The agent drives tabs it never shows: the user keeps working in their own
 * window while the driven tab must still look — to every website script —
 * like the focused, visible, actively-used tab. This module injects a small
 * self-contained patch into the page's MAIN world (the only world page
 * scripts can see):
 *
 * - visibilityState → 'visible', hidden → false (Document.prototype, so the
 *   patch applies retroactively to every reader, whenever it reads);
 * - document.hasFocus() → true (same retroactive trick);
 * - visibilitychange / blur / pagehide listeners suppressed at window
 *   capture (runs before page bubble listeners, regardless of order);
 * - JS-dispatched visibility/blur/pagehide probes swallowed in a wrapped
 *   dispatchEvent (trusted browser events bypass JS wrappers, so only
 *   scripted probes — bot detectors, tests — are silenced; this also
 *   covers window listeners registered before the patch, which capture
 *   suppression alone cannot preempt);
 * - IdleDetector.prototype userState → 'active', screenState → 'unlocked'
 *   (again retroactive for not-yet-created and existing detectors alike).
 *
 * Real input needs no spoofing: the driver replays trusted debugger input,
 * which fires isTrusted events, real user activation, and genuine
 * IdleDetector activity. Patches are per-document and die with navigation,
 * so the agent re-applies after every navigation it observes.
 *
 * Deliberately NOT masked (documented, out of scope): navigator.webdriver
 * (the driver refuses to run when it is true), User-Agent/UA-CH, TLS, IP,
 * and rAF cadence in a fully occluded window (pass
 * --disable-backgrounding-occluded-windows to Chrome to keep rendering).
 */

export const PRESENCE_MARKER_PREFIX = '__awm_';

/** Unpredictable per-run marker: a fixed window key would itself fingerprint us. */
export function createPresenceMarker(): string {
  let rand = '';
  try {
    const cryptoObj = (globalThis as unknown as { crypto?: { getRandomValues?: (a: Uint32Array) => void } }).crypto;
    if (cryptoObj?.getRandomValues) {
      const buf = new Uint32Array(2);
      cryptoObj.getRandomValues(buf);
      rand = `${buf[0].toString(36)}${buf[1].toString(36)}`;
    }
  } catch {
    /* fall through to Math.random */
  }
  if (!rand) rand = `${Math.floor(Math.random() * 36 ** 8).toString(36)}`;
  return `${PRESENCE_MARKER_PREFIX}${rand}`;
}

/**
 * Runs in the page MAIN world via scripting.executeScript. MUST stay fully
 * self-contained: no imports, no module references, no chrome.* usage —
 * the function source is serialized into the target. The marker arrives as
 * an argument (same serialization), never as a module-level literal.
 */
export function applyPresencePatch(marker: string): void {
  try {
    if (typeof marker !== 'string' || !marker) return;
    const w = window as unknown as Record<string, unknown>;
    if (w[marker] === true) return;

    // 1. Visibility + focus: prototype getters cover every present and
    // future reader in this heap, whenever the read happens.
    // Aligned: patch whenever the descriptor is missing or configurable.
    // A partial patch (hidden:false + visibilityState:'hidden') would be
    // more detectable than none, so both branches share one rule; when the
    // prototype is locked, fall back to the document instance (own
    // properties shadow the prototype for this document's readers).
    const patchGetter = (name: string, value: unknown): void => {
      try {
        const proto = Document.prototype as unknown as Record<string, unknown>;
        if (Object.getOwnPropertyDescriptor(proto, name)?.configurable !== false) {
          Object.defineProperty(proto, name, { configurable: true, get: () => value });
          return;
        }
      } catch {
        /* try the instance below */
      }
      try {
        const doc = document as unknown as Record<string, unknown>;
        if (Object.getOwnPropertyDescriptor(doc, name)?.configurable !== false) {
          Object.defineProperty(doc, name, { configurable: true, get: () => value });
        }
      } catch {
        /* best effort */
      }
    };
    patchGetter('visibilityState', 'visible');
    patchGetter('hidden', false);
    try {
      const proto = Document.prototype as unknown as {
        hasFocus?: unknown;
      };
      const current = proto.hasFocus as unknown as
        | ((this: Document) => boolean)
        | undefined;
      const stamped = current as unknown as { __awmPatched?: unknown };
      if (typeof current === 'function' && (!stamped || stamped.__awmPatched !== true)) {
        const patched = function (this: Document): boolean {
          return true;
        };
        (patched as unknown as { __awmPatched: unknown }).__awmPatched = true;
        proto.hasFocus = patched;
      }
    } catch {
      /* best effort */
    }

    // 2. Swallow background-revealing events at window capture: capture
    // listeners run before page bubble listeners no matter who registered
    // first. The tab is agent-driven, so the site must never see it blur.
    // (No synthetic focus dispatch: a focus event on a background tab is
    // itself suspicious, and hasFocus() already covers state readers.)
    try {
      const suppress = (e: Event): void => {
        e.stopImmediatePropagation();
      };
      for (const type of ['visibilitychange', 'webkitvisibilitychange', 'blur', 'pagehide']) {
        window.addEventListener(type, suppress, true);
      }
    } catch {
      /* best effort */
    }

    // 2b. Swallow scripted background probes at dispatch: window listeners
    // registered before this patch (same target + phase) fire before the
    // capture suppressor above, so a bare stopImmediatePropagation cannot
    // hide synthetic dispatches from them. Wrapping dispatchEvent closes
    // that hole for script-initiated events; trusted browser delivery
    // bypasses JS wrappers and is unaffected.
    try {
      const ET = EventTarget.prototype as unknown as {
        dispatchEvent?: (this: EventTarget, e: Event) => boolean;
      };
      const orig = ET.dispatchEvent;
      const stamped = orig as unknown as { __awmDispatchPatched?: unknown };
      if (typeof orig === 'function' && (!stamped || stamped.__awmDispatchPatched !== true)) {
        const SWALLOWED = ['visibilitychange', 'webkitvisibilitychange', 'blur', 'pagehide'];
        const wrapped = function (this: EventTarget, e: Event): boolean {
          try {
            const target = this as unknown as { nodeType?: unknown };
            const isWinDoc =
              this === (window as unknown as EventTarget) ||
              this === (document as unknown as EventTarget) ||
              target.nodeType === 9;
            if (isWinDoc && e && SWALLOWED.indexOf((e as Event).type) !== -1) {
              return true;
            }
          } catch {
            /* fall through to the original */
          }
          return (orig as (this: EventTarget, e: Event) => boolean).call(this, e);
        };
        (wrapped as unknown as { __awmDispatchPatched: unknown }).__awmDispatchPatched = true;
        ET.dispatchEvent = wrapped as (this: EventTarget, e: Event) => boolean;
      }
    } catch {
      /* best effort */
    }

    // 3. Idle Detection API: prototype getters are retroactive for existing
    // detector instances and future ones alike.
    try {
      const Idle = (
        window as unknown as {
          IdleDetector?: { prototype?: Record<string | symbol, unknown> };
        }
      ).IdleDetector;
      const idleProto = Idle?.prototype;
      if (idleProto) {
        if (Object.getOwnPropertyDescriptor(idleProto, 'userState')?.configurable !== false) {
          Object.defineProperty(idleProto, 'userState', {
            configurable: true,
            get: () => 'active',
          });
        }
        if (Object.getOwnPropertyDescriptor(idleProto, 'screenState')?.configurable !== false) {
          Object.defineProperty(idleProto, 'screenState', {
            configurable: true,
            get: () => 'unlocked',
          });
        }
      }
    } catch {
      /* API absent — nothing to patch */
    }

    try {
      Object.defineProperty(window, marker, { value: true, configurable: true });
    } catch {
      /* already marked */
    }
  } catch {
    /* never break the host page */
  }
}

/** Serializable source of the patch (single source of truth with the above). */
export function buildPresenceSource(marker: string = `${PRESENCE_MARKER_PREFIX}selftest`): string {
  return `(${applyPresencePatch.toString()})(${JSON.stringify(marker)});`;
}

interface ScriptingApi {
  executeScript?: (injection: {
    target: { tabId: number };
    world?: string;
    injectImmediately?: boolean;
    func: (marker: string) => void;
    args?: unknown[];
  }) => Promise<unknown[]>;
}

function defaultScripting(): ScriptingApi | null {
  const g = globalThis as unknown as {
    chrome?: { scripting?: ScriptingApi };
    browser?: { scripting?: ScriptingApi };
  };
  return g.chrome?.scripting ?? g.browser?.scripting ?? null;
}

/** scripting.executeScript exists in this host (absent in some browsers). */
export function isPresenceSupported(scripting?: ScriptingApi | null): boolean {
  const api = scripting ?? defaultScripting();
  return typeof api?.executeScript === 'function';
}

/**
 * Apply the presence patch to a tab's MAIN world. Idempotent per document
 * (the marker short-circuits repeats). Resolves 'unsupported' where the
 * scripting API is missing — callers treat that as graceful degradation,
 * never fatal.
 */
export async function enforcePresence(
  tabId: number,
  scripting?: ScriptingApi | null,
  marker: string = `${PRESENCE_MARKER_PREFIX}default`,
): Promise<'applied' | 'unsupported' | 'failed'> {
  const api = scripting ?? defaultScripting();
  if (!api || typeof api.executeScript !== 'function') return 'unsupported';
  try {
    await api.executeScript({
      target: { tabId },
      world: 'MAIN',
      injectImmediately: true,
      func: applyPresencePatch,
      args: [marker],
    });
    return 'applied';
  } catch {
    return 'failed';
  }
}
