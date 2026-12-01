/**
 * KB retrieval tests. Retrieval is best-effort context (ADR-020): every failure
 * or timeout path must yield `[]`, never an exception into generation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setServices } from '../../../app/services';
import type { KnowledgeBaseClient } from '../../../services/knowledgebase';
import type { RetrievedChunk } from '../../../types/knowledgebase';
import {
  EXCERPT_PREAMBLE,
  MAX_QUERY_CONTEXT_CHARS,
  buildRetrievalQuery,
  formatChunks,
  retrieveKnowledgeBaseChunks,
} from './knowledgeBaseProvider';

const chunk = (over: Partial<RetrievedChunk> = {}): RetrievedChunk => ({
  collectionId: 'refs',
  source: 'paper.pdf',
  locator: { page: 3, paragraph: null },
  text: 'Chlorophyll reflects green light.',
  score: 0.7,
  ...over,
});

function stubKb(query: KnowledgeBaseClient['query']): void {
  const kb: KnowledgeBaseClient = {
    health: vi.fn(),
    listCollections: vi.fn(),
    upsertCollection: vi.fn(),
    deleteCollection: vi.fn(),
    reindexCollection: vi.fn(),
    getFigure: vi.fn(() => Promise.resolve(null)),
    pickFolder: vi.fn(),
    query,
  };
  setServices({ kb });
}

const signal = new AbortController().signal;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('formatChunks', () => {
  it('cites pages, paragraphs, and bare files distinctly under a single header', () => {
    const text = formatChunks([
      chunk(),
      chunk({ source: 'notes.md', locator: { page: null, paragraph: 2 } }),
      chunk({ source: 'plain.txt', locator: { page: null, paragraph: null } }),
    ]);
    expect(text.startsWith(EXCERPT_PREAMBLE)).toBe(true);
    expect(text.match(/--- excerpts from your knowledge base ---/giu)).toHaveLength(1);
    expect(text).toContain('[1] paper.pdf, p. 3');
    expect(text).toContain('[2] notes.md, ¶2');
    expect(text).toContain('[3] plain.txt\n');
  });

  it('returns empty string when given no chunks', () => {
    expect(formatChunks([])).toBe('');
  });
});

describe('buildRetrievalQuery', () => {
  it('uses selection or paragraph when query is empty (selection/paragraph-only built-ins)', () => {
    expect(
      buildRetrievalQuery({
        query: '   ',
        vars: { selection: 'ATP synthase catalytic turnover increased twofold.' },
      }),
    ).toBe('ATP synthase catalytic turnover increased twofold.');

    expect(
      buildRetrievalQuery({
        query: '',
        vars: { paragraph: 'Paragraph prose from manuscript.' },
      }),
    ).toBe('Paragraph prose from manuscript.');
  });

  it('combines draft query with selection on deictic selection prompts', () => {
    expect(
      buildRetrievalQuery({
        query: '  Support this claim with our data  ',
        vars: { selection: 'Mitochondrial membrane potential dropped by 42%.' },
      }),
    ).toBe('Support this claim with our data\n\nMitochondrial membrane potential dropped by 42%.');
  });

  it('caps selection/paragraph context at MAX_QUERY_CONTEXT_CHARS on a word boundary', () => {
    const longSelection = 'abcdef '.repeat(250); // 1 750 chars, 7 chars per word+space
    const built = buildRetrievalQuery({
      query: '',
      vars: { selection: longSelection },
    });
    expect(built.length).toBeLessThanOrEqual(MAX_QUERY_CONTEXT_CHARS);
    expect(built.endsWith('abcdef')).toBe(true);
  });

  it('falls back to opening 1,200 chars of document ONLY when query is empty', () => {
    const longDoc = 'manuscript '.repeat(200);
    const fallback = buildRetrievalQuery({
      query: '   ',
      vars: { document: longDoc },
    });
    expect(fallback.length).toBeGreaterThan(0);
    expect(fallback.length).toBeLessThanOrEqual(MAX_QUERY_CONTEXT_CHARS);
    expect(fallback.endsWith('manuscript')).toBe(true);

    // Explicit query with Whole document context is NOT diluted by document opening
    expect(
      buildRetrievalQuery({
        query: 'What buffer molarity did we use?',
        vars: { document: longDoc },
      }),
    ).toBe('What buffer molarity did we use?');
  });
});

describe('retrieveKnowledgeBaseChunks', () => {
  const baseRequest = {
    enabled: true,
    collectionIds: ['refs'],
    query: 'why is it green',
    vars: {},
    signal,
  };

  it('returns retrieved chunks and drops blank-text entries', async () => {
    stubKb(() => Promise.resolve([chunk(), chunk({ text: '   ' })]));
    const chunks = await retrieveKnowledgeBaseChunks(baseRequest);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.source).toBe('paper.pdf');
  });

  it('retrieves against selection when draft is empty (built-in templates)', async () => {
    const query = vi.fn<KnowledgeBaseClient['query']>(() => Promise.resolve([chunk()]));
    stubKb(query);
    const chunks = await retrieveKnowledgeBaseChunks({
      ...baseRequest,
      query: '',
      vars: { selection: 'Selected hypothesis paragraph' },
    });
    expect(query).toHaveBeenCalledWith(
      'Selected hypothesis paragraph',
      ['refs'],
      undefined,
      expect.any(AbortSignal),
    );
    expect(chunks).toHaveLength(1);
  });

  it('contributes nothing when the feature is disabled', async () => {
    const query = vi.fn<KnowledgeBaseClient['query']>(() => Promise.resolve([]));
    stubKb(query);
    const chunks = await retrieveKnowledgeBaseChunks({ ...baseRequest, enabled: false });
    expect(chunks).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('contributes nothing when the document is bound to no collection', async () => {
    const query = vi.fn<KnowledgeBaseClient['query']>(() => Promise.resolve([]));
    stubKb(query);
    const chunks = await retrieveKnowledgeBaseChunks({ ...baseRequest, collectionIds: [] });
    expect(chunks).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('contributes nothing when both prompt and document context are empty', async () => {
    stubKb(() => Promise.resolve([chunk()]));
    const chunks = await retrieveKnowledgeBaseChunks({ ...baseRequest, query: '   ' });
    expect(chunks).toEqual([]);
  });

  it('swallows a companion failure rather than breaking generation', async () => {
    stubKb(() => Promise.reject(new Error('companion offline')));
    await expect(retrieveKnowledgeBaseChunks(baseRequest)).resolves.toEqual([]);
  });

  it('drops slow retrieval that exceeds timeoutMs and aborts the companion signal', async () => {
    let seenSignal: AbortSignal | undefined;
    stubKb(
      (_q, _ids, _topK, reqSignal) =>
        new Promise((resolve) => {
          seenSignal = reqSignal;
          setTimeout(() => {
            resolve([chunk()]);
          }, 60);
        }),
    );
    const chunks = await retrieveKnowledgeBaseChunks({ ...baseRequest, timeoutMs: 10 });
    expect(chunks).toEqual([]);
    expect(seenSignal?.aborted).toBe(true);
  });

  it('contributes nothing when the index returns no matches', async () => {
    stubKb(() => Promise.resolve([]));
    await expect(retrieveKnowledgeBaseChunks(baseRequest)).resolves.toEqual([]);
  });

  it('scopes the query to exactly the bound collections', async () => {
    const query = vi.fn<KnowledgeBaseClient['query']>(() => Promise.resolve([chunk()]));
    stubKb(query);
    await retrieveKnowledgeBaseChunks({
      ...baseRequest,
      collectionIds: ['protocols', 'refs'],
    });
    expect(query.mock.calls[0]?.[1]).toEqual(['protocols', 'refs']);
  });
});
