import type { GenerateResult, RiskLevel, Severity } from '../types';

interface SafetyPanelProps {
  result: GenerateResult | null;
}

const LEVEL_BADGE: Record<RiskLevel, string> = {
  safe: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/40',
  caution: 'bg-amber-500/15 text-amber-300 ring-amber-500/40',
  dangerous: 'bg-red-500/15 text-red-300 ring-red-500/40',
};

const LEVEL_LABEL: Record<RiskLevel, string> = {
  safe: 'Safe',
  caution: 'Needs review',
  dangerous: 'Risky',
};

const SEVERITY_DOT: Record<Severity, string> = {
  info: 'bg-sky-400',
  warn: 'bg-amber-400',
  blocked: 'bg-red-400',
};

export function SafetyPanel({ result }: SafetyPanelProps) {
  if (!result) return null;
  const cssWarnings = result.warnings;
  const riskWarnings = result.risk.warnings;
  const clean = cssWarnings.length === 0 && riskWarnings.length === 0;
  return (
    <section
      aria-label="Safety check"
      className="rounded-lg border border-zinc-800 bg-zinc-950 p-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
          Safety check
        </h2>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${LEVEL_BADGE[result.risk.level]}`}
        >
          {LEVEL_LABEL[result.risk.level]}
        </span>
      </div>
      <p className="mt-1 text-xs text-zinc-300">{result.risk.summary}</p>
      {result.blocked && (
        <p className="mt-1 text-xs text-red-300">
          A generated script was blocked and will not run. The style itself is unaffected.
        </p>
      )}
      {result.risk.autofixApplied && (
        <p className="mt-1 text-xs text-emerald-300">
          Risky declarations targeting logins, checkout, or media controls were removed
          automatically.
        </p>
      )}
      {clean ? (
        <p className="mt-1 text-xs text-zinc-500">No issues found in this design.</p>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {cssWarnings.map((warning, index) => (
            <li key={`css-${index}`} className="flex items-start gap-1.5 text-xs text-zinc-300">
              <span
                aria-hidden="true"
                className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${SEVERITY_DOT[warning.severity]}`}
              />
              <span className="min-w-0">
                {warning.reason}
                {warning.rule && <span className="text-zinc-500"> · {warning.rule}</span>}
                {warning.evidence && (
                  <code className="ml-1 break-all font-mono text-[11px] text-zinc-500">
                    {warning.evidence}
                  </code>
                )}
              </span>
            </li>
          ))}
          {riskWarnings.map((warning, index) => (
            <li key={`risk-${index}`} className="flex items-start gap-1.5 text-xs text-zinc-300">
              <span aria-hidden="true" className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
              <span>{warning}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
