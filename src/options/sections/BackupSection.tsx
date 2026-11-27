import { useRef, useState } from 'react';
import { DEFAULT_SETTINGS, ReStyleSettings, mergeSettings } from '../../shared/settings';
import { Section, SettingRow } from '../components/Section';
import { ActionButton, NumberField, Toggle } from '../components/controls';
import { PROVIDER_IDS, getApiKey, setApiKey, type ProviderId } from '../../ai/providers';
import { listSavedStyles, saveStyle } from '../../shared/messaging';

type UpdateFn = <K extends keyof ReStyleSettings>(section: K, patch: Partial<ReStyleSettings[K]>) => void;

interface Props {
  settings: ReStyleSettings;
  update: UpdateFn;
  replace: (next: ReStyleSettings) => void;
}

interface BackupFile {
  app: 'awm-backup' | 'restyle-ai-backup';
  version: 1;
  exportedAt: string;
  settings: ReStyleSettings;
  keys?: Partial<Record<ProviderId, string>>;
  styles?: Array<{ name: string; prompt: string; css: string; selector: string; pageUrl: string }>;
}

const PROVIDERS: ProviderId[] = [...PROVIDER_IDS];

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Backup: export/import settings, styles, and optionally API keys. */
export function BackupSection({ settings, update, replace }: Props) {
  const s = settings.backup;
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const doExport = async () => {
    setBusy(true);
    try {
      const backup: BackupFile = {
        app: 'awm-backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        settings,
      };
      if (s.includeKeys) {
        const keys: Partial<Record<ProviderId, string>> = {};
        for (const p of PROVIDERS) {
          const k = await getApiKey(p);
          if (k) keys[p] = k;
        }
        backup.keys = keys;
      }
      const styles = await listSavedStyles().catch(() => []);
      backup.styles = styles.map((x) => ({ name: x.name, prompt: x.prompt, css: x.css, selector: x.selector, pageUrl: x.pageUrl }));
      downloadText(`awm-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup, null, 2));
      update('backup', { lastBackupAt: new Date().toISOString() });
      setNotice(`Exported settings + ${backup.styles.length} style(s)${s.includeKeys ? ' + API keys' : ''}.`);
    } finally {
      setBusy(false);
    }
  };

  const doImportFile = async (file: File) => {
    setBusy(true);
    try {
      const parsed = JSON.parse(await file.text()) as Partial<BackupFile>;
      if (
        (parsed.app !== 'awm-backup' && parsed.app !== 'restyle-ai-backup') ||
        typeof parsed.settings !== 'object' ||
        parsed.settings === null
      ) {
        setNotice('That file is not an AI Website Modifier backup.');
        return;
      }
      const merged = mergeSettings(parsed.settings);
      // Preserve the current version marker, then adopt everything else.
      replace({ ...merged, version: DEFAULT_SETTINGS.version });
      let restored = 'settings';
      if (parsed.keys) {
        for (const p of PROVIDERS) {
          if (parsed.keys[p]) await setApiKey(p, parsed.keys[p] as string);
        }
        restored += ' + API keys';
      }
      if (Array.isArray(parsed.styles) && parsed.styles.length > 0) {
        let count = 0;
        for (const st of parsed.styles) {
          if (st && typeof st.css === 'string' && typeof st.name === 'string') {
            const r = await saveStyle({
              name: st.name,
              prompt: st.prompt ?? '',
              css: st.css,
              selector: st.selector ?? '',
              pageUrl: st.pageUrl ?? '',
            });
            if (r.ok) count += 1;
          }
        }
        restored += ` + ${count} style(s)`;
      }
      setNotice(`Restored ${restored} from backup.`);
    } catch {
      setNotice('Could not read that backup file — is it valid JSON?');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      id="backup"
      title="Backup"
      description="Export everything to a file you own, and restore it any time."
    >
      <SettingRow
        label="Automatic backups"
        hint="The background service keeps a recent local backup for one-click restore."
        htmlFor="bk-auto"
        control={
          <Toggle id="bk-auto" label="Automatic backups" checked={s.autoBackup} onChange={(v) => update('backup', { autoBackup: v })} />
        }
      />
      <SettingRow
        label="Backup every"
        hint="Days between automatic backups."
        htmlFor="bk-interval"
        control={
          <NumberField
            id="bk-interval"
            label="Backup interval in days"
            value={s.backupIntervalDays}
            min={1}
            max={90}
            onChange={(v) => update('backup', { backupIntervalDays: v })}
          />
        }
      />
      <SettingRow
        label="Include API keys in exports"
        hint="Convenient but sensitive — only enable for backups you store securely."
        htmlFor="bk-keys"
        control={
          <Toggle
            id="bk-keys"
            label="Include API keys in exports"
            checked={s.includeKeys}
            onChange={(v) => update('backup', { includeKeys: v })}
          />
        }
      />
      <div className="flex items-center gap-2">
        <ActionButton variant="primary" disabled={busy} onClick={() => void doExport()}>
          {busy ? 'Working…' : 'Export backup'}
        </ActionButton>
        <ActionButton disabled={busy} onClick={() => fileRef.current?.click()}>
          Import backup…
        </ActionButton>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-label="Choose a backup file to import"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void doImportFile(f);
          }}
        />
      </div>
      <p className="text-xs text-zinc-500">
        {s.lastBackupAt ? `Last export: ${new Date(s.lastBackupAt).toLocaleString()}` : 'No backup exported yet.'}
      </p>
      {notice && <p className="text-sm text-emerald-300">{notice}</p>}
    </Section>
  );
}
