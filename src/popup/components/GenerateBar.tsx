interface GenerateBarProps {
  canGenerate: boolean;
  generating: boolean;
  hasResult: boolean;
  previewOn: boolean;
  previewBusy: boolean;
  saving: boolean;
  canUndo: boolean;
  undoing: boolean;
  onGenerate: () => void;
  onPreviewChange: (showAfter: boolean) => void;
  onSave: () => void;
  onUndo: () => void;
}

export function GenerateBar({
  canGenerate,
  generating,
  hasResult,
  previewOn,
  previewBusy,
  saving,
  canUndo,
  undoing,
  onGenerate,
  onPreviewChange,
  onSave,
  onUndo,
}: GenerateBarProps) {
  const compareDisabled = !hasResult || previewBusy;
  const segment =
    'flex-1 px-2 py-1.5 text-xs font-medium transition-colors focus:outline-none disabled:cursor-not-allowed';
  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={onGenerate}
        disabled={!canGenerate || generating}
        title={
          generating
            ? 'Generating…'
            : 'Generate a new design from your prompt (auto-previews on the page)'
        }
        className="w-full rounded-lg bg-violet-600 px-3 py-2 text-sm font-semibold text-white shadow hover:bg-violet-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
      >
        {generating ? 'Generating…' : 'Generate'}
      </button>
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
            className={`${segment} ${hasResult && !previewOn ? 'bg-zinc-200 text-zinc-900' : 'bg-zinc-900 text-zinc-400 hover:text-zinc-100'} disabled:opacity-60`}
          >
            Before
          </button>
          <button
            type="button"
            aria-pressed={hasResult && previewOn}
            disabled={compareDisabled}
            onClick={() => onPreviewChange(true)}
            className={`${segment} ${hasResult && previewOn ? 'bg-violet-600 text-white' : 'bg-zinc-900 text-zinc-400 hover:text-zinc-100'} disabled:opacity-60`}
          >
            After
          </button>
        </div>
        <button
          type="button"
          onClick={onSave}
          disabled={!hasResult || saving}
          title={hasResult ? 'Save this design so it applies on every visit' : 'Generate a design first'}
          className="flex-1 rounded-lg bg-emerald-600 px-2 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo || undoing}
          title={canUndo ? 'Undo the last saved change' : 'Nothing to undo yet'}
          className="flex-1 rounded-lg bg-zinc-800 px-2 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-700 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        >
          {undoing ? 'Undoing…' : 'Undo'}
        </button>
      </div>
    </div>
  );
}
