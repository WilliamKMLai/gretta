import { describe, expect, it } from 'vitest';
import { topKPacked } from './score.mts';

/**
 * Reference cosine similarity + boxed `topK` oracle kept here solely to verify
 * `topKPacked` against a straightforward sort-and-slice implementation.
 */
function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  const raw = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return raw > 1 ? 1 : raw < -1 ? -1 : raw;
}

interface Scorable<T> {
  payload: T;
  embedding: readonly number[];
}

interface Scored<T> {
  payload: T;
  score: number;
}

function topK<T>(
  query: readonly number[],
  items: readonly Scorable<T>[],
  k: number,
  minScore = 0,
): Scored<T>[] {
  if (k <= 0 || items.length === 0) return [];
  const scored = items.map((item, index) => ({
    payload: item.payload,
    score: Math.max(0, cosineSimilarity(query, item.embedding)),
    index,
  }));
  scored.sort((a, b) => (b.score === a.score ? a.index - b.index : b.score - a.score));
  return scored
    .filter((entry) => entry.score >= minScore)
    .slice(0, k)
    .map(({ payload, score }) => ({ payload, score }));
}

/** L2-normalizes rows into the contiguous layout `topKPacked` expects. */
function packMatrix(vectors: readonly (readonly number[])[]): {
  matrix: Float32Array;
  dims: number;
} {
  const dims = vectors[0]?.length ?? 0;
  const matrix = new Float32Array(vectors.length * dims);
  vectors.forEach((vector, i) => {
    let norm = 0;
    for (const v of vector) norm += v * v;
    norm = Math.sqrt(norm);
    if (norm === 0) return;
    const base = i * dims;
    for (let d = 0; d < dims; d += 1) matrix[base + d] = (vector[d] ?? 0) / norm;
  });
  return { matrix, dims };
}

/** Deterministic PRNG (mulberry32) so the equivalence test is reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('reference oracle (cosineSimilarity + topK)', () => {
  it('computes cosine similarity and handles zero/mismatched vectors', () => {
    expect(cosineSimilarity([1, 0], [2, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1, 1], [-1, -1])).toBeCloseTo(-1);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(cosineSimilarity([1, 2, 3], [1, 2])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
  });

  it('ranks, applies minScore, and preserves tie order', () => {
    const items: Scorable<string>[] = [
      { payload: 'east', embedding: [1, 0] },
      { payload: 'north', embedding: [0, 1] },
      { payload: 'northeast', embedding: [1, 1] },
    ];
    expect(topK([1, 0], items, 2).map((r) => r.payload)).toEqual(['east', 'northeast']);
    expect(
      topK(
        [1, 0],
        [
          { payload: 'match', embedding: [1, 0] },
          { payload: 'opposite', embedding: [-1, 0] },
        ],
        5,
        0.1,
      ).map((r) => r.payload),
    ).toEqual(['match']);
    expect(
      topK(
        [1, 0],
        [
          { payload: 'first', embedding: [1, 0] },
          { payload: 'second', embedding: [1, 0] },
        ],
        2,
      ).map((r) => r.payload),
    ).toEqual(['first', 'second']);
  });
});

describe('topKPacked', () => {
  // east/north/northeast at row 0/1/2.
  const vectors = [
    [1, 0],
    [0, 1],
    [1, 1],
  ];
  const { matrix, dims } = packMatrix(vectors);

  it('ranks by similarity and respects k', () => {
    const results = topKPacked(Float32Array.from([1, 0]), matrix, dims, vectors.length, 2);
    expect(results.map((r) => r.index)).toEqual([0, 2]); // east, northeast
    expect(results[0]?.score).toBeGreaterThan(results[1]?.score ?? 1);
  });

  it('floors negative similarities to 0 and applies minScore', () => {
    const { matrix: opposite, dims: oppositeDims } = packMatrix([
      [1, 0],
      [-1, 0],
    ]);
    const results = topKPacked(Float32Array.from([1, 0]), opposite, oppositeDims, 2, 5, 0.1);
    expect(results.map((r) => r.index)).toEqual([0]);
  });

  it('returns [] for k<=0, count<=0, or dims<=0, and never mutates the matrix', () => {
    const snapshot = Float32Array.from(matrix);
    expect(topKPacked(Float32Array.from([1, 0]), matrix, dims, vectors.length, 0)).toEqual([]);
    expect(topKPacked(Float32Array.from([1, 0]), matrix, dims, 0, 3)).toEqual([]);
    expect(topKPacked(Float32Array.from([1, 0]), matrix, 0, vectors.length, 3)).toEqual([]);
    expect(matrix).toEqual(snapshot);
  });

  it('is stable for equal scores (original row order preserved)', () => {
    const { matrix: tied, dims: tiedDims } = packMatrix([
      [1, 0],
      [1, 0],
    ]);
    const results = topKPacked(Float32Array.from([1, 0]), tied, tiedDims, 2, 2);
    expect(results.map((r) => r.index)).toEqual([0, 1]);
  });

  it('caps output at min(k, count) even when every row qualifies', () => {
    const { matrix: many, dims: manyDims } = packMatrix([
      [1, 0],
      [1, 0],
      [1, 0],
    ]);
    const results = topKPacked(Float32Array.from([1, 0]), many, manyDims, 3, 10);
    expect(results).toHaveLength(3);
  });
});

describe('topK vs topKPacked equivalence', () => {
  it('agree on ranking and scores for random inputs', () => {
    const rng = mulberry32(0x5eed);
    const dims = 12;
    const count = 40;
    const vectors = Array.from({ length: count }, () =>
      Array.from({ length: dims }, () => rng() * 2 - 1),
    );
    const query = Array.from({ length: dims }, () => rng() * 2 - 1);
    const k = 8;
    const minScore = 0.05;

    const items: Scorable<number>[] = vectors.map((embedding, index) => ({
      payload: index,
      embedding,
    }));
    const expected = topK(query, items, k, minScore);

    const { matrix, dims: packedDims } = packMatrix(vectors);
    const actual = topKPacked(Float32Array.from(query), matrix, packedDims, count, k, minScore);

    expect(actual.map((match) => match.index)).toEqual(expected.map((entry) => entry.payload));
    actual.forEach((match, i) => {
      expect(match.score).toBeCloseTo(expected[i]?.score ?? -1, 4);
    });
  });
});
