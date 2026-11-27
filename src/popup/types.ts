/**
 * AI Website Modifier — popup-local types.
 *
 * Self-contained (the popup does not import from src/shared/*, which is
 * still being built by parallel tasks). Shapes are compatible subsets of
 * the cssSafety/siteSafety report types so background results map 1:1.
 */

export type ScopeMode = 'page' | 'element';

export type Severity = 'info' | 'warn' | 'blocked';

export type RiskLevel = 'safe' | 'caution' | 'dangerous';

export interface ActiveTabInfo {
  id: number;
  url: string;
  title: string;
}

export interface PickedTarget {
  selector: string;
  label: string;
  tag?: string;
  textSnippet?: string;
  pickedAt: number;
  url?: string;
}

export interface SafetyWarning {
  reason: string;
  severity: Severity;
  rule?: string;
  evidence?: string;
}

export interface RiskSummary {
  level: RiskLevel;
  summary: string;
  warnings: string[];
  autofixApplied: boolean;
}

export interface GenerateRequest {
  prompt: string;
  mode: ScopeMode;
  site?: string;
  selector?: string;
  tabId: number;
}

export interface GenerateResult {
  css: string;
  js: string;
  warnings: SafetyWarning[];
  risk: RiskSummary;
  explanation: string;
  model: string;
  blocked: boolean;
}

export interface VersionEntry {
  id: string;
  createdAt: number;
  label: string;
  scope: ScopeMode;
  selector?: string;
  cssLength: number;
}

export interface SharedDesign {
  id: string;
  title: string;
  author: string;
  installs: number;
  description: string;
  css: string;
}

export interface AuthStatus {
  signedIn: boolean;
  email?: string;
}

export interface SiteState {
  site: string;
  enabled: boolean;
  hasActiveStyle: boolean;
}
