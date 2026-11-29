/**
 * AI Website Modifier — ambient declarations for OPTIONAL local-model runtimes.
 *
 * The extension works without these peer dependencies: both the generation
 * layer (src/ai/localModels.ts) and the options download UI load them through
 * guarded dynamic imports with clear errors when they are missing.
 *
 * This file exists only so `tsc --noEmit` passes without the packages
 * installed. If the real packages are ever added to package.json, DELETE this
 * file so their own bundled types take over (keeping both would conflict).
 */

declare module '@mlc-ai/web-llm' {
  export interface WebLLMInitProgressReport {
    progress?: number;
    text?: string;
    timeElapsed?: number;
  }
  export interface WebLLMChatCompletionChoice {
    message?: { content?: string };
  }
  export interface WebLLMChatCompletion {
    choices?: WebLLMChatCompletionChoice[];
  }
  export interface WebLLMEngine {
    chat: {
      completions: {
        create(options: {
          messages: Array<{ role: string; content: string }>;
          temperature?: number;
          max_tokens?: number;
        }): Promise<WebLLMChatCompletion>;
      };
    };
    unload?: () => Promise<void>;
  }
  export function CreateMLCEngine(
    modelId: string,
    options?: { initProgressCallback?: (report: WebLLMInitProgressReport) => void },
  ): Promise<WebLLMEngine>;
}

declare module '@huggingface/transformers' {
  export interface TransformersProgressReport {
    progress?: number;
    status?: string;
    file?: string;
  }
  export type TransformersPipelineResult =
    | Array<{ generated_text?: string }>
    | { generated_text?: string };
  export type TransformersPipeline = (
    input: string,
    options?: { max_new_tokens?: number; temperature?: number; return_full_text?: boolean },
  ) => Promise<TransformersPipelineResult>;
  export function pipeline(
    task: string,
    model: string,
    options?: {
      dtype?: string;
      device?: string;
      progress_callback?: (report: TransformersProgressReport) => void;
    },
  ): Promise<TransformersPipeline>;
}
