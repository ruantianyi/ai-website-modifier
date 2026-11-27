/**
 * ReStyle AI — version history with 1-click restore.
 *
 * Every meaningful change (AI apply, rule edit, heal run, import) pushes a
 * snapshot of the domain's full CSS state. `restoreVersion(domain, id)`
 * swaps the current state back in one call and keeps a safety snapshot of
 * the pre-restore state, so restore itself is undoable.
 */

import { store } from './store';
import { domainOf, normalizeDomain, versionsKeyFor } from './keys';
import { EMPTY_DOMAIN_RULES, loadDomainRules } from './rules';
import type { DomainRules } from './rules';

export type VersionSource = 'ai-apply' | 'rule-edit' | 'heal' | 'import' | 'restore' | 'manual';

export interface VersionEntry {
  id: string;
  domain: string;
  label: string;
  source: VersionSource;
  /** Full snapshot of the domain rules at push time. */
  snapshot: DomainRules;
  /** Total CSS bytes — cheap size guard for the popup list. */
  cssBytes: number;
  createdAt: number;
}

export const MAX_VERSIONS_PER_DOMAIN = 30;

export function newVersionId(): string {
  try {
    return `v_${crypto.randomUUID().slice(0, 8)}`;
  } catch {
    return `v_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  }
}

function cssBytesOf(domain: DomainRules): number {
  return domain.rules.reduce((n, r) => n + (r.css?.length ?? 0), 0);
}

function keyOf(domainOrUrl: string): string {
  const d = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  return versionsKeyFor(d || '');
}

/** Push the CURRENT stored rules as a new version. Returns the entry. */
export async function pushVersion(
  domainOrUrl: string,
  label: string,
  source: VersionSource,
): Promise<VersionEntry> {
  const domain = await loadDomainRules(domainOrUrl);
  return pushSnapshot(domainOrUrl, domain, label, source);
}

/** Push an explicit snapshot (e.g. pre-apply state captured by the caller). */
export async function pushSnapshot(
  domainOrUrl: string,
  snapshot: DomainRules,
  label: string,
  source: VersionSource,
): Promise<VersionEntry> {
  const key = keyOf(domainOrUrl);
  const entry: VersionEntry = {
    id: newVersionId(),
    domain: snapshot.domain || normalizeDomain(domainOrUrl),
    label,
    source,
    snapshot: JSON.parse(JSON.stringify(snapshot)) as DomainRules,
    cssBytes: cssBytesOf(snapshot),
    createdAt: Date.now(),
  };
  const list = await store.get<VersionEntry[]>(key, []);
  list.unshift(entry);
  await store.set(key, list.slice(0, MAX_VERSIONS_PER_DOMAIN));
  return entry;
}

/** Newest-first version list (snapshots included — slice them off for UI rows). */
export async function listVersions(domainOrUrl: string): Promise<VersionEntry[]> {
  return store.get<VersionEntry[]>(keyOf(domainOrUrl), []);
}

export async function getVersion(
  domainOrUrl: string,
  versionId: string,
): Promise<VersionEntry | undefined> {
  return (await listVersions(domainOrUrl)).find((v) => v.id === versionId);
}

/**
 * 1-click restore: replaces current rules with the snapshot, and pushes the
 * pre-restore state as a `restore` version so the restore is undoable.
 * Returns the restored snapshot.
 */
export async function restoreVersion(
  domainOrUrl: string,
  versionId: string,
): Promise<DomainRules> {
  const domain = domainOrUrl.includes('://') ? domainOf(domainOrUrl) : normalizeDomain(domainOrUrl);
  if (!domain) throw new Error('restoreVersion: unparseable domain');
  const entry = await getVersion(domain, versionId);
  if (!entry) throw new Error(`restoreVersion: unknown version ${versionId}`);
  const current = await loadDomainRules(domain);
  await pushSnapshot(domain, current, `Before restoring "${entry.label}"`, 'restore');
  const restored: DomainRules = {
    ...(JSON.parse(JSON.stringify(entry.snapshot)) as DomainRules),
    domain,
    updatedAt: Date.now(),
  };
  const { rulesKeyFor } = await import('./keys');
  await store.set(rulesKeyFor(domain), restored);
  return restored;
}

/** Undo = restore the newest version (which by convention is the last pushed state). */
export async function undoLastChange(domainOrUrl: string): Promise<DomainRules | undefined> {
  const list = await listVersions(domainOrUrl);
  if (list.length === 0) return undefined;
  return restoreVersion(domainOrUrl, list[0].id);
}

export async function deleteVersion(domainOrUrl: string, versionId: string): Promise<boolean> {
  const key = keyOf(domainOrUrl);
  const list = await store.get<VersionEntry[]>(key, []);
  const next = list.filter((v) => v.id !== versionId);
  if (next.length === list.length) return false;
  await store.set(key, next);
  return true;
}

export async function clearVersions(domainOrUrl: string): Promise<void> {
  await store.remove(keyOf(domainOrUrl));
}

export { EMPTY_DOMAIN_RULES };
