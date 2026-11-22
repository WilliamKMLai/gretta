/**
 * Schema migrations (ADR-036).
 *
 * The rule these protect: every existing user has a populated database on
 * disk, and this is the first schema change the project has ever made. An
 * upgrade that crashes, half-applies, or silently skips is the one failure
 * that costs somebody their whole index.
 *
 * Runs via single-process Node (`pnpm test:kb-sqlite`) to avoid Vitest 4
 * worker-teardown crashes with the `better-sqlite3` native addon on Linux CI.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import DatabaseConstructor from 'better-sqlite3';
import type { Database } from 'better-sqlite3';
import { TARGET_VERSION, isFromFuture, migrate, schemaVersion } from './migrate.mts';

/** The pre-migration schema, exactly as it shipped before ADR-036. */
const LEGACY_SCHEMA = `
CREATE TABLE IF NOT EXISTS collections (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, folders TEXT NOT NULL,
  embeddingModel TEXT NOT NULL, lastIndexedAt TEXT
);
CREATE TABLE IF NOT EXISTS files (
  collectionId TEXT NOT NULL, source TEXT NOT NULL, hash TEXT NOT NULL,
  PRIMARY KEY (collectionId, source)
);
CREATE TABLE IF NOT EXISTS chunks (
  collectionId TEXT NOT NULL, source TEXT NOT NULL, page INTEGER,
  paragraph INTEGER, text TEXT NOT NULL, embedding BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS tex_macro_state (
  collectionId TEXT PRIMARY KEY, macroTableHash TEXT NOT NULL
);
`;

const openDbs: Database[] = [];

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

function legacyDb(): Database {
  const db = new DatabaseConstructor(':memory:');
  openDbs.push(db);
  db.exec(LEGACY_SCHEMA);
  return db;
}

function columns(db: Database, table: string): string[] {
  return (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
}

void describe('migrate', () => {
  void it('treats a pre-migration database as version 0', () => {
    assert.equal(schemaVersion(legacyDb()), 0);
  });

  void it('brings a populated legacy database up to date without losing rows', () => {
    // The case that matters: somebody who has already indexed a folder.
    const db = legacyDb();
    db.prepare(
      `INSERT INTO chunks (collectionId, source, page, paragraph, text, embedding)
       VALUES ('refs', 'paper.pdf', 3, NULL, 'existing text', X'00000000')`,
    ).run();

    const applied = migrate(db);

    assert.deepEqual(applied, [1, 2]);
    assert.equal(schemaVersion(db), TARGET_VERSION);
    const rows = db.prepare('SELECT text, figureId FROM chunks').all() as {
      text: string;
      figureId: string | null;
    }[];
    assert.deepEqual(rows, [{ text: 'existing text', figureId: null }]);
  });

  void it('adds figureId, the figures table, and the partial chunks_by_figure index', () => {
    const db = legacyDb();
    migrate(db);
    assert.ok(columns(db, 'chunks').includes('figureId'));
    const figCols = columns(db, 'figures');
    for (const expected of ['id', 'collectionId', 'source', 'contentHash', 'page', 'caption']) {
      assert.ok(figCols.includes(expected), `missing column ${expected}`);
    }
    const indexes = (db.pragma('index_list(chunks)') as { name: string }[]).map((i) => i.name);
    assert.ok(indexes.includes('chunks_by_figure'));
  });

  void it('upgrades a v1 database incrementally with only step 2', () => {
    const db = legacyDb();
    db.exec('ALTER TABLE chunks ADD COLUMN figureId TEXT;');
    db.pragma('user_version = 1');

    assert.deepEqual(migrate(db), [2]);
    assert.equal(schemaVersion(db), TARGET_VERSION);
    const indexes = (db.pragma('index_list(chunks)') as { name: string }[]).map((i) => i.name);
    assert.ok(indexes.includes('chunks_by_figure'));
  });

  void it('is a no-op the second time', () => {
    // Every companion start runs this; the second run must do nothing rather
    // than fail on a duplicate column.
    const db = legacyDb();
    migrate(db);
    assert.deepEqual(migrate(db), []);
    assert.equal(schemaVersion(db), TARGET_VERSION);
  });

  void it('leaves a database from a newer build completely alone', () => {
    // Downgrading by guessing at what a future step did destroys data; a
    // reported mismatch is recoverable, a mangled index is not.
    const db = legacyDb();
    db.pragma(`user_version = ${String(TARGET_VERSION + 5)}`);
    assert.equal(isFromFuture(db), true);
    assert.deepEqual(migrate(db), []);
    assert.ok(!columns(db, 'chunks').includes('figureId'));
  });

  void it('does not report a current database as from the future', () => {
    const db = legacyDb();
    migrate(db);
    assert.equal(isFromFuture(db), false);
  });
});
