/**
 * Literature cache tests (DECISIONS.md ADR-028). Tests use jsdom's real
 * `localStorage`, same as the rest of `services/storage`'s test suite.
 */
import { STORAGE_KEYS } from '../../services/storage';
import type { AssessedRecord } from '../../types/literature';
import {
  cacheKey,
  clearCache,
  enabledSourceKeys,
  hashPassage,
  listEntries,
  writeCache,
} from './cache';
import type { CacheEntry } from './cache';

beforeEach(() => {
  window.localStorage.clear();
});

function record(id: string): AssessedRecord {
  return {
    record: {
      id,
      doi: `10.1/${id}`,
      pmid: null,
      arxivId: null,
      openAlexId: null,
      title: `Paper ${id}`,
      authors: [],
      containerTitle: null,
      issued: null,
      abstract: 'an abstract',
      type: 'article',
      url: null,
      discoveredVia: 'pubmed',
    },
    signals: { openAlex: null, pubmed: null, crossref: null },
    updates: { checked: false, updates: [] },
    relevance: 0.5,
  };
}

function entryPayload(
  id: string,
  overrides: Partial<Omit<CacheEntry, 'key' | 'storedAt'>> = {},
): Omit<CacheEntry, 'key' | 'storedAt'> {
  return {
    results: [record(id)],
    ranking: 'semantic',
    rankingNote: null,
    sentQueries: [{ source: 'PubMed', query: 'q' }],
    failedSources: [],
    query: 'cats',
    sources: ['pubmed'],
    fromYear: null,
    resultsPerSource: 50,
    passageHash: hashPassage('a passage'),
    ...overrides,
  };
}

describe('hashPassage', () => {
  it('is stable for the same text', () => {
    expect(hashPassage('the selected passage')).toBe(hashPassage('the selected passage'));
  });

  it('differs for different text', () => {
    expect(hashPassage('the selected passage')).not.toBe(hashPassage('a different passage'));
  });
});

describe('cacheKey', () => {
  it('is stable for the same inputs', () => {
    expect(cacheKey('cats', ['pubmed', 'openalex'], 2020, 50)).toBe(
      cacheKey('cats', ['pubmed', 'openalex'], 2020, 50),
    );
  });

  it('is order-independent over the source set', () => {
    expect(cacheKey('cats', ['openalex', 'pubmed'], 2020, 50)).toBe(
      cacheKey('cats', ['pubmed', 'openalex'], 2020, 50),
    );
  });

  it.each([
    ['a different query', ['dogs', ['pubmed'], 2020, 50]],
    ['a different source set', ['cats', ['pubmed', 'openalex'], 2020, 50]],
    ['a different fromYear', ['cats', ['pubmed'], 2021, 50]],
    ['a different resultsPerSource', ['cats', ['pubmed'], 2020, 20]],
  ] as const)(
    'differs on %s',
    (_label, args: readonly [string, readonly string[], number, number]) => {
      const base = cacheKey('cats', ['pubmed'], 2020, 50);
      expect(cacheKey(...args)).not.toBe(base);
    },
  );
});

describe('enabledSourceKeys', () => {
  it('returns only the keys that are true', () => {
    expect(enabledSourceKeys({ pubmed: true, biorxiv: false, openalex: true })).toEqual([
      'pubmed',
      'openalex',
    ]);
  });
});

describe('writeCache / listEntries', () => {
  it('is empty when nothing is cached', async () => {
    await expect(listEntries()).resolves.toEqual([]);
  });

  it('round-trips a written entry, including biorxiv and medrxiv discoveredVia values', async () => {
    const key = cacheKey('preprints', ['biorxiv', 'medrxiv'], null, 20);
    const bio = record('bio-1');
    const med = record('med-1');
    bio.record.discoveredVia = 'biorxiv';
    med.record.discoveredVia = 'medrxiv';

    await writeCache(key, entryPayload('bio-1', { results: [bio, med] }));
    const [entry] = await listEntries();

    expect(entry?.ranking).toBe('semantic');
    expect(entry?.sentQueries).toEqual([{ source: 'PubMed', query: 'q' }]);
    expect(entry?.results.map((item) => item.record.discoveredVia)).toEqual(['biorxiv', 'medrxiv']);
  });

  it('replaces an existing entry for the same key rather than duplicating it', async () => {
    const key = cacheKey('cats', ['pubmed'], null, 50);
    await writeCache(key, entryPayload('a'));
    await writeCache(key, entryPayload('b'));
    const entries = await listEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.results[0]?.record.id).toBe('b');
  });

  it('lists cached searches newest-first and evicts the oldest entry past 20 entries', async () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 21; i += 1) {
        await writeCache(
          cacheKey(`q${String(i)}`, ['pubmed'], i === 20 ? 2020 : null, 50),
          entryPayload(`e${String(i)}`, {
            query: `q${String(i)}`,
            fromYear: i === 20 ? 2020 : null,
          }),
        );
        vi.advanceTimersByTime(1000);
      }

      const entries = await listEntries();
      expect(entries).toHaveLength(20);
      expect(entries[0]?.query).toBe('q20');
      expect(entries[0]?.fromYear).toBe(2020);
      expect(entries.some((entry) => entry.query === 'q0')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prunes expired entries from storage rather than listing them', async () => {
    vi.useFakeTimers();
    try {
      await writeCache(cacheKey('cats', ['pubmed'], null, 50), entryPayload('a'));
      vi.advanceTimersByTime(25 * 60 * 60 * 1000);
      await writeCache(
        cacheKey('dogs', ['pubmed'], null, 50),
        entryPayload('b', { query: 'dogs' }),
      );

      const entries = await listEntries();
      expect(entries.map((entry) => entry.query)).toEqual(['dogs']);

      const raw = window.localStorage.getItem(STORAGE_KEYS.literatureCache) ?? '';
      const stored = JSON.parse(raw) as { data: { entries: { query: string }[] } };
      expect(stored.data.entries.map((entry) => entry.query)).toEqual(['dogs']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('strips retired fields (hiddenCount, stance, tier) cleanly and degrades corrupt JSON to empty', async () => {
    const key = cacheKey('cats', ['pubmed'], null, 50);
    await writeCache(key, entryPayload('a'));
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEYS.literatureCache) ?? '') as {
      version: number;
      data: { entries: Record<string, unknown>[] };
    };
    const first = raw.data.entries[0] ?? {};
    first.hiddenCount = 2;
    const firstResults = first.results as Record<string, unknown>[];
    if (firstResults[0] !== undefined) {
      firstResults[0].stance = null;
      firstResults[0].tier = 'queued';
    }
    window.localStorage.setItem(STORAGE_KEYS.literatureCache, JSON.stringify(raw));

    const loaded = await listEntries();
    expect(loaded).toHaveLength(1);
    expect('hiddenCount' in (loaded[0] ?? {})).toBe(false);

    window.localStorage.setItem(STORAGE_KEYS.literatureCache, 'not json{');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(listEntries()).resolves.toEqual([]);
    warnSpy.mockRestore();
  });
});

describe('clearCache', () => {
  it('removes the storage key outright, not a tombstone', async () => {
    const key = cacheKey('cats', ['pubmed'], null, 50);
    await writeCache(key, entryPayload('a'));
    expect(window.localStorage.getItem(STORAGE_KEYS.literatureCache)).not.toBeNull();

    await clearCache();

    expect(window.localStorage.getItem(STORAGE_KEYS.literatureCache)).toBeNull();
    await expect(listEntries()).resolves.toEqual([]);
  });
});
