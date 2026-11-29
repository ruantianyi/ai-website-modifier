/**
 * AI Website Modifier — ambient declarations for OPTIONAL peer dependencies.
 *
 * The local-model backends (WebLLM, Transformers.js) load via dynamic import
 * so the extension works without them installed. These declarations keep
 * `tsc --noEmit` green when the packages are absent; the dynamic imports
 * below resolve to `any`, and every call site wraps loading in try/catch
 * with a LocalModelError fallback.
 */
declare module '@mlc-ai/web-llm';
declare module '@huggingface/transformers';
