interface PromptBoxProps {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}

const MAX_PROMPT_LENGTH = 2000;

export function PromptBox({ value, disabled, onChange, onSubmit }: PromptBoxProps) {
  return (
    <div>
      <label htmlFor="awm-prompt" className="mb-1 block text-xs font-medium text-black">
        Describe the new look
      </label>
      <textarea
        id="awm-prompt"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value.slice(0, MAX_PROMPT_LENGTH))}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            onSubmit();
          }
        }}
        rows={3}
        placeholder="Dark glassy header, rounded cards, teal accents…"
        className="w-full rounded-lg border border-zinc-400 bg-zinc-100 px-2.5 py-2 text-sm text-black placeholder:text-zinc-500 focus:border-violet-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      />
      <div className="mt-0.5 flex items-center justify-between text-xs text-black">
        <span>Ctrl+Enter to generate</span>
        <span aria-label={`${value.length} of ${MAX_PROMPT_LENGTH} characters`}>
          {value.length}/{MAX_PROMPT_LENGTH}
        </span>
      </div>
    </div>
  );
}
