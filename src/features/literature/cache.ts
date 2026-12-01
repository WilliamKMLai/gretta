/**
 * Literature search result cache and recent-search history (DECISIONS.md
 * ADR-028, "Caching and its own privacy surface").
 *
 * Durable and user-deletable, persisted through `StorageService` (ADR-006's
 * versioned envelopes) so `listEntries` powers "Recent searches" across task
 * pane reloads and `clearCache` deletes the stored record outright.
 *
 * Cached entries hold the *retrieved, enriched* records — signals and update
 * checks included — plus `passageHash`. Reusing an entry (`reuseSearch`)
 * replays the stored ordering immediately when `passageHash` matches the
 * current selection, and re-embeds locally when the selection has changed.
 */
import { z } from 'zod';
import type { ZodType } from 'zod';
import { STORAGE_KEYS, storageService } from '../../services/storage';
import type {
  AssessedRecord,
  Contributor,
  CredibilitySignals,
  CrossrefSignals,
  IssuedDate,
  LiteratureRecord,
  LiteratureSourceId,
  OpenAlexSignals,
  PubMedSignals,
  UpdateStatus,
  WorkUpdate,
} from '../../types/literature';
import type { FailedSource, RankingMode, SourceQuery } from './literature.store';

/** ADR-028: a day is long enough to reward re-visiting a passage, short enough
 * that results don't go stale against a literature that keeps publishing. */
const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Bounded rather than unbounded: results carry full abstracts, and
 * `localStorage` is a ~5 MB budget shared with settings, history, and
 * prompts. 20 entries is generous for one writing session (each is a distinct
 * query+source+filter combination, not a distinct search click) while keeping
 * the worst case small relative to that budget.
 */
const MAX_ENTRIES = 20;

const ContributorSchema = z.object({
  family: z.string(),
  given: z.string().nullable(),
}) satisfies ZodType<Contributor>;

const IssuedDateSchema = z.object({
  year: z.number(),
  month: z.number().nullable(),
  day: z.number().nullable(),
}) satisfies ZodType<IssuedDate>;

const WorkTypeSchema = z.enum([
  'article',
  'preprint',
  'review',
  'editorial',
  'letter',
  'erratum',
  'chapter',
  'dataset',
  'other',
]);

const LiteratureSourceIdSchema = z.enum([
  'pubmed',
  'crossref',
  'biorxiv',
  'medrxiv',
  'openalex',
]) satisfies ZodType<LiteratureSourceId>;

const LiteratureRecordSchema = z.object({
  id: z.string(),
  doi: z.string().nullable(),
  pmid: z.string().nullable(),
  arxivId: z.string().nullable(),
  openAlexId: z.string().nullable(),
  title: z.string(),
  authors: z.array(ContributorSchema),
  containerTitle: z.string().nullable(),
  issued: IssuedDateSchema.nullable(),
  abstract: z.string().nullable(),
  type: WorkTypeSchema,
  url: z.string().nullable(),
  discoveredVia: LiteratureSourceIdSchema,
}) satisfies ZodType<LiteratureRecord>;

const OpenAlexSignalsSchema = z.object({
  venueKnown: z.boolean(),
  venueInDoaj: z.boolean().nullable(),
  venueIsOa: z.boolean().nullable(),
  venueMeanCitedness: z.number().nullable(),
  venueHIndex: z.number().nullable(),
  venueApcUsd: z.number().nullable(),
  fwci: z.number().nullable(),
  citedByPercentileYear: z.number().nullable(),
  citedByCount: z.number().nullable(),
  isParatext: z.boolean().nullable(),
}) satisfies ZodType<OpenAlexSignals>;

const PubMedSignalsSchema = z.object({
  inPubMed: z.boolean(),
  medlineIndexed: z.boolean().nullable(),
}) satisfies ZodType<PubMedSignals>;

const CrossrefSignalsSchema = z.object({
  registered: z.boolean(),
  hasDepositedReferences: z.boolean().nullable(),
  memberName: z.string().nullable(),
}) satisfies ZodType<CrossrefSignals>;

const CredibilitySignalsSchema = z.object({
  openAlex: OpenAlexSignalsSchema.nullable(),
  pubmed: PubMedSignalsSchema.nullable(),
  crossref: CrossrefSignalsSchema.nullable(),
}) satisfies ZodType<CredibilitySignals>;

const UpdateTypeSchema = z.enum([
  'retraction',
  'partial-retraction',
  'withdrawal',
  'removal',
  'expression-of-concern',
  'correction',
  'reinstatement',
  'other',
]);

const WorkUpdateSchema = z.object({
  type: UpdateTypeSchema,
  source: z.string(),
  noticeDoi: z.string().nullable(),
  label: z.string(),
  date: z.string().nullable(),
}) satisfies ZodType<WorkUpdate>;

const UpdateStatusSchema = z.object({
  checked: z.boolean(),
  updates: z.array(WorkUpdateSchema),
}) satisfies ZodType<UpdateStatus>;

const AssessedRecordSchema = z.object({
  record: LiteratureRecordSchema,
  signals: CredibilitySignalsSchema,
  updates: UpdateStatusSchema,
  relevance: z.number().nullable(),
}) satisfies ZodType<AssessedRecord>;

const SourceQuerySchema = z.object({
  source: z.string(),
  query: z.string(),
  note: z.string().optional(),
}) satisfies ZodType<SourceQuery>;

const FailedSourceSchema = z.object({
  source: z.string(),
  message: z.string(),
}) satisfies ZodType<FailedSource>;

const RankingModeSchema = z.enum([
  'semantic',
  'lexical',
  'source-order',
]) satisfies ZodType<RankingMode>;

const CacheEntrySchema = z.object({
  key: z.string(),
  storedAt: z.string(),
  results: z.array(AssessedRecordSchema),
  ranking: RankingModeSchema,
  rankingNote: z.string().nullable(),
  sentQueries: z.array(SourceQuerySchema),
  /**
   * Sources that failed on the search that produced this entry (ADR-032), so
   * reusing it reproduces the same warning rather than presenting a degraded
   * result set as a complete one.
   */
  failedSources: z.array(FailedSourceSchema).default([]),
  /**
   * Denormalized copy of what went into `cacheKey`, kept alongside it rather
   * than parsed back out of it — this is what "Recent searches" (`listEntries`)
   * displays and offers to reuse.
   */
  query: z.string(),
  sources: z.array(z.string()),
  fromYear: z.number().nullable(),
  resultsPerSource: z.number(),
  /** `hashPassage` of the passage this entry was last ranked against. */
  passageHash: z.string(),
});

const CachePayloadSchema = z.object({ entries: z.array(CacheEntrySchema) });

export type CacheEntry = z.infer<typeof CacheEntrySchema>;
/**
 * The write-side shape. Differs from `CacheEntry` only in that defaulted
 * fields are optional, so callers and fixtures need not supply `failedSources`
 * when empty.
 */
type CacheEntryInput = z.input<typeof CacheEntrySchema>;

/**
 * Stable cache key over the normalized query text, sorted enabled source set,
 * year filter, and per-source result count.
 */
export function cacheKey(
  normalizedQuery: string,
  enabledSources: readonly string[],
  fromYear: number | null,
  resultsPerSource: number,
): string {
  return JSON.stringify([normalizedQuery, [...enabledSources].sort(), fromYear, resultsPerSource]);
}

/** The `enabledSources` argument `cacheKey` wants, from a `litSources`-shaped record. */
export function enabledSourceKeys(sources: Record<string, boolean>): string[] {
  return Object.entries(sources)
    .filter(([, on]) => on)
    .map(([source]) => source);
}

/**
 * FNV-1a, 32-bit, hex-encoded. Deliberately non-cryptographic — detects whether
 * the current passage matches the one a cache entry was last ranked against
 * without storing manuscript text in `localStorage` (ADR-028).
 */
export function hashPassage(passage: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < passage.length; i += 1) {
    hash ^= passage.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

async function readPayload(): Promise<CacheEntry[]> {
  const payload = await storageService.get(STORAGE_KEYS.literatureCache, CachePayloadSchema);
  return payload?.entries ?? [];
}

async function writePayload(entries: readonly CacheEntryInput[]): Promise<void> {
  await storageService.set(STORAGE_KEYS.literatureCache, { entries });
}

/**
 * Writes an entry, replacing any existing one for the same key and evicting
 * the oldest entries past `MAX_ENTRIES`. Storage-quota failures propagate to
 * the caller, which treats caching as best-effort.
 */
export async function writeCache(
  key: string,
  payload: Omit<CacheEntryInput, 'key' | 'storedAt'>,
): Promise<void> {
  const existing = await readPayload();
  const withoutKey = existing.filter((candidate) => candidate.key !== key);
  const next = [...withoutKey, { key, storedAt: new Date().toISOString(), ...payload }];
  while (next.length > MAX_ENTRIES) next.shift();
  await writePayload(next);
}

/** Deletes the cache outright — a real removal, not a tombstone or a flag. */
export async function clearCache(): Promise<void> {
  await storageService.remove(STORAGE_KEYS.literatureCache);
}

/**
 * Lists cached searches newest-first for the "Recent searches" UI, pruning
 * expired entries from storage on the way out.
 */
export async function listEntries(): Promise<CacheEntry[]> {
  const entries = await readPayload();
  const now = Date.now();
  const live = entries.filter((entry) => {
    const age = now - Date.parse(entry.storedAt);
    return Number.isFinite(age) && age <= TTL_MS;
  });
  if (live.length !== entries.length) await writePayload(live);
  return [...live].sort((a, b) => Date.parse(b.storedAt) - Date.parse(a.storedAt));
}
