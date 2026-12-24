export interface GenerateProgress {
  percent: number;
  status: string;
}

interface GenerateBarProps {
  canGenerate: boolean;
  disabledReason?: string;
  generating: boolean;
  progress: GenerateProgress | null;
  cancelling: boolean;
  hasResult: boolean;
  previewOn: boolean;
  previewBusy: boolean;
  saving: boolean;
  canUndo: boolean;
  undoing: boolean;
  hideGenerate?: boolean;
  onGenerate: () => void;
  onCancel: () => void;
  onPreviewChange: (showAfter: boolean) => void;
  onSave: () => void;
  onUndo: () => void;
}

function friendlyStatus(status: string): string {
  const s = status.toLowerCase();
  if (s.includes('download')) return 'Downloading the on-device model (one-time)…';
  if (s.includes('load') || s.includes('ready')) return 'Loading the on-device model…';
  if (s.includes('generat')) return 'Generating your restyle…';
  return status.charAt(0).toUpperCase() + status.slice(1) + '…';
}

export function GenerateBar({
  canGenerate,
  disabledReason,
  generating,
  progress,
  cancelling,
  hasResult,
  previewOn,
  previewBusy,
  saving,
  canUndo,
  undoing,
  hideGenerate = false,
  onGenerate,
  onCancel,
  onPreviewChange,
  onSave,
  onUndo,
}: GenerateBarProps) {
  const compareDisabled = !hasResult || previewBusy;
  const segment =
    'flex-1 px-2 py-1.5 text-xs font-medium transition-colors focus:outline-none disabled:cursor-not-allowed';
  return (
    <div className="space-y-1.5">
      {!hideGenerate && (
      <button
        type="button"
        onClick={onGenerate}
        disabled={!canGenerate || generating}
        title={
          generating
            ? 'Generating…'
            : 'Generate a new design from your prompt (auto-previews on the page)'
        }
        className="w-full rounded-lg bg-violet-600 px-3 py-2 text-sm font-semibold text-white shadow hover:bg-violet-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500"
      >
        {generating ? 'Generating…' : 'Generate'}
      </button>
      )}
      {!canGenerate && !generating && disabledReason && (
        <p role="status" className="text-xs text-black">
          {disabledReason}
        </p>
      )}
      {!hideGenerate && generating && (
        <div className="rounded-lg bg-zinc-100 px-2.5 py-2 ring-1 ring-zinc-700">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-xs text-black" role="status">
              {progress ? friendlyStatus(progress.status) : 'Starting…'}
            </p>
            <span className="shrink-0 font-mono text-xs text-black">
              {progress ? `${progress.percent}%` : '…'}
            </span>
          </div>
          <div
            className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-zinc-200"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress ? progress.percent : 0}
            aria-label="Generation progress"
          >
            <div
              className="h-full rounded-full bg-violet-500 transition-all"
              style={{ width: `${progress ? progress.percent : 0}%` }}
            />
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={cancelling}
            className="mt-1.5 w-full rounded-md bg-zinc-200 px-2 py-1 text-xs font-semibold text-black hover:bg-zinc-700 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cancelling ? 'Cancelling…' : 'Cancel'}
          </button>
        </div>
      )}
      <div className="flex gap-1.5">
        <div
          role="group"
          aria-label="Before and after comparison"
          title={
            hasResult
              ? 'Toggle between the original page (Before) and your restyle (After)'
              : 'Generate a design first to compare before and after'
          }
          className="flex flex-1 overflow-hidden rounded-lg ring-1 ring-zinc-700"
        >
          <button
            type="button"
            aria-pressed={hasResult && !previewOn}
            disabled={compareDisabled}
            onClick={() => onPreviewChange(false)}
            className={`${segment} ${hasResult && !previewOn ? 'bg-zinc-200 text-zinc-900' : 'bg-zinc-100 text-black hover:text-black'} disabled:opacity-60`}
          >
            Before
          </button>
          <button
            type="button"
            aria-pressed={hasResult && previewOn}
            disabled={compareDisabled}
            onClick={() => onPreviewChange(true)}
            className={`${segment} ${hasResult && previewOn ? 'bg-violet-600 text-white' : 'bg-zinc-100 text-black hover:text-black'} disabled:opacity-60`}
          >
            After
          </button>
        </div>
        <button
          type="button"
          onClick={onSave}
          disabled={!hasResult || saving}
          title={hasResult ? 'Save this design so it applies on every visit' : 'Generate a design first'}
          className="flex-1 rounded-lg bg-emerald-600 px-2 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo || undoing}
          title={canUndo ? 'Undo the last saved change' : 'Nothing to undo yet'}
          className="flex-1 rounded-lg bg-zinc-200 px-2 py-1.5 text-xs font-semibold text-black hover:bg-zinc-700 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        >
          {undoing ? 'Undoing…' : 'Undo'}
        </button>
      </div>
    </div>
  );
}
