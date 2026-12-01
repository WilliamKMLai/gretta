/**
 * Knowledge-base context retrieval (ARCHITECTURE.md §16; DECISIONS.md ADR-020).
 *
 * Given the user's prompt and/or active document selection/paragraph as a
 * retrieval query, asks the companion for the top-k chunks from the
 * collections BOUND TO THE OPEN DOCUMENT, bounded by `KB_QUERY_TIMEOUT_MS`.
 *
 * Everything here is best-effort by design: a disabled feature, unbound
 * document, offline/slow companion, or empty index yields `[]` so generation
 * proceeds unchanged without RAG.
 */
import { getServices } from '../../../app/services';
import type { PromptContextVar } from '../../../types/domain';
import type { RetrievedChunk } from '../../../types/knowledgebase';
import { formatChunkCitation } from '../../../utils/citations';

/** Ceiling so a stalled companion cannot hold up generation. */
export const KB_QUERY_TIMEOUT_MS = 4_000;

/**
 * Maximum document-context characters appended to the retrieval query so local
 * embedding windows (~512–2 048 tokens) stay focused rather than diluted.
 */
export const MAX_QUERY_CONTEXT_CHARS = 1_200;

export interface RetrievalQueryInput {
  query: string;
  vars: Readonly<Partial<Record<PromptContextVar, string>>>;
}

export interface RetrieveKnowledgeBaseInput extends RetrievalQueryInput {
  /** Master switch (`settings.kbEnabled`). */
  enabled: boolean;
  /** Collections bound to the active document. */
  collectionIds: readonly string[];
  /** Cancels retrieval when the run is stopped. */
  signal: AbortSignal;
  /** Chunks to retrieve; the companion's own default applies when omitted. */
  topK?: number | undefined;
  /** Per-call timeout override (defaults to `KB_QUERY_TIMEOUT_MS`). */
  timeoutMs?: number | undefined;
}

/**
 * Single header + grounding preamble preceding retrieved excerpts.
 *
 * A knowledge base often holds unpublished work that should take precedence
 * over whatever the model absorbed in training. Stating the preference and the
 * escape hatch explicitly prevents silent fallback to general knowledge.
 */
export const EXCERPT_PREAMBLE =
  '--- excerpts from your knowledge base ---\n' +
  'Prefer these over your own general knowledge; they may contain unpublished ' +
  'or more recent work. If they do not answer the question, say so rather than ' +
  'answering from general knowledge without noting it.';

function capAtWordBoundary(raw: string, maxChars: number = MAX_QUERY_CONTEXT_CHARS): string {
  const normalized = raw.replace(/\s+/gu, ' ').trim();
  if (normalized === '' || normalized.length <= maxChars) return normalized;
  const clipped = normalized.slice(0, maxChars);
  if (normalized[maxChars] === ' ') return clipped.trimEnd();
  const lastSpace = clipped.lastIndexOf(' ');
  return lastSpace > 0 ? clipped.slice(0, lastSpace).trimEnd() : clipped;
}

/**
 * Builds the composite retrieval query sent to the KB companion:
 *  - combines `request.query.trim()` with word-boundary-capped
 *    `request.vars.selection ?? request.vars.paragraph` (`MAX_QUERY_CONTEXT_CHARS`),
 *    so selection/paragraph-only built-ins (`draft === ''`) and deictic prompts
 *    ("Support this claim with our data") retrieve relevant excerpts;
 *  - falls back to the opening `MAX_QUERY_CONTEXT_CHARS` of `request.vars.document`
 *    only when `query` (and selection/paragraph) is empty.
 */
export function buildRetrievalQuery(request: RetrievalQueryInput): string {
  const query = request.query.trim();
  const rawLocal =
    request.vars.selection !== undefined && request.vars.selection.trim() !== ''
      ? request.vars.selection
      : (request.vars.paragraph ?? '');
  const localContext = capAtWordBoundary(rawLocal);

  if (query !== '' && localContext !== '') {
    return `${query}\n\n${localContext}`;
  }
  if (query !== '') {
    return query;
  }
  if (localContext !== '') {
    return localContext;
  }
  return capAtWordBoundary(request.vars.document ?? '');
}

/**
 * Formats retrieved chunks for the prompt. Each excerpt is labeled with its
 * source and locator so the model can attribute claims, and the pane's Sources
 * list matches what the model saw.
 */
export function formatChunks(
  chunks: readonly {
    source: string;
    locator: { page: number | null; paragraph: number | null };
    text: string;
  }[],
): string {
  if (chunks.length === 0) return '';
  const body = chunks
    .map(
      (chunk, index) =>
        `[${String(index + 1)}] ${formatChunkCitation(chunk)}\n${chunk.text.trim()}`,
    )
    .join('\n\n');
  return `${EXCERPT_PREAMBLE}\n\n${body}`;
}

export async function retrieveKnowledgeBaseChunks(
  input: RetrieveKnowledgeBaseInput,
): Promise<RetrievedChunk[]> {
  if (!input.enabled || input.collectionIds.length === 0 || input.signal.aborted) {
    return [];
  }
  const query = buildRetrievalQuery(input);
  if (query === '') return [];

  const timeoutMs = input.timeoutMs ?? KB_QUERY_TIMEOUT_MS;
  const controller = new AbortController();
  const onCallerAbort = (): void => {
    controller.abort();
  };
  input.signal.addEventListener('abort', onCallerAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const chunks = await new Promise<RetrievedChunk[]>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve([]);
      }, timeoutMs);
      getServices()
        .kb.query(query, [...input.collectionIds], input.topK, controller.signal)
        .then(
          (result) => {
            resolve(result);
          },
          () => {
            resolve([]);
          },
        );
    });
    return chunks.filter((chunk) => chunk.text.trim() !== '');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    input.signal.removeEventListener('abort', onCallerAbort);
  }
}
