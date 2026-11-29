/**
 * AI Website Modifier — local model registry with RAM tiers.
 *
 * User-facing catalog of on-device models: names, download sizes, minimum
 * RAM, and relative quality. Ids match localModels' MODEL_CATALOG so a
 * registry pick can be handed straight to generateLocal. Download state is
 * tracked in memory and persisted best-effort to chrome.storage.local so the
 * options UI can show progress across pages.
 */

import { tierSatisfies } from './localModels';
import type { LocalBackend, ProgressCallback, RamTier } from './localModels';

export interface RegistryModel {
  /** Matches localModels MODEL_CATALOG ids (usable as localModelId). */
  id: string;
  name: string;
  backend: Exclude<LocalBackend, 'none'>;
  /** Approximate download size in MB (0 = built into the browser). */
  sizeMB: number;
  sizeLabel: string;
  minRamGB: number;
  minTier: RamTier;
  /** Relative output quality 1 (tiny) – 5 (large). */
  quality: 1 | 2 | 3 | 4 | 5;
  description: string;
}

export function formatSizeMB(mb: number): string {
  if (mb <= 0) return 'built-in · no download';
  if (mb >= 1000) return `≈${(mb / 1000).toFixed(1)} GB download`;
  return `≈${mb} MB download`;
}

export const MODEL_REGISTRY: RegistryModel[] = [
  {
    id: 'chrome-nano',
    name: 'Gemini Nano (Chrome built-in)',
    backend: 'chrome-nano',
    sizeMB: 0,
    sizeLabel: formatSizeMB(0),
    minRamGB: 4,
    minTier: '2-4',
    quality: 3,
    description: 'Runs inside Chrome via the built-in Prompt API. Best $0 default when available.',
  },
  {
    id: 'SmolLM2-360M-Instruct-q4f16_1-MLC',
    name: 'SmolLM2 360M (WebLLM)',
    backend: 'webllm',
    sizeMB: 350,
    sizeLabel: formatSizeMB(350),
    minRamGB: 2,
    minTier: '2-4',
    quality: 1,
    description: 'Tiny GPU model for weak hardware. Expect weak CSS — cloud fallback recommended.',
  },
  {
    id: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
    name: 'Llama 3.2 1B (WebLLM)',
    backend: 'webllm',
    sizeMB: 800,
    sizeLabel: formatSizeMB(800),
    minRamGB: 4,
    minTier: '4-8',
    quality: 2,
    description: 'Small GPU model. Decent for simple recolors and hides; needs WebGPU.',
  },
  {
    id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    name: 'Qwen 2.5 1.5B (WebLLM)',
    backend: 'webllm',
    sizeMB: 1100,
    sizeLabel: formatSizeMB(1100),
    minRamGB: 4,
    minTier: '4-8',
    quality: 2,
    description: 'Small GPU model with strong instruction following for its size; needs WebGPU.',
  },
  {
    id: 'Xenova/Llama-3.2-1B-Instruct',
    name: 'Llama 3.2 1B (Transformers.js)',
    backend: 'transformers',
    sizeMB: 800,
    sizeLabel: formatSizeMB(800),
    minRamGB: 4,
    minTier: '4-8',
    quality: 2,
    description: 'WASM fallback where WebGPU is unavailable. Fully offline after download; best for simple prompts.',
  },
  {
    id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    name: 'Qwen 2.5 3B (WebLLM)',
    backend: 'webllm',
    sizeMB: 2200,
    sizeLabel: formatSizeMB(2200),
    minRamGB: 8,
    minTier: '8-16',
    quality: 3,
    description: 'Mid-size GPU model. Solid CSS output for most restyle tasks; needs WebGPU.',
  },
  {
    id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC',
    name: 'Llama 3.2 3B (WebLLM)',
    backend: 'webllm',
    sizeMB: 2200,
    sizeLabel: formatSizeMB(2200),
    minRamGB: 8,
    minTier: '8-16',
    quality: 3,
    description: 'Mid-size GPU model. Solid CSS output for most restyle tasks; needs WebGPU.',
  },
  {
    id: 'Mistral-7B-Instruct-v0.3-q4f16_1-MLC',
    name: 'Mistral 7B (WebLLM)',
    backend: 'webllm',
    sizeMB: 4500,
    sizeLabel: formatSizeMB(4500),
    minRamGB: 16,
    minTier: '16+',
    quality: 4,
    description: 'Large GPU model for powerful desktops. Closest local quality to cloud.',
  },
];

export function getRegistryModel(id: string): RegistryModel | undefined {
  return MODEL_REGISTRY.find((m) => m.id === id);
}

/** Map device RAM in GB to a registry tier (unknown → modest '4-8'). */
export function tierForRamGB(gb: number): RamTier {
  if (!Number.isFinite(gb) || gb <= 0) return '4-8';
  if (gb < 4) return '2-4';
  if (gb < 8) return '4-8';
  if (gb < 16) return '8-16';
  return '16+';
}

/** Registry models usable on `tier`, best quality first. */
export function recommendForTier(tier: RamTier): RegistryModel[] {
  return MODEL_REGISTRY.filter((m) => tierSatisfies(tier, m.minTier)).sort(
    (a, b) => b.quality - a.quality || a.sizeMB - b.sizeMB,
  );
}

/* ------------------------------------------------------------------ */
/* Download state                                                        */
/* ------------------------------------------------------------------ */

export type ModelDownloadStatus =
  | 'not-started'
  | 'downloading'
  | 'loading'
  | 'ready'
  | 'cached'
  | 'failed';

export interface ModelDownloadState {
  modelId: string;
  status: ModelDownloadStatus;
  /** 0–100 */
  percent: number;
  updatedAt: number;
  error?: string;
}

const memoryDownloads = new Map<string, ModelDownloadState>();

function downloadKey(modelId: string): string {
  return `awm_model_dl_${modelId}`;
}

interface ChromeStorageArea {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

function chromeLocalArea(): ChromeStorageArea | undefined {
  const g = globalThis as unknown as {
    chrome?: { storage?: { local?: ChromeStorageArea } };
  };
  return g.chrome?.storage?.local;
}

function defaultState(modelId: string): ModelDownloadState {
  return { modelId, status: 'not-started', percent: 0, updatedAt: Date.now() };
}

export async function getDownloadState(modelId: string): Promise<ModelDownloadState> {
  const mem = memoryDownloads.get(modelId);
  if (mem) return mem;
  const area = chromeLocalArea();
  if (area) {
    try {
      const out = await area.get(downloadKey(modelId));
      const stored = out[downloadKey(modelId)] as ModelDownloadState | undefined;
      if (stored && typeof stored === 'object' && stored.modelId === modelId) {
        memoryDownloads.set(modelId, stored);
        return stored;
      }
    } catch {
      /* storage unavailable — fall through to default */
    }
  }
  return defaultState(modelId);
}

export async function setDownloadState(state: ModelDownloadState): Promise<void> {
  memoryDownloads.set(state.modelId, state);
  const area = chromeLocalArea();
  if (area) {
    try {
      await area.set({ [downloadKey(state.modelId)]: state });
    } catch {
      /* storage unavailable — memory copy still serves this session */
    }
  }
}

export async function markDownloadFailed(modelId: string, error: string): Promise<void> {
  await setDownloadState({
    modelId,
    status: 'failed',
    percent: 0,
    updatedAt: Date.now(),
    error: error.slice(0, 500),
  });
}

/**
 * Build a ProgressCallback that records download state (for the options UI)
 * and forwards to an optional caller callback.
 */
export function createProgressTracker(
  modelId: string,
  onProgress?: ProgressCallback,
): ProgressCallback {
  return (p): void => {
    const status: ModelDownloadStatus =
      p.status === 'ready' ? 'ready' : p.status === 'cached' ? 'cached' : p.status;
    void setDownloadState({
      modelId,
      status,
      percent: Math.max(0, Math.min(100, p.percent)),
      updatedAt: Date.now(),
    });
    onProgress?.(p);
  };
}
