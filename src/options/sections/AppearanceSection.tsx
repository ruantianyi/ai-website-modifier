import type { DensityChoice, ReStyleSettings, ThemeChoice } from '../../shared/settings';
import { Section, SettingRow } from '../components/Section';
import { Select, Toggle } from '../components/controls';

type UpdateFn = <K extends keyof ReStyleSettings>(section: K, patch: Partial<ReStyleSettings[K]>) => void;

interface Props {
  settings: ReStyleSettings;
  update: UpdateFn;
}

const ACCENTS = [
  { value: '#8b5cf6', label: 'Violet' },
  { value: '#3b82f6', label: 'Blue' },
  { value: '#10b981', label: 'Emerald' },
  { value: '#f59e0b', label: 'Amber' },
  { value: '#ec4899', label: 'Pink' },
  { value: '#ef4444', label: 'Red' },
];

/** Appearance: theme, accent color, density, on-page badge. */
export function AppearanceSection({ settings, update }: Props) {
  const s = settings.appearance;

  return (
    <Section
      id="appearance"
      title="Appearance"
      description="How ReStyle itself looks. Changes apply instantly to this page and the popup."
    >
      <SettingRow
        label="Theme"
        hint="System follows your OS light/dark preference."
        htmlFor="ap-theme"
        control={
          <Select
            id="ap-theme"
            label="Theme"
            value={s.theme}
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
              { value: 'system', label: 'System' },
            ]}
            onChange={(v) => update('appearance', { theme: v as ThemeChoice })}
          />
        }
      />
      <SettingRow
        label="Accent color"
        hint="Used for highlights, badges, and active controls."
        htmlFor="ap-accent"
        control={
          <span className="flex items-center gap-1.5" role="radiogroup" aria-label="Accent color">
            {ACCENTS.map((a) => (
              <button
                key={a.value}
                type="button"
                role="radio"
                aria-checked={s.accentColor === a.value}
                title={a.label}
                aria-label={a.label}
                onClick={() => update('appearance', { accentColor: a.value })}
                className={`h-7 w-7 rounded-full border-2 transition-transform hover:scale-110 ${
                  s.accentColor === a.value ? 'border-white' : 'border-transparent'
                }`}
                style={{ backgroundColor: a.value }}
              />
            ))}
            <input
              type="color"
              id="ap-accent"
              aria-label="Custom accent color"
              value={s.accentColor}
              onChange={(e) => update('appearance', { accentColor: e.target.value })}
              className="h-7 w-9 cursor-pointer rounded bg-transparent"
            />
          </span>
        }
      />
      <SettingRow
        label="Density"
        hint="Compact fits more settings per screen."
        htmlFor="ap-density"
        control={
          <Select
            id="ap-density"
            label="Density"
            value={s.density}
            options={[
              { value: 'comfortable', label: 'Comfortable' },
              { value: 'compact', label: 'Compact' },
            ]}
            onChange={(v) => update('appearance', { density: v as DensityChoice })}
          />
        }
      />
      <SettingRow
        label="Show preview badge"
        hint="Floating “ReStyled” badge on pages with active restyles; click it to reopen the popup."
        htmlFor="ap-badge"
        control={
          <Toggle
            id="ap-badge"
            label="Show preview badge"
            checked={s.showPreviewBadge}
            onChange={(v) => update('appearance', { showPreviewBadge: v })}
          />
        }
      />

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <p className="text-sm font-medium text-zinc-200">Preview</p>
        <div className="mt-2 flex items-center gap-2">
          <span
            className="rounded-lg px-3 py-1.5 text-sm font-semibold text-white"
            style={{ backgroundColor: s.accentColor }}
          >
            Accent button
          </span>
          {s.showPreviewBadge && (
            <span className="rounded-full border px-2 py-0.5 text-[11px] font-semibold" style={{ borderColor: s.accentColor, color: s.accentColor }}>
              ✓ReStyled
            </span>
          )}
        </div>
      </div>
    </Section>
  );
}
