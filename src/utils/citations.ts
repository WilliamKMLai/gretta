/**
 * Formats a retrieved chunk's provenance label (`source`, `source, p. N`, or
 * `source, ¶N`) consistently across prompt excerpts, UI disclosures, and
 * Markdown history exports.
 */
export function formatChunkCitation(chunk: {
  source: string;
  locator: { page: number | null; paragraph: number | null };
}): string {
  if (chunk.locator.page !== null) {
    return `${chunk.source}, p. ${String(chunk.locator.page)}`;
  }
  if (chunk.locator.paragraph !== null) {
    return `${chunk.source}, \u00b6${String(chunk.locator.paragraph)}`;
  }
  return chunk.source;
}
