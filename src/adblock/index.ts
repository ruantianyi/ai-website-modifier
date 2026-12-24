/**
 * ReStyle AI — adblock barrel.
 */
export {
  DEFAULT_ADBLOCK_SETTINGS,
  getAdblockSettings,
  getBlockTrackers,
  setAdblockSettings,
  disableAdblock,
  setAdblockMode,
  getAllowlist,
  addToAllowlist,
  removeFromAllowlist,
  isAllowlisted,
  isProtectedUrl,
  effectiveBlockingFor,
} from './modes';
export type { AdblockMode, AdblockSettings } from './modes';
export {
  STATIC_RULESET_ID,
  STATIC_RULESET_IDS,
  DYNAMIC_ALLOW_RULE_ID_START,
  applyMode,
  emergencyDisable,
  exemptDomain,
  unexemptDomain,
  listDynamicRules,
  listEnabledRulesets,
} from './dynamic';
export type { DnrRule } from './dynamic';
export {
  MAX_COSMETIC_SELECTORS,
  MAX_CANDIDATES_PER_PASS,
  findClutterCandidates,
  setAiClutterHandler,
  runCosmeticPass,
  applyCosmeticCss,
  clearCosmeticCss,
  getCosmeticRecord,
} from './clutter';
export type { ClutterCandidate, CosmeticRecord, AiClutterHandler } from './clutter';
export {
  RULESET_IDS,
  LEGACY_RULESET_ID,
  COSMETIC_CLEARED_MESSAGE,
  applyRulesetsForMode,
  disableAllBlocklistRulesets,
  setModeAndApply,
  exemptDomainGranular,
  unexemptDomainGranular,
  listEnabledRulesetsSafe,
  listDynamicRulesSafe,
  syncAdblockFromSettings,
  setSiteBlocking,
  oneClickDisable,
  getBlockerState,
  validateAiSelectors,
  mergeAiCosmeticRules,
  handleAdblockMessage,
} from './bridge';
export type {
  AdblockMessage,
  BlockerState,
  SiteBlockingState,
  DisableResult,
  SyncSummary,
  ModeApplyResult,
  RulesetOptions,
} from './bridge';
export {
  DEFAULT_MIN_CONFIDENCE,
  DEFAULT_MAX_DETECTIONS,
  MAX_SCAN_NODES,
  detectClutter,
  buildCosmeticSelectors,
  toAiDigest,
  isProtectedElement,
  stableSelector,
} from './detector';
export type {
  ClutterCategory,
  DetectedClutter,
  DetectorOptions,
  AiClutterDigest,
  AiClutterDigestItem,
} from './detector';
