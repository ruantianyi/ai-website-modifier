/**
 * AI Website Modifier — content-script entry.
 *
 * Wires the picker, snapshot, screenshot helper, style/version appliers,
 * heal probe, and clutter hider to background/popup commands. Restores
 * persisted styles on load. The double-injection guard makes re-execution
 * (e.g. after an extension reload) safe.
 */

import { detectClutter, scoreVisionCandidates } from '../adblock/detector.js';
import { browserDom, checkForBreakage } from '../safety/checker.js';
import { isTabSuspended, suspendTab, unsuspendTab } from '../shared/suspendedTabs.js';
import { cosmeticKeyFor } from '../storage/keys.js';
import { ClutterHider } from './clutter-hider.js';
import { startDashboardBridge } from './dashboard-bridge.js';
import { createHealWatcher, probeSelectors, type HealWatcher } from './heal-probe.js';
import { onMessage, sendToBackground } from './messages.js';
import { ElementPicker } from './picker.js';
import { requestScreenshot } from './screenshot.js';
import { captureSnapshot } from './snapshot.js';
import { awmStorage } from './storage.js';
import { StyleApplier, type CssScope } from './style-applier.js';
import { VersionApplier, type VersionScope } from './version-applier.js';

declare global {
  interface Window {
    __AWM_CONTENT_LOADED__?: boolean;
  }
}

if (window.__AWM_CONTENT_LOADED__ !== true) {
  window.__AWM_CONTENT_LOADED__ = true;
  main();
}

function main(): void {
  const styles = new StyleApplier();
  const versions = new VersionApplier(styles);
  const clutter = new ClutterHider();
  startDashboardBridge();
  let picker: ElementPicker | null = null;
  let watcher: HealWatcher | null = null;
  let ownTabId: number | null = null;

  const restore = (): void => {
    // Driven tabs stay suspended across same-tab navigations (which reload
    // this script): check the persisted registry before injecting anything.
    void (async () => {
      try {
        const g = globalThis as unknown as {
          chrome?: { tabs?: { getCurrent?: (cb: (t: { id?: number }) => void) => void } };
        };
        const tab: { id?: number } | null = await new Promise((resolve) => {
          try {
            const chromeTabs = g.chrome?.tabs;
            const get = chromeTabs?.getCurrent;
            if (!chromeTabs || typeof get !== 'function') {
              resolve(null);
              return;
            }
            get.call(chromeTabs, (t) => resolve(t ?? null));
          } catch {
            resolve(null);
          }
        });
        if (tab && typeof tab.id === 'number') {
          ownTabId = tab.id;
          if (await isTabSuspended(tab.id)) styles.suspended = true;
        }
      } catch {
        /* fall through to normal restore */
      }
      styles.refresh().catch(() => undefined);
    })();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', restore, { once: true });
  } else {
    restore();
  }

  onMessage(async (message) => {
    switch (message.type) {
      case 'AWM_PING':
        return { alive: true, url: window.location.href };
      case 'AWM_PICK_START': {
        picker?.cancel();
        picker = new ElementPicker({
          onPick: () => {
            picker = null;
          },
          onCancel: () => {
            picker = null;
          },
        });
        picker.start();
        return { started: picker.active };
      }
      case 'AWM_PICK_STOP': {
        picker?.cancel();
        picker = null;
        return { stopped: true };
      }
      case 'AWM_SNAPSHOT': {
        const maxChars = typeof message.maxChars === 'number' ? message.maxChars : undefined;
        return captureSnapshot(maxChars === undefined ? {} : { maxChars });
      }
      case 'AWM_SCREENSHOT': {
        const format = message.format === 'jpeg' ? 'jpeg' : 'png';
        const quality = typeof message.quality === 'number' ? message.quality : 92;
        return requestScreenshot({ format, quality });
      }
      case 'AWM_APPLY_CSS': {
        if (!isCssScope(message.scope) || typeof message.css !== 'string') {
          throw new Error('AWM_APPLY_CSS requires { scope, css }.');
        }
        return styles.apply(message.scope, message.css);
      }
      case 'AWM_PREVIEW_CSS': {
        if (typeof message.css !== 'string') throw new Error('AWM_PREVIEW_CSS requires { css }.');
        return styles.preview(message.css);
      }
      case 'AWM_CLEAR_PREVIEW': {
        styles.clearPreview();
        return { cleared: true };
      }
      case 'AWM_REMOVE_CSS': {
        if (!isCssScope(message.scope)) throw new Error('AWM_REMOVE_CSS requires { scope }.');
        await styles.remove(message.scope);
        return { removed: message.scope };
      }
      case 'AWM_GET_ACTIVE':
        return styles.getActive();
      case 'AWM_REFRESH':
        return styles.refresh();
      case 'AWM_AUTOMATION_START': {
        styles.suspended = true;
        // The background passes our tab id explicitly (getCurrent may not
        // have resolved yet on fresh tabs — never depend on boot timing).
        const startId = typeof message.tabId === 'number' ? message.tabId : ownTabId;
        if (startId !== null) {
          ownTabId = startId;
          await suspendTab(startId).catch(() => undefined);
        }
        if (picker?.active) picker.cancel();
        clutter.clear();
        clutter.dispose();
        await styles.refresh();
        watcher?.dispose();
        watcher = null;
        return { suspended: true };
      }
      case 'AWM_AUTOMATION_STOP': {
        styles.suspended = false;
        const stopId = typeof message.tabId === 'number' ? message.tabId : ownTabId;
        if (stopId !== null) {
          ownTabId = stopId;
          await unsuspendTab(stopId).catch(() => undefined);
        }
        return styles.refresh();
      }
      case 'AWM_PROBE': {
        if (!Array.isArray(message.selectors)) throw new Error('AWM_PROBE requires { selectors: string[] }.');
        return probeSelectors(message.selectors.filter((entry): entry is string => typeof entry === 'string'));
      }
      case 'AWM_WATCH_START': {
        if (!Array.isArray(message.selectors)) {
          throw new Error('AWM_WATCH_START requires { selectors: string[] }.');
        }
        watcher?.dispose();
        const selectors = message.selectors.filter((entry): entry is string => typeof entry === 'string');
        watcher = createHealWatcher(selectors, (outcomes) => {
          sendToBackground({ type: 'AWM_HEAL_REPORT', url: window.location.href, outcomes }, 5000).catch(
            () => undefined,
          );
        });
        return watcher.checkNow();
      }
      case 'AWM_WATCH_STOP': {
        watcher?.dispose();
        watcher = null;
        return { stopped: true };
      }
      case 'AWM_VERSION_SAVE': {
        if (typeof message.label !== 'string' || typeof message.css !== 'string' || !isVersionScope(message.scope)) {
          throw new Error('AWM_VERSION_SAVE requires { label, css, scope }.');
        }
        return versions.save(message.label, message.css, message.scope);
      }
      case 'AWM_VERSION_LIST': {
        if (!isVersionScope(message.scope)) throw new Error('AWM_VERSION_LIST requires { scope }.');
        return versions.list(message.scope);
      }
      case 'AWM_VERSION_APPLY': {
        if (typeof message.id !== 'string' || !isVersionScope(message.scope)) {
          throw new Error('AWM_VERSION_APPLY requires { id, scope }.');
        }
        return { applied: await versions.apply(message.id, message.scope) };
      }
      case 'AWM_VERSION_ROLLBACK': {
        if (!isVersionScope(message.scope)) throw new Error('AWM_VERSION_ROLLBACK requires { scope }.');
        return versions.rollback(message.scope);
      }
      case 'AWM_CLUTTER_RUN': {
        const observe = message.observe !== false;
        const rules = await clutter.autoHide(window.location.href, { observe });
        // Persisted AI-confirmed selectors (bridge.mergeAiCosmeticRules) apply too.
        let aiApplied = 0;
        try {
          const host = new URL(window.location.href).hostname.toLowerCase();
          const rec = await awmStorage.get<{ selectors?: unknown }>(cosmeticKeyFor(host));
          const selectors = Array.isArray(rec?.selectors) ? rec.selectors : [];
          for (const sel of selectors.slice(0, 200)) {
            if (typeof sel === 'string' && sel && clutter.hideSelector(sel, 'ai-stored', host)) {
              aiApplied++;
            }
          }
        } catch {
          /* cosmetic record unreadable — heuristic rules still apply */
        }
        return { rules, aiApplied };
      }
      case 'AWM_CLUTTER_SCAN': {
        const minConfidence =
          typeof message.minConfidence === 'number' ? message.minConfidence : undefined;
        const maxDetections =
          typeof message.maxDetections === 'number' ? message.maxDetections : undefined;
        return detectClutter(document, {
          ...(minConfidence !== undefined ? { minConfidence } : {}),
          ...(maxDetections !== undefined ? { maxDetections } : {}),
        });
      }
      case 'AWM_SAFETY_CHECK': {
        return checkForBreakage(window.location.href, browserDom());
      }
      case 'AWM_VISION_SCROLL': {
        // Omitted offsetY = metrics-only read (no scroll); numeric offsetY scrolls.
        const raw = message.offsetY;
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          window.scrollTo(0, Math.max(0, raw));
        }
        return {
          y: window.scrollY,
          pageHeight: document.documentElement.scrollHeight,
          viewport: window.innerHeight,
        };
      }
      case 'AWM_VISION_CANDIDATES': {
        const found = detectClutter(document, { minConfidence: 0.5, maxDetections: 60 });
        const enriched = found.map((d) => {
          let screenDistance: number | undefined;
          let fixed: boolean | undefined;
          let height: number | undefined;
          try {
            const el = document.querySelector(d.selector);
            if (el) {
              const rect = el.getBoundingClientRect();
              const vh = window.innerHeight || 1;
              screenDistance = rect.top / vh;
              const pos = getComputedStyle(el).position;
              fixed = pos === 'fixed' || pos === 'sticky';
              height = rect.height;
            }
          } catch {
            /* enrichment is best-effort — the candidate still counts */
          }
          return {
            selector: d.selector,
            ...(d.text ? { text: d.text } : {}),
            ...(screenDistance !== undefined ? { screenDistance } : {}),
            ...(fixed !== undefined ? { fixed } : {}),
            ...(height !== undefined ? { height } : {}),
          };
        });
        return scoreVisionCandidates(enriched);
      }
      case 'AWM_CLUTTER_HIDE': {
        if (typeof message.selector !== 'string') throw new Error('AWM_CLUTTER_HIDE requires { selector }.');
        return { hidden: clutter.hideSelector(message.selector) };
      }
      case 'AWM_CLUTTER_LIST':
        return clutter.list();
      case 'AWM_CLUTTER_CLEAR': {
        clutter.clear();
        return { cleared: true };
      }
      default:
        throw new Error(`Unknown content-script command: ${String(message.type)}`);
    }
  });
}

function isCssScope(value: unknown): value is CssScope {
  return value === 'global' || value === 'site' || value === 'path';
}

function isVersionScope(value: unknown): value is VersionScope {
  return value === 'site' || value === 'path';
}
