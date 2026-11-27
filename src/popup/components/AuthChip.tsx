import type { AuthStatus } from '../types';

interface AuthChipProps {
  status: AuthStatus | null;
  loading: boolean;
  onSignIn: () => void;
}

export function AuthChip({ status, loading, onSignIn }: AuthChipProps) {
  if (loading) {
    return (
      <span className="inline-flex items-center rounded-full bg-zinc-800 px-2 py-1 text-[11px] text-zinc-400">
        Checking account…
      </span>
    );
  }
  if (status?.signedIn) {
    const label = status.email ?? 'Signed in';
    const initial = (status.email ?? 'check').trim().charAt(0).toUpperCase() || '✓';
    return (
      <span
        title={label}
        className="inline-flex max-w-[150px] items-center gap-1.5 rounded-full bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-500/40"
      >
        <span
          aria-hidden="true"
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/30 text-[10px] font-bold"
        >
          {initial}
        </span>
        <span className="truncate">{label}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onSignIn}
      title="Sign in to sync and share designs"
      className="rounded-full bg-zinc-800 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:bg-violet-600 hover:text-white"
    >
      Sign in
    </button>
  );
}
