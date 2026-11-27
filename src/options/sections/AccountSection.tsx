import { useEffect, useState } from 'react';
import { Section, SettingRow } from '../components/Section';
import { ActionButton, ApiKeyField, StoreStatusLine, TextField, Toggle } from '../components/controls';
import {
  ACCOUNT_KEY,
  DEFAULT_ACCOUNT,
  getEffectiveCloudConfig,
  refreshCloudSession,
  requestEmailCode,
  setCloudConfigOverride,
  signOutCloud,
  useStoreObject,
  verifyEmailCode,
  type CloudConfig,
  type CloudSession,
} from '../storage';

function readIdentityEmail(): Promise<string | null> {
  const g = globalThis as unknown as {
    chrome?: { identity?: { getProfileUserInfo?: (cb: (info: { email?: string }) => void) => void } };
  };
  const fn = g.chrome?.identity?.getProfileUserInfo;
  if (!fn) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      fn((info) => resolve(info?.email || null));
    } catch {
      resolve(null);
    }
  });
}

function readSyncBytes(): Promise<{ used: number; quota: number } | null> {
  const g = globalThis as unknown as {
    chrome?: {
      storage?: {
        sync?: { getBytesInUse?: ((keys: null) => Promise<number>) | null; QUOTA_BYTES?: number };
      };
    };
  };
  const sync = g.chrome?.storage?.sync;
  if (!sync?.getBytesInUse) return Promise.resolve(null);
  return sync
    .getBytesInUse(null)
    .then((used) => ({ used, quota: sync.QUOTA_BYTES ?? 102400 }))
    .catch(() => null);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/**
 * Supabase URLs are https in production, but local self-hosted stacks run
 * on http loopback (http://localhost:54321). Allow exactly that: https
 * anywhere, http only for loopback hosts.
 */
function isAllowedCloudUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:') return !!u.hostname;
    if (u.protocol !== 'http:') return false;
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Account: local-first profile plus optional cloud sign-in (Supabase email
 * OTP over plain fetch — no SDK dependency). Everything works offline.
 */
export function AccountSection() {
  const { value: profile, status, save } = useStoreObject(ACCOUNT_KEY, DEFAULT_ACCOUNT);
  const [identityEmail, setIdentityEmail] = useState<string | null>(null);
  const [syncUsage, setSyncUsage] = useState<{ used: number; quota: number } | null>(null);
  const [cloudConfig, setCloudConfig] = useState<CloudConfig | null>(null);
  const [cloudSource, setCloudSource] = useState<'build' | 'custom' | 'none'>('none');
  const [hasCustomCloud, setHasCustomCloud] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [session, setSession] = useState<CloudSession | null>(null);
  const [emailDraft, setEmailDraft] = useState('');
  const [codeDraft, setCodeDraft] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authMsg, setAuthMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    readIdentityEmail().then(
      (e) => {
        if (alive) setIdentityEmail(e);
      },
      () => undefined,
    );
    readSyncBytes().then(
      (u) => {
        if (alive) setSyncUsage(u);
      },
      () => undefined,
    );
    void (async () => {
      try {
        const { config, source } = await getEffectiveCloudConfig();
        if (!alive) return;
        setCloudConfig(config);
        setCloudSource(source);
        setHasCustomCloud(source === 'custom');
        if (config && source === 'custom') setUrlDraft(config.url);
        if (config) {
          const resumed = await refreshCloudSession(config).catch(() => null);
          if (alive) setSession(resumed);
        }
      } catch {
        /* offline — the local account below still works */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const saveCustomCloud = (anonKey: string) => {
    const url = urlDraft.trim().replace(/\/+$/, '');
    if (!isAllowedCloudUrl(url)) {
      setAuthMsg('Enter a valid Supabase URL first (https://…, or http://localhost for local dev).');
      return;
    }
    const cfg: CloudConfig = { url, anonKey };
    setAuthBusy(true);
    setAuthMsg(null);
    void (async () => {
      try {
        await setCloudConfigOverride(cfg);
        setCloudConfig(cfg);
        setCloudSource('custom');
        setHasCustomCloud(true);
        setSession(await refreshCloudSession(cfg).catch(() => null));
        setAuthMsg(`Cloud connected: ${hostOf(url)}.`);
      } catch (err) {
        setAuthMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setAuthBusy(false);
      }
    })();
  };

  const clearCustomCloud = () => {
    setAuthBusy(true);
    void (async () => {
      try {
        if (cloudConfig) await signOutCloud(cloudConfig).catch(() => undefined);
        await setCloudConfigOverride(null);
        const { config, source } = await getEffectiveCloudConfig();
        setCloudConfig(config);
        setCloudSource(source);
        setHasCustomCloud(source === 'custom');
        setSession(null);
        setCodeSent(false);
        setAuthMsg('Custom cloud configuration removed.');
      } finally {
        setAuthBusy(false);
      }
    })();
  };

  const sendCode = () => {
    if (!cloudConfig) return;
    if (!isEmail(emailDraft)) {
      setAuthMsg('Enter a valid email address.');
      return;
    }
    setAuthBusy(true);
    setAuthMsg(null);
    void requestEmailCode(cloudConfig, emailDraft).then(
      () => {
        setCodeSent(true);
        setAuthMsg(`Sign-in code sent to ${emailDraft.trim()}. It expires in a few minutes.`);
        setAuthBusy(false);
      },
      (err: unknown) => {
        setAuthMsg(err instanceof Error ? err.message : String(err));
        setAuthBusy(false);
      },
    );
  };

  const verifyCode = () => {
    if (!cloudConfig) return;
    setAuthBusy(true);
    setAuthMsg(null);
    void verifyEmailCode(cloudConfig, emailDraft, codeDraft).then(
      (s) => {
        setSession(s);
        setCodeSent(false);
        setCodeDraft('');
        setAuthMsg(`Signed in as ${s.userEmail}.`);
        setAuthBusy(false);
      },
      (err: unknown) => {
        setAuthMsg(err instanceof Error ? err.message : String(err));
        setAuthBusy(false);
      },
    );
  };

  const doSignOut = () => {
    if (!cloudConfig) return;
    setAuthBusy(true);
    void signOutCloud(cloudConfig).finally(() => {
      setSession(null);
      setCodeSent(false);
      setCodeDraft('');
      setAuthMsg('Signed out on this device.');
      setAuthBusy(false);
    });
  };

  if (!profile) {
    return (
      <Section
        id="account"
        title="Account"
        description="Your local profile, plus optional cloud sign-in for sharing and sync."
      >
        <StoreStatusLine status={status} />
      </Section>
    );
  }

  return (
    <Section
      id="account"
      title="Account"
      description="Your local profile, plus optional cloud sign-in for sharing and sync."
    >
      <SettingRow
        label="Display name"
        hint="Shown in the popup header and on shared styles."
        htmlFor="ac-name"
        control={
          <TextField
            id="ac-name"
            label="Display name"
            value={profile.displayName}
            maxLength={60}
            onChange={(v) => void save({ displayName: v })}
            placeholder="e.g. Ada"
          />
        }
      />
      <SettingRow
        label="Email"
        hint={
          identityEmail ? `Detected from your browser profile: ${identityEmail}` : 'Optional — used only for display.'
        }
        htmlFor="ac-email"
        control={
          <TextField
            id="ac-email"
            label="Email"
            type="email"
            value={profile.email}
            maxLength={120}
            onChange={(v) => void save({ email: v })}
            placeholder={identityEmail ?? 'you@example.com'}
          />
        }
      />
      {identityEmail && !profile.email && (
        <div>
          <ActionButton onClick={() => void save({ email: identityEmail })}>
            Use browser profile email
          </ActionButton>
        </div>
      )}
      <SettingRow
        label="Sync via browser profile"
        hint="Sync settings and saved styles with chrome.storage.sync across your devices."
        htmlFor="ac-sync"
        control={
          <Toggle
            id="ac-sync"
            label="Sync via browser profile"
            checked={profile.syncEnabled}
            onChange={(v) => void save({ syncEnabled: v })}
          />
        }
      />
      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-400">
        {syncUsage ? (
          <p>
            Sync storage:{' '}
            <span className="font-mono text-zinc-200">
              {syncUsage.used.toLocaleString()} / {syncUsage.quota.toLocaleString()} bytes
            </span>{' '}
            ({Math.round((syncUsage.used / syncUsage.quota) * 100)}% used)
          </p>
        ) : (
          <p>Sync storage statistics are unavailable outside the installed extension.</p>
        )}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">
          Cloud account{' '}
          <span className="ml-1 rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] font-semibold text-zinc-400">
            optional
          </span>
        </p>

        {cloudSource === 'build' && cloudConfig && (
          <p className="mt-1 text-xs text-zinc-500">Connected to {hostOf(cloudConfig.url)} (built into this install).</p>
        )}
        {cloudSource === 'custom' && cloudConfig && (
          <p className="mt-1 text-xs text-zinc-500">
            Connected to {hostOf(cloudConfig.url)} (your key).{' '}
            <button
              type="button"
              onClick={clearCustomCloud}
              disabled={authBusy}
              className="underline hover:text-red-300 disabled:opacity-40"
            >
              Remove
            </button>
          </p>
        )}
        {cloudSource === 'none' && (
          <div className="mt-2 space-y-2">
            <p className="text-xs text-zinc-500">
              Paste your Supabase project URL and anon key (from the project dashboard) to enable cloud sign-in
              and sharing. Stored only in this browser.
            </p>
            <TextField
              label="Supabase project URL"
              value={urlDraft}
              onChange={setUrlDraft}
              placeholder="https://xyzcompany.supabase.co"
              mono
            />
            <ApiKeyField
              label="Supabase anon key"
              hasKey={hasCustomCloud}
              saving={authBusy}
              onSave={saveCustomCloud}
              onClear={clearCustomCloud}
            />
          </div>
        )}

        {cloudConfig &&
          (session ? (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-zinc-400">
                <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                Signed in as <span className="font-semibold text-zinc-200">{session.userEmail}</span>
              </p>
              <ActionButton onClick={doSignOut} disabled={authBusy}>
                Sign out
              </ActionButton>
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              <p className="text-xs text-zinc-500">
                Sign in with a one-time email code. No password needed.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <TextField
                  label="Sign-in email"
                  type="email"
                  value={emailDraft}
                  onChange={setEmailDraft}
                  placeholder="you@example.com"
                />
                <ActionButton onClick={sendCode} disabled={authBusy}>
                  {codeSent ? 'Resend code' : 'Send code'}
                </ActionButton>
              </div>
              {codeSent && (
                <div className="flex flex-wrap items-center gap-2">
                  <TextField
                    label="Email code"
                    value={codeDraft}
                    onChange={setCodeDraft}
                    placeholder="123456"
                    maxLength={8}
                    mono
                  />
                  <ActionButton onClick={verifyCode} disabled={authBusy} variant="primary">
                    Verify & sign in
                  </ActionButton>
                </div>
              )}
            </div>
          ))}

        {authMsg && <p className="mt-2 text-xs text-zinc-300">{authMsg}</p>}
      </div>

      <StoreStatusLine status={status} />
    </Section>
  );
}
