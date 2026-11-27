/**
 * AI Website Modifier — Chrome built-in AI (Gemini Nano) wrapper.
 *
 * Direct session API over the built-in Prompt APIs (modern `LanguageModel`
 * and legacy `window.ai`), with availability detection and model-download
 * progress. Zero API key, zero network cost, fully on-device.
 *
 * The unified pipeline (router.ts) reaches Nano through localModels'
 * generateLocal; this module is the lower-level session API for callers that
 * want explicit control (options UI, warm-up, custom prompts).
 */

export type BuiltInApi = 'language-model' | 'window.ai' | 'none';

export interface BuiltInAiStatus {
  available: boolean;
  api: BuiltInApi;
  /** Raw availability state ("available", "downloadable", "readily", …). */
  state: string;
  detail: string;
}

interface UnknownSession {
  prompt?: (input: string, options?: unknown) => Promise<unknown>;
  destroy?: () => void;
}

interface LanguageModelNamespace {
  availability?: (options?: unknown) => Promise<string>;
  create?: (options?: Record<string, unknown>) => Promise<UnknownSession>;
}

interface WindowAiNamespace {
  canCreateTextSession?: () => Promise<string>;
  createTextSession?: (options?: unknown) => Promise<UnknownSession>;
}

function globals(): { lm?: LanguageModelNamespace; wai?: WindowAiNamespace } {
  const g = globalThis as unknown as {
    LanguageModel?: LanguageModelNamespace;
    ai?: WindowAiNamespace;
  };
  return { lm: g.LanguageModel, wai: g.ai };
}

/** Detect Chrome's built-in Gemini Nano prompt APIs (new + legacy). */
export async function detectBuiltInAi(): Promise<BuiltInAiStatus> {
  const { lm, wai } = globals();
  if (lm?.availability) {
    try {
      const state = await lm.availability();
      return {
        available: state === 'available' || state === 'downloadable' || state === 'downloading',
        api: 'language-model',
        state,
        detail: `LanguageModel.availability() = ${state}`,
      };
    } catch (err) {
      return { available: false, api: 'language-model', state: 'error', detail: String(err) };
    }
  }
  if (wai?.canCreateTextSession) {
    try {
      const state = await wai.canCreateTextSession();
      return {
        available: state === 'readily' || state === 'after-download',
        api: 'window.ai',
        state,
        detail: `ai.canCreateTextSession() = ${state}`,
      };
    } catch (err) {
      return { available: false, api: 'window.ai', state: 'error', detail: String(err) };
    }
  }
  return {
    available: false,
    api: 'none',
    state: 'missing',
    detail: 'No built-in AI API found in this browser.',
  };
}

export interface BuiltInDownloadProgress {
  loaded: number;
  total: number;
  /** 0–100 (0 when the total is unknown). */
  percent: number;
}

export interface BuiltInSessionOptions {
  system?: string;
  signal?: AbortSignal;
  temperature?: number;
  topK?: number;
  /** Fired while Chrome downloads the Nano model weights. */
  onDownloadProgress?: (p: BuiltInDownloadProgress) => void;
}

export interface BuiltInSession {
  api: Exclude<BuiltInApi, 'none'>;
  prompt: (input: string) => Promise<string>;
  destroy: () => void;
}

interface DownloadMonitor {
  addEventListener: (
    type: string,
    cb: (e: { loaded?: number; total?: number }) => void,
  ) => void;
}

/** Create a reusable built-in AI session (caller must destroy it). */
export async function createBuiltInSession(
  options: BuiltInSessionOptions = {},
): Promise<BuiltInSession> {
  const { lm, wai } = globals();
  if (lm?.create) {
    const monitor = options.onDownloadProgress
      ? (m: DownloadMonitor): void => {
          m.addEventListener('downloadprogress', (e) => {
            const loaded = e.loaded ?? 0;
            const total = e.total ?? 0;
            options.onDownloadProgress?.({
              loaded,
              total,
              percent: total > 0 ? Math.round((loaded / total) * 100) : 0,
            });
          });
        }
      : undefined;
    const session = await lm.create({
      ...(options.system ? { systemPrompt: options.system } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
      ...(typeof options.topK === 'number' ? { topK: options.topK } : {}),
      ...(monitor ? { monitor } : {}),
    });
    if (!session.prompt) throw new Error('Built-in AI session has no prompt() method.');
    const promptFn = session.prompt.bind(session);
    return {
      api: 'language-model',
      prompt: async (input: string): Promise<string> => String(await promptFn(input)),
      destroy: (): void => {
        session.destroy?.();
      },
    };
  }
  if (wai?.createTextSession) {
    const session = await wai.createTextSession();
    if (!session.prompt) throw new Error('window.ai session has no prompt() method.');
    const promptFn = session.prompt.bind(session);
    // Legacy API has no system prompt slot: prefix it to every input.
    const prefix = options.system ? `${options.system}\n\n` : '';
    return {
      api: 'window.ai',
      prompt: async (input: string): Promise<string> => String(await promptFn(prefix + input)),
      destroy: (): void => {
        session.destroy?.();
      },
    };
  }
  throw new Error('Chrome built-in AI is not available in this browser.');
}

/** One-shot prompt: creates a session, prompts once, destroys it. */
export async function promptBuiltIn(
  prompt: string,
  options: BuiltInSessionOptions = {},
): Promise<string> {
  const session = await createBuiltInSession(options);
  try {
    return await session.prompt(prompt);
  } finally {
    session.destroy();
  }
}
