/**
 * ReStyle AI — heal barrel.
 */
export {
  DEFAULT_HEAL_SETTINGS,
  getHealSettings,
  setHealSettings,
  getLastHealAt,
  setLastHealAt,
  shouldCheckNow,
} from './settings';
export type { HealCadence, HealAction, HealSettings } from './settings';
export {
  BROKEN_RATIO_THRESHOLD,
  BROKEN_MIN_SELECTORS,
  MSG_HEAL_CHECK,
  MSG_REPORT_BROKEN,
  extractSelectors,
  probeSelectors,
  checkStylesHealth,
  reportBroken,
} from './detect';
export type { SelectorProbe, HealCheckResult, ReportBrokenPayload } from './detect';
export {
  MSG_HEAL_NOTICE,
  setRegenerateHandler,
  maybeHeal,
  healFromReport,
  approveProposal,
  dismissProposal,
  listProposals,
} from './runner';
export type { HealNotice, HealProposal, RegenerateHandler, HealOutcome } from './runner';
