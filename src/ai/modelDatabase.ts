/**
 * AI Website Modifier — comprehensive model database + type-ahead search.
 *
 * Curated model IDs per provider (stable, well-known tags; the field always
 * accepts free text too, so brand-new models work on day one). Dynamic
 * sources (Ollama /api/tags, LM Studio /v1/models) merge in at pick time
 * with graceful offline fallback to this static list.
 */

export interface CatalogModel {
  id: string;
  label: string;
  note?: string;
}

const M = (id: string, label?: string, note?: string): CatalogModel => ({
  id,
  label: label ?? id,
  ...(note ? { note } : {}),
});

export const PROVIDER_MODEL_CATALOG: Record<string, CatalogModel[]> = {
  openai: [
    M('gpt-4o-mini', 'GPT-4o mini', 'cheap + fast default'),
    M('gpt-4o', 'GPT-4o', 'strongest multimodal'),
    M('gpt-4.1-mini', 'GPT-4.1 mini'),
    M('gpt-4.1', 'GPT-4.1'),
    M('o4-mini', 'o4 mini', 'reasoning, cheap'),
    M('o3', 'o3', 'reasoning, strong'),
    M('gpt-3.5-turbo', 'GPT-3.5 Turbo', 'legacy cheap'),
  ],
  anthropic: [
    M('claude-3-5-haiku-latest', 'Claude 3.5 Haiku', 'cheap + fast default'),
    M('claude-3-7-sonnet-latest', 'Claude 3.7 Sonnet', 'strong default'),
    M('claude-3-5-sonnet-latest', 'Claude 3.5 Sonnet'),
    M('claude-3-opus-latest', 'Claude 3 Opus', 'largest, slow'),
  ],
  gemini: [
    M('gemini-2.0-flash', 'Gemini 2.0 Flash', 'cheap + fast default'),
    M('gemini-2.0-flash-lite', 'Gemini 2.0 Flash-Lite', 'cheapest'),
    M('gemini-2.5-pro', 'Gemini 2.5 Pro', 'strongest'),
    M('gemini-1.5-flash', 'Gemini 1.5 Flash'),
    M('gemini-1.5-pro', 'Gemini 1.5 Pro'),
  ],
  mistral: [
    M('mistral-small-latest', 'Mistral Small', 'cheap default'),
    M('mistral-medium-latest', 'Mistral Medium'),
    M('mistral-large-latest', 'Mistral Large', 'strongest'),
    M('codestral-latest', 'Codestral', 'code-tuned'),
    M('mistral-embed', 'Mistral Embed', 'embeddings (not for restyle)'),
  ],
  groq: [
    M('llama-3.3-70b-versatile', 'Llama 3.3 70B', 'strong default'),
    M('llama-3.1-8b-instant', 'Llama 3.1 8B', 'fast + cheap'),
    M('mixtral-8x7b-32768', 'Mixtral 8x7B', 'long context'),
    M('gemma2-9b-it', 'Gemma 2 9B'),
  ],
  together: [
    M('meta-llama/Llama-3.3-70B-Instruct-Turbo', 'Llama 3.3 70B Turbo'),
    M('meta-llama/Llama-3.1-8B-Instruct-Turbo', 'Llama 3.1 8B Turbo', 'cheap'),
    M('Qwen/Qwen2.5-72B-Instruct-Turbo', 'Qwen 2.5 72B Turbo'),
    M('deepseek-ai/DeepSeek-V3', 'DeepSeek V3', 'strong, cheap'),
  ],
  openrouter: [
    M('openai/gpt-4o-mini', 'GPT-4o mini via OpenRouter'),
    M('anthropic/claude-3-7-sonnet', 'Claude 3.7 Sonnet via OpenRouter'),
    M('meta-llama/llama-3.3-70b-instruct', 'Llama 3.3 70B via OpenRouter'),
    M('google/gemini-2.0-flash-001', 'Gemini 2.0 Flash via OpenRouter'),
    M('deepseek/deepseek-chat', 'DeepSeek V3 via OpenRouter', 'cheap + strong'),
  ],
  deepseek: [
    M('deepseek-chat', 'DeepSeek Chat (V3)', 'cheap + strong default'),
    M('deepseek-reasoner', 'DeepSeek Reasoner (R1)', 'reasoning (slow for CSS)'),
  ],
  xai: [
    M('grok-3-mini', 'Grok 3 Mini', 'cheap default'),
    M('grok-3', 'Grok 3'),
    M('grok-2-vision-1212', 'Grok 2 Vision', 'vision input'),
  ],
  cohere: [
    M('command-r-plus', 'Command R+', 'strong default'),
    M('command-r', 'Command R', 'cheap'),
    M('command-light', 'Command Light', 'fast'),
  ],
  fireworks: [
    M('accounts/fireworks/models/llama-v3p3-70b-instruct', 'Llama 3.3 70B'),
    M('accounts/fireworks/models/qwen2p5-72b-instruct', 'Qwen 2.5 72B'),
    M('accounts/fireworks/models/deepseek-v3', 'DeepSeek V3'),
  ],
  perplexity: [
    M('sonar', 'Sonar', 'fast default'),
    M('sonar-pro', 'Sonar Pro', 'stronger'),
    M('sonar-reasoning', 'Sonar Reasoning', 'shows its work'),
  ],
  ollama: [
    M('llama3.1', 'Llama 3.1 8B', '~4.7 GB · needs 8+ GB RAM (default)'),
    M('qwen2.5:7b', 'Qwen 2.5 7B', '~4.7 GB · needs 16+ GB RAM (best local)'),
    M('qwen2.5:3b', 'Qwen 2.5 3B', '~1.9 GB · needs 8+ GB RAM'),
    M('llama3.2:3b', 'Llama 3.2 3B', '~2 GB · needs 8+ GB RAM'),
    M('llama3.2:1b', 'Llama 3.2 1B', '~1.3 GB · needs 4+ GB RAM'),
    M('qwen2.5:1.5b', 'Qwen 2.5 1.5B', '~1 GB · needs 4+ GB RAM'),
    M('qwen2.5:0.5b', 'Qwen 2.5 0.5B', '~400 MB · needs 2+ GB RAM (tiny)'),
  ],
  'custom-openai': [
    M('gpt-4o-mini', 'GPT-4o mini (common proxy model)'),
    M('gpt-4o', 'GPT-4o (common proxy model)'),
    M('meta-llama/Llama-3.1-70B-Instruct', 'Llama 3.1 70B (common OSS proxy)'),
    M('default', 'Server default (whatever the endpoint serves)'),
  ],
};

/** Providers whose model must be free text (server-defined deployments). */
export const FREE_TEXT_ONLY: ReadonlySet<string> = new Set(['azure-openai']);

/**
 * Type-ahead search: prefix matches first, then substring matches on id or
 * label, capped. Always safe to ignore — the field accepts any typed tag.
 */
export function searchCatalogModels(
  provider: string,
  query: string,
  extra: CatalogModel[] = [],
  limit = 8,
): CatalogModel[] {
  const needle = query.trim().toLowerCase();
  const pool = [...extra, ...(PROVIDER_MODEL_CATALOG[provider] ?? [])];
  const seen = new Set<string>();
  const deduped = pool.filter((m) => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
  if (!needle) return deduped.slice(0, limit);
  const starts: CatalogModel[] = [];
  const contains: CatalogModel[] = [];
  for (const m of deduped) {
    const hay = `${m.id} ${m.label}`.toLowerCase();
    if (m.id.toLowerCase().startsWith(needle) || m.label.toLowerCase().startsWith(needle)) {
      starts.push(m);
    } else if (hay.includes(needle)) {
      contains.push(m);
    }
    if (starts.length + contains.length >= limit) break;
  }
  return [...starts, ...contains].slice(0, limit);
}
