/**
 * AI Website Modifier — version applier.
 *
 * Version history for the canonical store (`restyle:versions:<domain>`,
 * see src/storage/versions.ts): list named snapshots per site, restore any
 * of them in one click (itself undoable — restore pushes a safety
 * snapshot first), and roll back to the previously saved version.
 * Restoring refreshes the live cascade through StyleApplier.
 */

import { hostOfUrl, pathOfUrl, sanitizeCss, StyleApplier } from './style-applier.js';
import { loadDomainRules, resolveCss, type DomainRules } from '../storage/rules.js';
import { deleteVersion, listVersions, pushSnapshot, restoreVersion } from '../storage/versions.js';

export type VersionScope = 'site' | 'path';

export interface StyleVersion {
  id: string;
  label: string;
  css: string;
  scope: VersionScope;
  createdAt: number;
  active: boolean;
}

export class VersionApplier {
  private readonly styles: StyleApplier;

  constructor(styles?: StyleApplier) {
    this.styles = styles ?? new StyleApplier();
  }

  async list(scope: VersionScope, url = window.location.href): Promise<StyleVersion[]> {
    const host = hostOfUrl(url);
    if (!host) return [];
    const entries = await listVersions(host);
    return entries.map((e) => ({
      id: e.id,
      label: e.label,
      css: resolveCss(e.snapshot, url),
      scope,
      createdAt: e.createdAt,
      active: false,
    }));
  }

  /**
   * Snapshot the given CSS as a new named version WITHOUT touching the live
   * styles. Returns null when the CSS is rejected or the URL is unsupported.
   */
  async save(
    label: string,
    css: string,
    scope: VersionScope,
    url = window.location.href,
  ): Promise<StyleVersion | null> {
    const host = hostOfUrl(url);
    if (!host) return null;
    const clean = sanitizeCss(css);
    if (!clean.ok || !clean.css) return null;
    const current = await loadDomainRules(host);
    const path = pathOfUrl(url);
    const layerId = scope === 'site' ? 'awm-layer-site' : `awm-layer-path:${path}`;
    const now = Date.now();
    const snapshot: DomainRules = {
      domain: current.domain || host,
      rules: [
        ...current.rules.filter((r) => r.id !== layerId),
        {
          id: layerId,
          name: scope === 'site' ? 'Site style' : `Page style (${path})`,
          pathPattern: scope === 'site' ? '*' : path,
          css: clean.css,
          enabled: true,
          priority: 0,
          createdAt: now,
          updatedAt: now,
        },
      ],
      updatedAt: now,
    };
    const trimmed = label.trim();
    const entry = await pushSnapshot(
      host,
      snapshot,
      trimmed || `Version ${current.rules.length + 1}`,
      'manual',
    );
    return {
      id: entry.id,
      label: entry.label,
      css: clean.css,
      scope,
      createdAt: entry.createdAt,
      active: false,
    };
  }

  /** Restore a stored version (undoable) and refresh the live cascade. */
  async apply(id: string, _scope: VersionScope, url = window.location.href): Promise<boolean> {
    const host = hostOfUrl(url);
    if (!host) return false;
    try {
      await restoreVersion(host, id);
      await this.styles.refresh(url);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Restore the previously saved version (newest-first list, index 1).
   * Returns it, or null when there is no previous version.
   */
  async rollback(scope: VersionScope, url = window.location.href): Promise<StyleVersion | null> {
    const host = hostOfUrl(url);
    if (!host) return null;
    const entries = await listVersions(host);
    const previous = entries[1] ?? null;
    if (!previous) return null;
    const ok = await this.apply(previous.id, scope, url);
    if (!ok) return null;
    return {
      id: previous.id,
      label: previous.label,
      css: resolveCss(previous.snapshot, url),
      scope,
      createdAt: previous.createdAt,
      active: false,
    };
  }

  async remove(id: string, _scope: VersionScope, url = window.location.href): Promise<boolean> {
    const host = hostOfUrl(url);
    if (!host) return false;
    return deleteVersion(host, id);
  }
}
