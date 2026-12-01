/**
 * Shared Ollama model name heuristics, default recommendations, and approximate
 * weight transfer sizes (ADR-026, ADR-028, ADR-034).
 *
 * Lives in `src/utils/` so `components/`, `features/ai/`, `features/settings/`,
 * and `features/knowledgebase/` share a single source of truth while respecting
 * the downward-only layer graph (ARCHITECTURE.md §5.2).
 */

export const RECOMMENDED_CHAT_MODEL = 'llama3.1:8b';
export const RECOMMENDED_CHAT_MODEL_SIZE = '~4.7 GB';
export const RECOMMENDED_VISION_MODEL = 'llava:7b';

/** Substrings shared by the embedding models Ollama publishes. */
export const EMBEDDING_HINTS = [
  'embed',
  'bge',
  'gte-',
  'e5-',
  'minilm',
  'nomic',
  'mxbai',
  'snowflake-arctic',
] as const;

export function looksLikeEmbeddingModel(name: string): boolean {
  const lower = name.toLowerCase();
  return EMBEDDING_HINTS.some((hint) => lower.includes(hint));
}

/** Substrings shared by common multimodal vision model families in Ollama. */
export const VISION_NAME_HINTS = [
  'llava',
  'vision',
  'vl',
  'moondream',
  'pixtral',
  'bakllava',
  'minicpm-v',
] as const;

export function looksLikeVisionModel(name: string): boolean {
  const lower = name.toLowerCase();
  return VISION_NAME_HINTS.some((hint) => lower.includes(hint));
}

/** Approximate weight sizes for common library tags so controls disclose transfer size upfront. */
export const KNOWN_MODEL_SIZES: Readonly<Record<string, string>> = {
  'llama3.1:8b': '~4.7 GB',
  'llama3.1': '~4.7 GB',
  'llama3.2:3b': '~2.0 GB',
  'llama3.2': '~2.0 GB',
  'nomic-embed-text:latest': '~274 MB',
  'nomic-embed-text': '~274 MB',
  'mxbai-embed-large:latest': '~670 MB',
  'mxbai-embed-large': '~670 MB',
  'bge-m3:latest': '~1.2 GB',
  'bge-m3': '~1.2 GB',
  'all-minilm:latest': '~46 MB',
  'all-minilm': '~46 MB',
  'llava:7b': '~4.7 GB',
  'llava:latest': '~4.7 GB',
  llava: '~4.7 GB',
  'moondream:latest': '~1.7 GB',
  moondream: '~1.7 GB',
  'qwen2.5vl:7b': '~6.0 GB',
  'qwen2.5vl:latest': '~6.0 GB',
  'qwen2.5vl': '~6.0 GB',
  'llama3.2-vision:11b': '~7.9 GB',
  'llama3.2-vision:latest': '~7.9 GB',
  'llama3.2-vision': '~7.9 GB',
};

export function knownModelSizeHint(modelName: string): string | undefined {
  return KNOWN_MODEL_SIZES[modelName.trim().toLowerCase()];
}
