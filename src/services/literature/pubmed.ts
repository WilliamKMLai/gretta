/**
 * PubMed client over NCBI E-utilities (DECISIONS.md ADR-028, ADR-029).
 *
 * Two calls per search, because NCBI splits them: `esearch` returns PMIDs as
 * JSON, `efetch` returns the records as XML. Parsing lives in
 * `pubmed.schemas.ts`; this file owns endpoint assembly, progressive query
 * relaxation, and errors.
 *
 * NCBI enforces its limits by blocking and does not advertise limits in
 * response headers, so the conservative default pace in `etiquette.ts` governs.
 * `tool` and `email` query parameters identify the caller without setting any
 * headers (keeping requests preflight-free for NCBI).
 */
import { LiteratureError } from '../../types/errors';
import type { LiteratureRecord } from '../../types/literature';
import type { LiteratureClientConfig, LiteratureSearchClient } from './client.types';
import { createPacedRequester } from './etiquette';
import { queryText, type ApprovedQuery } from './query';
import { parseArticleSet, parsePmidList, type PubMedArticle } from './pubmed.schemas';

const DEFAULT_BASE_URL = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const DEFAULT_TIMEOUT_MS = 20_000;

/** Identifies the caller to NCBI, which asks every client to name itself. */
const TOOL_NAME = 'gretta';

/** A PubMed search result: records plus the MEDLINE status per PMID. */
export interface PubMedSearchResult {
  records: LiteratureRecord[];
  /** PMID → MEDLINE-indexed. A curation decision, not mere presence. */
  medlineIndexed: Map<string, boolean>;
}

export interface PubMedClient extends LiteratureSearchClient {
  /** Search returning the MEDLINE signal alongside the records. */
  searchDetailed(
    query: ApprovedQuery,
    limit: number,
    signal?: AbortSignal,
  ): Promise<PubMedSearchResult>;
}

export function createPubMedClient(config: LiteratureClientConfig = {}): PubMedClient {
  const baseUrl = config.baseUrl ?? DEFAULT_BASE_URL;
  const contactEmail = config.contactEmail ?? null;

  function identify(path: string): string {
    const separator = path.includes('?') ? '&' : '?';
    const email = contactEmail?.trim() ?? '';
    const contact = email === '' ? '' : `&email=${encodeURIComponent(email)}`;
    return `${baseUrl}${path}${separator}tool=${TOOL_NAME}${contact}`;
  }

  // No headers at all: keeps it a simple cross-origin GET with no preflight.
  const requestText = createPacedRequester<string>({
    source: 'pubmed',
    label: 'PubMed',
    parseResponse: (response) => response.text(),
    invalidResponseMessage: 'PubMed returned a response that could not be read.',
    transport: config.transport,
    timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    initialPacingMs: config.initialPacingMs,
  });

  const request = (path: string, signal?: AbortSignal): Promise<string> =>
    requestText(identify(path), signal);

  async function findIds(term: string, retmax: number, signal?: AbortSignal): Promise<string[]> {
    const path =
      `/esearch.fcgi?db=pubmed&retmode=json&sort=relevance` +
      `&retmax=${String(retmax)}&term=${encodeURIComponent(term)}`;
    try {
      return parsePmidList(JSON.parse(await request(path, signal)));
    } catch (cause) {
      if (signal?.aborted === true || cause instanceof LiteratureError) throw cause;
      throw new LiteratureError(
        'invalid-response',
        'pubmed',
        'PubMed returned a search response that could not be read as JSON.',
        { cause },
      );
    }
  }

  async function fetchArticles(
    query: ApprovedQuery,
    limit: number,
    signal?: AbortSignal,
  ): Promise<PubMedArticle[]> {
    const retmax = Math.max(1, Math.min(limit, 100));
    const term = queryText(query);

    /*
     * Progressive relaxation, because PubMed's Automatic Term Mapping ANDs
     * every term it is given. The strict form is tried first because when it
     * matches, it matches well; only when it comes back empty are the terms
     * OR'd, handing the ranking to PubMed's Best Match model.
     */
    let ids = await findIds(term, retmax, signal);

    if (ids.length === 0) {
      const terms = term.split(/[\s,]+/u).filter((token) => token.length > 1);
      if (terms.length > 1) {
        ids = await findIds(terms.join(' OR '), retmax, signal);
      }
    }

    if (ids.length === 0) return [];

    const xml = await request(
      `/efetch.fcgi?db=pubmed&retmode=xml&id=${ids.map(encodeURIComponent).join(',')}`,
      signal,
    );
    return parseArticleSet(xml);
  }

  return {
    id: 'pubmed',

    async search(
      query: ApprovedQuery,
      limit: number,
      signal?: AbortSignal,
    ): Promise<LiteratureRecord[]> {
      return (await fetchArticles(query, limit, signal)).map((article) => article.record);
    },

    async searchDetailed(
      query: ApprovedQuery,
      limit: number,
      signal?: AbortSignal,
    ): Promise<PubMedSearchResult> {
      const articles = await fetchArticles(query, limit, signal);
      const medlineIndexed = new Map<string, boolean>();
      for (const article of articles) {
        const pmid = article.record.pmid;
        if (pmid !== null) medlineIndexed.set(pmid, article.medlineIndexed);
      }
      return { records: articles.map((article) => article.record), medlineIndexed };
    },
  };
}
