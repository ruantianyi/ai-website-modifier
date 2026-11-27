/**
 * ReStyle AI — storage barrel.
 */
export { store, isExtensionStorage } from './store';
export type { StorageArea, StorageChange, ChangeListener } from './store';
export {
  K,
  rulesKeyFor,
  versionsKeyFor,
  healLastKeyFor,
  cosmeticKeyFor,
  projectKeyFor,
  normalizeDomain,
  domainOf,
} from './keys';
export {
  EMPTY_DOMAIN_RULES,
  newRuleId,
  pathOf,
  matchScore,
  resolveRules,
  resolveCss,
  loadDomainRules,
  upsertRule,
  deleteRule,
  setRuleEnabled,
  listRules,
} from './rules';
export type { StyleRule, DomainRules, UpsertRuleInput } from './rules';
export {
  MAX_VERSIONS_PER_DOMAIN,
  newVersionId,
  pushVersion,
  pushSnapshot,
  listVersions,
  getVersion,
  restoreVersion,
  undoLastChange,
  deleteVersion,
  clearVersions,
} from './versions';
export type { VersionSource, VersionEntry } from './versions';
