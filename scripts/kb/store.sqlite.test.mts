import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { SqliteStore, contentHash, type StoredChunk } from './store.sqlite.mts';

const chunk = (source: string, text: string, embedding: number[]): StoredChunk => ({
  source,
  page: null,
  paragraph: 1,
  text,
  embedding,
});

void describe('SqliteStore', () => {
  let dir: string;
  let store: SqliteStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kb-store-'));
    store = new SqliteStore(join(dir, 'kb.sqlite3'));
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  void it('round-trips a collection definition', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: ['/tmp/x'],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    assert.deepEqual(store.getCollection('a'), {
      id: 'a',
      name: 'A',
      folders: ['/tmp/x'],
      embeddingModel: 'm1',
      indexFigures: false,
      lastIndexedAt: null,
    });
  });

  void it('stores chunks and recovers embeddings through the float32 blob', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    store.replaceFile('a', 'doc.md', 'h1', [chunk('doc.md', 'hello', [0.6, -0.8, 0])]);
    const { matrix, rowIds, dims } = store.chunkVectors(['a']);
    assert.equal(dims, 3);
    assert.equal(rowIds.length, 1);
    const [x = NaN, y = NaN, z = NaN] = Array.from(matrix);
    assert.ok(Math.abs(x - 0.6) < 1e-5);
    assert.ok(Math.abs(y - -0.8) < 1e-5);
    assert.equal(z, 0);
    const rows = store.chunksByRowIds(rowIds);
    assert.equal(rows.length, 1);
    const first = rows[0];
    assert.ok(first !== undefined);
    assert.equal(first.text, 'hello');
    assert.equal(first.collectionId, 'a');
  });

  void it('is the incremental key: hash comparison detects unchanged files', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    const hash = contentHash('same bytes');
    store.replaceFile('a', 'doc.md', hash, [chunk('doc.md', 'v1', [1, 0])]);
    assert.equal(store.fileHash('a', 'doc.md'), hash);
    assert.equal(store.fileHash('a', 'missing.md'), null);
    assert.equal(contentHash('same bytes'), hash);
    assert.notEqual(contentHash('other bytes'), hash);
  });

  void it('replaces a changed file without duplicating its chunks', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    store.replaceFile('a', 'doc.md', 'h1', [chunk('doc.md', 'v1', [1, 0])]);
    store.replaceFile('a', 'doc.md', 'h2', [
      chunk('doc.md', 'v2a', [1, 0]),
      chunk('doc.md', 'v2b', [0, 1]),
    ]);
    assert.deepEqual(store.counts('a'), { fileCount: 1, chunkCount: 2 });
    assert.deepEqual(
      store.chunksByRowIds(store.chunkVectors(['a']).rowIds).map((row) => row.text),
      ['v2a', 'v2b'],
    );
    assert.equal(store.fileHash('a', 'doc.md'), 'h2');
  });

  void it('drops a removed file and reports remaining sources', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    store.replaceFile('a', 'one.md', 'h1', [chunk('one.md', 'x', [1, 0])]);
    store.replaceFile('a', 'two.md', 'h2', [chunk('two.md', 'y', [0, 1])]);
    store.removeFile('a', 'one.md');
    assert.deepEqual(store.indexedSources('a'), ['two.md']);
    assert.deepEqual(store.counts('a'), { fileCount: 1, chunkCount: 1 });
  });

  void it('invalidates stored vectors and resets lastIndexedAt when changing embedding model', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    store.replaceFile('a', 'doc.md', 'h1', [chunk('doc.md', 'v1', [1, 0])]);
    store.markIndexed('a', '2026-08-01T00:00:00.000Z');
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm2',
      indexFigures: false,
    });
    assert.deepEqual(store.counts('a'), { fileCount: 0, chunkCount: 0 });
    assert.equal(store.getCollection('a')?.embeddingModel, 'm2');
    assert.equal(store.getCollection('a')?.lastIndexedAt, null);
  });

  void it('clears cached .tex macro state when clearing a collection', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    store.setTexMacroHash('a', 'macro-fingerprint');
    assert.equal(store.getTexMacroHash('a'), 'macro-fingerprint');
    store.clearCollection('a');
    assert.equal(store.getTexMacroHash('a'), null);
  });

  void it('keeps vectors when a rename leaves the model untouched', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    store.replaceFile('a', 'doc.md', 'h1', [chunk('doc.md', 'v1', [1, 0])]);
    store.upsertCollection({
      id: 'a',
      name: 'Renamed',
      folders: ['/new'],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    assert.deepEqual(store.counts('a'), { fileCount: 1, chunkCount: 1 });
  });

  void it('scopes chunks per collection and deletes one without touching the other', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    store.upsertCollection({
      id: 'b',
      name: 'B',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    store.replaceFile('a', 'a.md', 'h', [chunk('a.md', 'in a', [1, 0])]);
    store.replaceFile('b', 'b.md', 'h', [chunk('b.md', 'in b', [0, 1])]);
    assert.deepEqual(
      store.chunksByRowIds(store.chunkVectors(['a']).rowIds).map((r) => r.text),
      ['in a'],
    );
    assert.equal(store.chunkVectors(['a', 'b']).rowIds.length, 2);
    assert.deepEqual(store.chunkVectors([]).rowIds, []);
    store.deleteCollection('a');
    assert.equal(store.getCollection('a'), null);
    assert.deepEqual(store.counts('b'), { fileCount: 1, chunkCount: 1 });
  });

  void it('persists across reopen (survives a companion restart)', () => {
    const file = join(dir, 'persist.sqlite3');
    const first = new SqliteStore(file);
    first.upsertCollection({
      id: 'a',
      name: 'A',
      folders: ['/f'],
      embeddingModel: 'm1',
      indexFigures: false,
    });
    first.replaceFile('a', 'doc.md', 'h1', [chunk('doc.md', 'kept', [1, 0])]);
    first.markIndexed('a', '2026-01-01T00:00:00.000Z');
    first.close();

    const second = new SqliteStore(file);
    assert.equal(second.getCollection('a')?.lastIndexedAt, '2026-01-01T00:00:00.000Z');
    assert.deepEqual(
      second.chunksByRowIds(second.chunkVectors(['a']).rowIds).map((row) => row.text),
      ['kept'],
    );
    second.close();
  });

  void describe('chunkVectors', () => {
    void it('L2-normalizes each row and packs them contiguously', () => {
      store.upsertCollection({
        id: 'a',
        name: 'A',
        folders: [],
        embeddingModel: 'm1',
        indexFigures: false,
      });
      store.replaceFile('a', 'doc.md', 'h1', [
        chunk('doc.md', 'one', [3, 4]), // norm 5
        chunk('doc.md', 'two', [0, 2]), // norm 2
      ]);
      const { matrix, rowIds, dims } = store.chunkVectors(['a']);
      assert.equal(dims, 2);
      assert.equal(rowIds.length, 2);
      const [a0 = NaN, a1 = NaN, b0 = NaN, b1 = NaN] = Array.from(matrix);
      assert.ok(Math.abs(a0 - 0.6) < 1e-5);
      assert.ok(Math.abs(a1 - 0.8) < 1e-5);
      assert.ok(Math.abs(b0 - 0) < 1e-5);
      assert.ok(Math.abs(b1 - 1) < 1e-5);
    });

    void it('leaves a zero vector as zeros instead of dividing by zero', () => {
      store.upsertCollection({
        id: 'a',
        name: 'A',
        folders: [],
        embeddingModel: 'm1',
        indexFigures: false,
      });
      store.replaceFile('a', 'doc.md', 'h1', [chunk('doc.md', 'zero', [0, 0])]);
      const { matrix } = store.chunkVectors(['a']);
      assert.deepEqual(Array.from(matrix), [0, 0]);
    });

    void it('returns an empty matrix for no collection ids or an empty collection', () => {
      store.upsertCollection({
        id: 'a',
        name: 'A',
        folders: [],
        embeddingModel: 'm1',
        indexFigures: false,
      });
      assert.deepEqual(store.chunkVectors([]), {
        matrix: new Float32Array(0),
        rowIds: [],
        dims: 0,
      });
      assert.deepEqual(store.chunkVectors(['a']), {
        matrix: new Float32Array(0),
        rowIds: [],
        dims: 0,
      });
    });

    void it('skips rows whose stored dimension disagrees with the first row', () => {
      store.upsertCollection({
        id: 'a',
        name: 'A',
        folders: [],
        embeddingModel: 'm1',
        indexFigures: false,
      });
      // Simulates leftover rows from before a model/dimension change — the store
      // itself doesn't validate embedding length against the declared model.
      store.replaceFile('a', 'one.md', 'h1', [chunk('one.md', 'a', [1, 0, 0])]);
      store.replaceFile('a', 'two.md', 'h2', [chunk('two.md', 'b', [1, 0])]);
      const { rowIds, dims } = store.chunkVectors(['a']);
      assert.equal(dims, 3);
      assert.equal(rowIds.length, 1);
    });

    void it('scopes to the requested collections only', () => {
      store.upsertCollection({
        id: 'a',
        name: 'A',
        folders: [],
        embeddingModel: 'm1',
        indexFigures: false,
      });
      store.upsertCollection({
        id: 'b',
        name: 'B',
        folders: [],
        embeddingModel: 'm1',
        indexFigures: false,
      });
      store.replaceFile('a', 'a.md', 'h', [chunk('a.md', 'in a', [1, 0])]);
      store.replaceFile('b', 'b.md', 'h', [chunk('b.md', 'in b', [0, 1])]);
      assert.equal(store.chunkVectors(['a']).rowIds.length, 1);
      assert.equal(store.chunkVectors(['a', 'b']).rowIds.length, 2);
    });
  });

  void describe('chunksByRowIds', () => {
    void it('round-trips rowids from chunkVectors back to full rows', () => {
      store.upsertCollection({
        id: 'a',
        name: 'A',
        folders: [],
        embeddingModel: 'm1',
        indexFigures: false,
      });
      store.replaceFile('a', 'doc.md', 'h1', [
        chunk('doc.md', 'first chunk', [1, 0]),
        chunk('doc.md', 'second chunk', [0, 1]),
      ]);
      const { rowIds } = store.chunkVectors(['a']);
      const rows = store.chunksByRowIds(rowIds);
      assert.equal(rows.length, 2);
      assert.deepEqual(rows.map((r) => r.text).sort(), ['first chunk', 'second chunk']);
      assert.equal(
        rows.every((r) => r.collectionId === 'a'),
        true,
      );
    });

    void it('returns [] for an empty rowid list and silently skips ids that no longer exist', () => {
      store.upsertCollection({
        id: 'a',
        name: 'A',
        folders: [],
        embeddingModel: 'm1',
        indexFigures: false,
      });
      store.replaceFile('a', 'doc.md', 'h1', [chunk('doc.md', 'x', [1, 0])]);
      assert.deepEqual(store.chunksByRowIds([]), []);
      const { rowIds } = store.chunkVectors(['a']);
      assert.equal(store.chunksByRowIds([...rowIds, 999_999]).length, 1);
    });
  });

  void it('updates a figure chunk in place via figureId without disturbing sibling chunks', () => {
    store.upsertCollection({
      id: 'a',
      name: 'A',
      folders: [],
      embeddingModel: 'm1',
      indexFigures: true,
    });
    store.replaceFile('a', 'paper.pdf', 'h1', [
      { source: 'paper.pdf', page: 1, paragraph: null, text: 'prose', embedding: [1, 0] },
      {
        source: 'paper.pdf',
        page: 2,
        paragraph: null,
        text: 'Figure 1.',
        embedding: [0, 1],
        figureId: 'fig-1',
      },
    ]);
    store.updateChunkForFigure('fig-1', 'Figure 1.\n\nDescribed plot.', [0.6, 0.8]);
    const { matrix, rowIds } = store.chunkVectors(['a']);
    const chunks = store.chunksByRowIds(rowIds);
    assert.deepEqual(
      chunks.map((c) => c.text),
      ['prose', 'Figure 1.\n\nDescribed plot.'],
    );
    assert.ok(Math.abs((matrix[2] ?? NaN) - 0.6) < 1e-5);
    assert.ok(Math.abs((matrix[3] ?? NaN) - 0.8) < 1e-5);
  });
});
