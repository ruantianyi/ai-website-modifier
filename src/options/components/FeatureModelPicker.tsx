import { MODEL_CATALOG } from '../../ai/localModels';
import { PROVIDER_LABELS, PROVIDER_IDS } from '../../ai/providers';
import type { FeatureModelChoice } from '../../shared/settings';
import { Select, TextField } from './controls';

interface Props {
  label: string;
  value: FeatureModelChoice;
  onChange: (next: FeatureModelChoice) => void;
}

/**
 * Per-feature model picker: inherit the chat/default model, pin an API
 * provider, or pin an on-device model. Emits a full FeatureModelChoice.
 */
export function FeatureModelPicker({ label, value, onChange }: Props) {
  return (
    <div className="rounded-lg border border-zinc-300 bg-white p-3">
      <p className="text-sm font-medium text-black">{label}</p>
      <div className="mt-2">
        <Select
          label={label}
          value={value.kind}
          options={[
            { value: 'inherit', label: 'Chat / default model' },
            { value: 'cloud', label: 'API provider' },
            { value: 'local', label: 'On-device model' },
          ]}
          onChange={(v) => {
            if (v === 'cloud') onChange({ kind: 'cloud', providerId: value.providerId ?? 'openai' });
            else if (v === 'local') onChange({ kind: 'local', localModelId: value.localModelId ?? 'chrome-nano' });
            else onChange({ kind: 'inherit' });
          }}
        />
      </div>
      {value.kind === 'cloud' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Select
            label="API provider"
            value={value.providerId ?? 'openai'}
            options={PROVIDER_IDS.map((id) => ({ value: id, label: PROVIDER_LABELS[id] ?? id }))}
            onChange={(providerId) =>
              onChange({ kind: 'cloud', providerId, ...(value.model ? { model: value.model } : {}) })
            }
          />
          <TextField
            label="Model name"
            value={value.model ?? ''}
            onChange={(model) =>
              onChange({
                kind: 'cloud',
                providerId: value.providerId ?? 'openai',
                ...(model ? { model } : {}),
              })
            }
            placeholder="Provider default model"
          />
        </div>
      )}
      {value.kind === 'local' && (
        <div className="mt-2">
          <Select
            label="On-device model"
            value={value.localModelId ?? 'chrome-nano'}
            options={MODEL_CATALOG.map((m) => ({ value: m.id, label: m.label }))}
            onChange={(localModelId) => onChange({ kind: 'local', localModelId })}
          />
        </div>
      )}
    </div>
  );
}
