#!/usr/bin/env node
/**
 * GRETTA — local knowledge-base companion (DECISIONS.md ADR-020).
 *
 * The Word task pane runs in a sandboxed webview with no filesystem access, so
 * indexing folders of documents for RAG happens here, in a small local process
 * the pane talks to over HTTP — a sibling to the Ollama HTTPS proxy (ADR-008).
 * This process owns folder scanning, parsing, chunking, embedding via Ollama,
 * durable vector storage, and a top-k query API scoped by collection.
 *
 * Startup sequencing (learning from the proxy's cert-ordering bug): TLS
 * self-provisions through office-addin-dev-certs — the same mechanism the dev
 * server and proxy use — so companion/dev start order is irrelevant; then a
 * cert-file fallback, then a friendly exit. `GRETTA_KB_INSECURE=1` serves
 * plain HTTP on loopback for Chromium hosts (Windows/web) and CI. The data
 * directory is created on boot, and Ollama is OPTIONAL at boot: every route
 * answers immediately, and if embeddings are unreachable the affected
 * collection reports `ollama-unreachable` and retries — the companion never
 * crashes because a daemon is missing.
 *
 * API
 *   GET    /health
 *   GET    /collections
 *   POST   /collections                    upsert (id, name, folders[], model)
 *   DELETE /collections/:id
 *   POST   /collections/:id/reindex        { full?: boolean }
 *   GET    /collections/:id/status/stream  NDJSON progress
 *   GET    /figures/:collectionId/:figureId?visionModel=...
 *   POST   /query                          { query, collectionIds[], k? }
 *   POST   /pick-folder                    native folder dialog (ADR-033)
 *
 * Usage: `pnpm kb` (https://localhost:11436) — see docs/KNOWLEDGE-BASE.md.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import type { QueryDefaults } from '../../src/types/knowledgebase';
import { parseAllowedOrigins } from './http.mts';
import { isPickFolderSupported, pickFolder } from './pick-folder.mts';
import { CollectionRegistry } from './registry.mts';
import { createKbHandler } from './routes.mts';
import { SqliteStore } from './store.sqlite.mts';

/** Reads an env var, treating an empty value as unset (an empty path is not a path). */
function env(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? fallback : value;
}

const VERSION = '1.0.0';
const CERT_VALIDITY_DAYS = 365;
const HOST = env('GRETTA_KB_HOST', '127.0.0.1');
const PORT = Number(env('GRETTA_KB_PORT', '11436'));
const DATA_DIR = env('GRETTA_KB_DIR', join(homedir(), '.gretta'));
const OLLAMA_URL = env('GRETTA_OLLAMA_URL', 'http://127.0.0.1:11434');
const CERT_DIR = env('GRETTA_KB_CERT_DIR', join(homedir(), '.office-addin-dev-certs'));
const ALLOWED_ORIGINS = parseAllowedOrigins(process.env.GRETTA_KB_ORIGINS);
const INSECURE = process.env.GRETTA_KB_INSECURE === '1';
/** Logs each retrieval so "did the pane actually ask for chunks?" is answerable. */
const VERBOSE = process.env.GRETTA_KB_VERBOSE === '1';
const MAX_BODY_BYTES = 1_000_000;

const defaults: QueryDefaults = {
  topK: Number(env('GRETTA_KB_TOP_K', '5')),
  minScore: Number(env('GRETTA_KB_MIN_SCORE', '0.2')),
};

process.on('uncaughtException', (error) => {
  console.error(`[gretta-kb] Fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

/** Creates the data directory — depends on no other service having run. */
function provisionDataDir(): string {
  mkdirSync(DATA_DIR, { recursive: true });
  const file = join(DATA_DIR, 'knowledge-base.sqlite3');
  console.log(`[gretta-kb] Index: ${file}`);
  return file;
}

/** TLS options, self-provisioning like the proxy so start order is irrelevant. */
async function loadTlsOptions(): Promise<{ cert: Buffer | string; key: Buffer | string }> {
  try {
    // The package is CJS: depending on interop it may arrive bare or under
    // `.default`, so narrow from unknown rather than asserting either shape.
    const imported: unknown = await import('office-addin-dev-certs');
    const wrapper = imported as { default?: unknown };
    const devCerts = (wrapper.default ?? imported) as {
      getHttpsServerOptions: (
        daysUntilCertificateExpires?: number,
      ) => Promise<{ cert: Buffer | string; key: Buffer | string }>;
    };
    const { cert, key } = await devCerts.getHttpsServerOptions(CERT_VALIDITY_DAYS);
    return { cert, key };
  } catch (error) {
    const certPath = join(CERT_DIR, 'localhost.crt');
    const keyPath = join(CERT_DIR, 'localhost.key');
    if (existsSync(certPath) && existsSync(keyPath)) {
      console.warn('[gretta-kb] office-addin-dev-certs unavailable; using cert files on disk.');
      return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
    }
    console.error('[gretta-kb] Could not obtain the localhost dev certificate.');
    console.error(`[gretta-kb] ${error instanceof Error ? error.message : String(error)}`);
    console.error('[gretta-kb] Fix: run "pnpm certs:install", or set GRETTA_KB_INSECURE=1.');
    process.exit(1);
  }
}

const store = new SqliteStore(provisionDataDir());
const registry = new CollectionRegistry(store, defaults, OLLAMA_URL);

const handler = createKbHandler({
  registry,
  dataDir: DATA_DIR,
  version: VERSION,
  allowedOrigins: ALLOWED_ORIGINS,
  defaultEmbeddingModel: env('GRETTA_KB_EMBED_MODEL', 'nomic-embed-text:latest'),
  maxBodyBytes: MAX_BODY_BYTES,
  verbose: VERBOSE,
  pickFolder,
  isPickFolderSupported,
});

const server = INSECURE
  ? createHttpServer(handler)
  : createHttpsServer(await loadTlsOptions(), handler);

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[gretta-kb] Port ${String(PORT)} is already in use.`);
    console.error('[gretta-kb] Stop the other process or set GRETTA_KB_PORT.');
  } else {
    console.error(`[gretta-kb] Failed to start: ${error.code ?? error.message}`);
  }
  process.exit(1);
});

function shutdown(): void {
  console.log('\n[gretta-kb] Shutting down…');
  registry.closeAll();
  store.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 400);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
  const scheme = INSECURE ? 'http' : 'https';
  const displayHost = HOST === '127.0.0.1' ? 'localhost' : HOST;
  console.log(`[gretta-kb] ${scheme}://${displayHost}:${String(PORT)}  (Ollama: ${OLLAMA_URL})`);
  const collections = registry.list();
  if (collections.length === 0) {
    console.log('[gretta-kb] No collections yet — add one in the pane’s Knowledge base panel.');
  } else {
    for (const c of collections) {
      console.log(`[gretta-kb] "${c.name}" · ${String(c.chunkCount)} chunks · ${c.embeddingModel}`);
    }
    registry.resumeAll();
  }
  if (VERBOSE) console.log('[gretta-kb] Verbose: retrieval queries will be logged.');
  console.log('[gretta-kb] Press Ctrl+C to stop.');
});
