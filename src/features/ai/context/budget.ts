/**
 * Prompt budget allocation (DECISIONS.md ADR-025).
 *
 * `num_ctx` covers the prompt *and* the reply, and Ollama trims an over-long
 * prompt from the front without telling anyone. ADR-022 fixed the ordering so
 * the front is the expendable part; this module decides what actually gets sent
 * so overflow is measured and reported instead of discovered later.
 *
 * The sacrifice order is deliberate and fixed:
 *
 *   1. the document context — bulky, and the user can see what they selected;
 *   2. the lowest-scoring retrieved excerpts, whole chunks at a time;
 *   3. never the instruction — a prompt without its instruction is not a
 *      smaller request, it is a different one, so that case blocks instead.
 *
 * Excerpts outrank the document deliberately: they were selected *because* they
 * matched, they are small, and dropping them silently while still citing them
 * is precisely the bug that motivated this work.
 */
import type { RetrievedChunk } from '../../../types/knowledgebase';
import { estimateTokens, charsForTokens, trimMiddle } from '../../../utils/tokens';
import { formatChunks } from './knowledgeBaseProvider';

/** Share of the prompt budget retrieved excerpts may collectively occupy. */
export const MAX_EXCERPT_SHARE = 0.5;

/**
 * Tokens charged per attached image (ADR-034).
 *
 * An image is not free: llama3.2-vision spends ~1601 tokens on a single 1120px
 * tile, and comparable models are in the same range. Leaving that out of the
 * budget would let a prompt that "fits" overflow `num_ctx` once the images are
 * counted, and Ollama trims the overflow off the front without saying so — the
 * exact silent-truncation failure this module exists to prevent, arriving
 * through a new door.
 */
export const IMAGE_TOKEN_ESTIMATE = 1600;

/** What was given up to make the request fit, for reporting to the user. */
export interface TrimNote {
  kind: 'document-trimmed' | 'document-dropped' | 'excerpt-dropped';
  detail: string;
}

export interface BudgetInput {
  /** `num_ctx` for this run. */
  contextLength: number;
  /** Percentage of the window held back for the reply. */
  reservePct: number;
  /** Instruction text (draft and/or rendered template) — never trimmed. */
  instruction: string;
  /** Document context, when a context source is selected. */
  documentContext: string | null;
  /** Retrieved knowledge-base chunks, best-scoring first. */
  chunks: readonly RetrievedChunk[];
  /** Calibrated characters-per-token ratio for the model in use. */
  charsPerToken: number;
  /** Images attached to this run; each is charged `IMAGE_TOKEN_ESTIMATE`. */
  imageCount?: number;
}

export interface BudgetResult {
  /** Tokens available for the prompt after reserving reply space. */
  limitTokens: number;
  /** Estimated prompt size after any trimming. */
  estimatedTokens: number;
  /** `estimatedTokens / limitTokens` as a percentage (may exceed 100). */
  usagePct: number;
  /** Document context to actually send. */
  documentContext: string | null;
  /** Chunks to actually send and cite. */
  chunks: RetrievedChunk[];
  /** Formatted excerpt text for surviving chunks, or `''` when none remain. */
  excerptsText: string;
  /** What was sacrificed, in the order it was given up. */
  trimmed: TrimNote[];
  /** True when the request cannot fit even with everything trimmable removed. */
  overflow: boolean;
}

/** Drops the weakest-scoring chunk, or returns null when none remain. */
function dropWeakestChunk(chunks: RetrievedChunk[]): TrimNote | null {
  if (chunks.length === 0) return null;
  let target = -1;
  let worst = Number.POSITIVE_INFINITY;
  chunks.forEach((chunk, index) => {
    if (chunk.score <= worst) {
      worst = chunk.score;
      target = index;
    }
  });
  if (target === -1) return null;
  const [removed] = chunks.splice(target, 1);
  return {
    kind: 'excerpt-dropped',
    detail: removed === undefined ? 'one excerpt' : `${removed.source} (lowest match)`,
  };
}

/**
 * Decides what fits. Pure: returns the material to send plus a record of what
 * was given up; the caller reports it and sends the result.
 */
export function allocateBudget(input: BudgetInput): BudgetResult {
  const { charsPerToken } = input;
  const reserve = Math.min(90, Math.max(0, input.reservePct)) / 100;
  const limitTokens = Math.max(1, Math.floor(input.contextLength * (1 - reserve)));

  // Images are charged with the instruction rather than being trimmable: an
  // image the user attached is the subject of the question, so dropping it to
  // make room would answer a different one.
  const imageTokens = (input.imageCount ?? 0) * IMAGE_TOKEN_ESTIMATE;
  const instructionTokens = estimateTokens(input.instruction, charsPerToken) + imageTokens;
  const trimmed: TrimNote[] = [];
  const chunks = [...input.chunks];
  let documentContext = input.documentContext;

  let excerptsText = formatChunks(chunks);
  let excerptTokens = excerptsText === '' ? 0 : estimateTokens(excerptsText, charsPerToken);

  // Excerpts get a share cap of their own, so retrieval can never crowd out
  // the document entirely before the document has even been considered.
  const excerptCap = Math.floor(limitTokens * MAX_EXCERPT_SHARE);
  while (excerptTokens > excerptCap && chunks.length > 0) {
    const note = dropWeakestChunk(chunks);
    if (note === null) break;
    trimmed.push(note);
    excerptsText = formatChunks(chunks);
    excerptTokens = excerptsText === '' ? 0 : estimateTokens(excerptsText, charsPerToken);
  }

  const used = (): number =>
    instructionTokens +
    excerptTokens +
    (documentContext === null ? 0 : estimateTokens(documentContext, charsPerToken));

  // 1. Trim the document context.
  if (used() > limitTokens && documentContext !== null) {
    const room = limitTokens - instructionTokens - excerptTokens;
    if (room <= 0) {
      trimmed.push({ kind: 'document-dropped', detail: 'the document context did not fit' });
      documentContext = null;
    } else {
      const before = documentContext.length;
      documentContext = trimMiddle(documentContext, charsForTokens(room, charsPerToken));
      trimmed.push({
        kind: 'document-trimmed',
        detail: `document context shortened by ${(before - documentContext.length).toLocaleString()} characters`,
      });
    }
  }

  // 2. Give up excerpts, weakest first, only once the document is exhausted.
  while (used() > limitTokens && chunks.length > 0) {
    const note = dropWeakestChunk(chunks);
    if (note === null) break;
    trimmed.push(note);
    excerptsText = formatChunks(chunks);
    excerptTokens = excerptsText === '' ? 0 : estimateTokens(excerptsText, charsPerToken);
  }

  const estimatedTokens = used();
  return {
    limitTokens,
    estimatedTokens,
    usagePct: Math.round((estimatedTokens / limitTokens) * 100),
    documentContext,
    chunks,
    excerptsText,
    trimmed,
    // 3. Only the instruction is left and it still does not fit.
    overflow: estimatedTokens > limitTokens,
  };
}

/** One-line summary for the pane, or null when nothing needs saying. */
export function describeBudget(result: BudgetResult): string | null {
  if (result.overflow) {
    return `This prompt needs about ${result.estimatedTokens.toLocaleString()} tokens but only ${result.limitTokens.toLocaleString()} are available. Raise the context length in Settings, or use a narrower context source.`;
  }
  if (result.trimmed.length === 0) return null;
  return `To fit the context window: ${result.trimmed.map((note) => note.detail).join('; ')}.`;
}
