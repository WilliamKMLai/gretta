/**
 * Public surface of features/literature.
 *
 * Note what is absent: no `ContextProvider`. ADR-028 settles that literature
 * reaches a generation only after full text is ingested into the knowledge
 * base, as an ordinary document, so nothing here is reachable from the
 * generation path.
 */
export { LiteraturePanel } from './LiteraturePanel';
export { useLiteratureStore } from './literature.store';
export { clearCache } from './cache';
