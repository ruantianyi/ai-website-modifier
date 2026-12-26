import { useEffect, useRef } from 'react';

interface PromptBoxProps {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}

const MAX_PROMPT_LENGTH = 2000;

export function PromptBox({ value, disabled, onChange, onSubmit }: PromptBoxProps) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      id="awm-prompt"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value.slice(0, MAX_PROMPT_LENGTH))}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (!event.shiftKey || event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          onSubmit();
        }
      }}
      rows={1}
      placeholder="Ask AI Website Modifier…"
      style={{ maxHeight: 120 }}
      className="w-full border-0 bg-transparent p-0 text-sm text-black placeholder:text-zinc-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
    />
  );
}
