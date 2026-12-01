/**
 * NDJSON progress seam for the knowledge-base companion (DECISIONS.md
 * ADR-020). `GET /collections/:id/status/stream` emits one JSON object per
 * line while the index runs — the same line-oriented transport as Ollama's
 * `/api/chat`.
 */
import type { IndexProgressEvent } from '../../src/types/knowledgebase';

/** Serializes one progress event to a single newline-terminated NDJSON line. */
export function encodeProgress(event: IndexProgressEvent): string {
  return `${JSON.stringify(event)}\n`;
}
