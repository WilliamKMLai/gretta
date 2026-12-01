/**
 * Public surface of services/literature. Other layers import from here only
 * (`boundaries/entry-point`, ARCHITECTURE.md §5.2).
 *
 * Note what is deliberately absent: nothing here is reachable from the
 * generation path. ADR-028 settles that literature results enter a prompt only
 * after being ingested into the knowledge base, as ordinary documents, so there
 * is no context provider to export and `useGeneration` never imports this
 * module.
 */
export type { ApprovedQuery } from './query';
export { MAX_QUERY_CHARS, approveQuery, queryText } from './query';

export { applyRankAdjustments, embeddableText, rankByOverlap, rankByRelevance } from './rank';

export { assessUpdates, describeCredibility, verificationStatus } from './credibility';

export type { LiteratureClientConfig } from './client.types';
export { createCrossrefClient } from './crossref';

export type { OpenAlexClient } from './openalex';
export { createOpenAlexClient } from './openalex';

export type { PubMedClient } from './pubmed';
export { createPubMedClient } from './pubmed';
