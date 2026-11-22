/**
 * HTTP route dispatcher for the local knowledge-base companion (ADR-020).
 *
 * Extracted from `server.mts` so the full 9-route HTTP surface can be mounted
 * on an ephemeral `http.createServer` (`port: 0`) and verified end-to-end
 * against the pane's Zod-validated `KnowledgeBaseClient` without touching
 * `~/.gretta/knowledge-base.sqlite3`, TLS certificates, or fixed ports.
 */
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import type {
  CollectionConfig,
  CollectionStatus,
  FigureImage,
  IndexProgressEvent,
  KnowledgeBaseHealth,
  PickFolderResult,
  RetrievedChunk,
} from '../../src/types/knowledgebase';
import { HttpError, applyCors, readJsonBody, safeDecodeParam, sendJson } from './http.mts';
import { KB_MAX_CHUNKS } from './index-store.mts';
import {
  isPickFolderSupported as defaultIsPickFolderSupported,
  pickFolder as defaultPickFolder,
} from './pick-folder.mts';
import { encodeProgress } from './progress.mts';

const DEFAULT_VERSION = '1.0.0';
const DEFAULT_EMBED_MODEL = 'nomic-embed-text:latest';
const DEFAULT_MAX_BODY_BYTES = 1_000_000;

const COLLECTION_RE = /^\/collections\/([^/]+)$/u;
const STREAM_RE = /^\/collections\/([^/]+)\/status\/stream$/u;
const REINDEX_RE = /^\/collections\/([^/]+)\/reindex$/u;
const FIGURE_RE = /^\/figures\/([^/]+)\/([^/]+)$/u;

/** Structural slice of `CollectionIndexer` consumed by HTTP routes. */
export interface KbIndexerLike {
  status(): CollectionStatus;
  reindex(full?: boolean): Promise<void>;
}

/** Structural slice of `CollectionRegistry` consumed by HTTP routes. */
export interface KbRegistryLike {
  list(): CollectionStatus[];
  get(id: string): KbIndexerLike | null;
  upsert(config: CollectionConfig): Promise<CollectionStatus>;
  delete(id: string): boolean;
  onProgress(id: string, listener: (event: IndexProgressEvent) => void): (() => void) | null;
  figureImage(
    collectionId: string,
    figureId: string,
    visionModel: string,
  ): Promise<FigureImage | null>;
  query(collectionIds: string[], text: string, k?: number): Promise<RetrievedChunk[]>;
}

export interface KbHandlerOptions {
  registry: KbRegistryLike;
  dataDir: string;
  version?: string | undefined;
  allowedOrigins?: ReadonlySet<string> | undefined;
  defaultEmbeddingModel?: string | undefined;
  maxBodyBytes?: number | undefined;
  verbose?: boolean | undefined;
  pickFolder?: (() => Promise<PickFolderResult>) | undefined;
  isPickFolderSupported?: (() => boolean) | undefined;
}

function parseConfig(
  body: Record<string, unknown>,
  defaultEmbeddingModel: string,
): CollectionConfig | string {
  const raw = body as Partial<CollectionConfig> & { folder?: string };
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : null;
  if (id === null) return '"id" (string) is required';
  const folders = Array.isArray(raw.folders)
    ? raw.folders.filter((folder): folder is string => typeof folder === 'string')
    : typeof raw.folder === 'string'
      ? [raw.folder]
      : [];
  return {
    id,
    name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : id,
    folders,
    embeddingModel:
      typeof raw.embeddingModel === 'string' && raw.embeddingModel !== ''
        ? raw.embeddingModel
        : defaultEmbeddingModel,
    // Absent reads as off: an older pane never sends it, and figures must
    // never switch themselves on (ADR-036).
    indexFigures: raw.indexFigures === true,
  };
}

/**
 * Complete fallback `CollectionStatus` when `registry.get(config.id)` is not
 * yet populated, guaranteeing `POST /collections` always satisfies the pane's
 * `CollectionSchema`.
 */
function initialCollectionStatus(config: CollectionConfig): CollectionStatus {
  return {
    id: config.id,
    name: config.name,
    folders: [...config.folders],
    embeddingModel: config.embeddingModel,
    phase: config.folders.length === 0 ? 'disabled' : 'scanning',
    fileCount: 0,
    chunkCount: 0,
    maxChunks: KB_MAX_CHUNKS,
    capacityPct: 0,
    overCapacity: false,
    indexFigures: config.indexFigures,
    figureCount: 0,
    describedFigureCount: 0,
    skipped: [],
    lastIndexedAt: null,
    message: null,
  };
}

export function createKbHandler(options: KbHandlerOptions): RequestListener {
  const {
    registry,
    dataDir,
    version = DEFAULT_VERSION,
    allowedOrigins,
    defaultEmbeddingModel = DEFAULT_EMBED_MODEL,
    maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
    verbose = false,
    pickFolder = defaultPickFolder,
    isPickFolderSupported = defaultIsPickFolderSupported,
  } = options;

  /** Streams a collection's NDJSON progress until the client disconnects. */
  function streamStatus(id: string, req: IncomingMessage, res: ServerResponse): void {
    const indexer = registry.get(id);
    if (indexer === null) {
      sendJson(res, 404, { error: `no collection "${id}"` });
      return;
    }
    req.setTimeout(0);
    res.setTimeout(0);
    res.socket?.setTimeout(0);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
    res.write(encodeProgress({ type: 'phase', phase: indexer.status().phase }));
    const unsubscribe = registry.onProgress(id, (event) => {
      res.write(encodeProgress(event));
    });
    res.on('close', () => unsubscribe?.());
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!applyCors(req, res, allowedOrigins)) {
      sendJson(res, 403, { error: 'origin not allowed' });
      return;
    }
    const method = req.method ?? 'GET';
    const path = (req.url ?? '/').split('?')[0] ?? '/';

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (method === 'GET' && path === '/health') {
      const health = {
        name: 'gretta-kb',
        version,
        ok: true,
        dataDir,
        pickFolder: isPickFolderSupported(),
        describeFigures: true,
      } satisfies KnowledgeBaseHealth;
      sendJson(res, 200, health);
      return;
    }
    if (method === 'GET' && path === '/collections') {
      const collections: CollectionStatus[] = registry.list();
      sendJson(res, 200, { collections });
      return;
    }
    if (method === 'POST' && path === '/collections') {
      const config = parseConfig(await readJsonBody(req, maxBodyBytes), defaultEmbeddingModel);
      if (typeof config === 'string') {
        sendJson(res, 400, { error: config });
        return;
      }
      // Respond as soon as the collection exists; indexing continues in the
      // background and is observable through the NDJSON status stream.
      const pending = registry.upsert(config);
      pending.catch((error: unknown) => {
        console.error(`[gretta-kb] Index failed: ${String(error)}`);
      });
      const status = (registry.get(config.id)?.status() ??
        initialCollectionStatus(config)) satisfies CollectionStatus;
      sendJson(res, 202, status);
      return;
    }
    const reindex = REINDEX_RE.exec(path);
    if (method === 'POST' && reindex !== null) {
      const indexer = registry.get(safeDecodeParam(reindex[1] ?? ''));
      if (indexer === null) {
        sendJson(res, 404, { error: 'no such collection' });
        return;
      }
      const body = await readJsonBody(req, maxBodyBytes);
      indexer.reindex(body.full === true).catch((error: unknown) => {
        console.error(`[gretta-kb] Reindex failed: ${String(error)}`);
      });
      const status = indexer.status() satisfies CollectionStatus;
      sendJson(res, 202, status);
      return;
    }
    const stream = STREAM_RE.exec(path);
    if (method === 'GET' && stream !== null) {
      streamStatus(safeDecodeParam(stream[1] ?? ''), req, res);
      return;
    }
    const collection = COLLECTION_RE.exec(path);
    if (method === 'DELETE' && collection !== null) {
      const ok = registry.delete(safeDecodeParam(collection[1] ?? ''));
      sendJson(res, ok ? 200 : 404, ok ? { deleted: true } : { error: 'no such collection' });
      return;
    }
    if (method === 'POST' && path === '/pick-folder') {
      /*
       * No body is read, deliberately (ADR-033). Always 200: a cancelled dialog
       * and an unsupported platform are outcomes, not failures.
       */
      const picked = (await pickFolder()) satisfies PickFolderResult;
      sendJson(res, 200, picked);
      return;
    }
    const figureMatch = FIGURE_RE.exec(path);
    if (method === 'GET' && figureMatch !== null) {
      const collectionId = safeDecodeParam(figureMatch[1] ?? '');
      const figureId = safeDecodeParam(figureMatch[2] ?? '');
      const query = (req.url ?? '').split('?')[1] ?? '';
      const visionModel = new URLSearchParams(query).get('visionModel') ?? '';
      const image = await registry.figureImage(collectionId, figureId, visionModel);
      if (image === null) {
        sendJson(res, 404, { error: 'no such figure, or it could not be rendered' });
        return;
      }
      sendJson(res, 200, image satisfies FigureImage);
      return;
    }
    if (method === 'POST' && path === '/query') {
      const body = await readJsonBody(req, maxBodyBytes);
      if (typeof body.query !== 'string') {
        sendJson(res, 400, { error: '"query" (string) is required' });
        return;
      }
      const ids = Array.isArray(body.collectionIds)
        ? body.collectionIds.filter((id): id is string => typeof id === 'string')
        : [];
      const k = typeof body.k === 'number' && Number.isFinite(body.k) ? body.k : undefined;
      const chunks = (await registry.query(ids, body.query, k)) satisfies RetrievedChunk[];
      if (verbose) {
        const preview = body.query.replace(/\s+/gu, ' ').slice(0, 60);
        const from = ids.length === 0 ? 'no collections' : ids.join(', ');
        console.log(
          `[gretta-kb] query "${preview}" → ${String(chunks.length)} chunk(s) from ${from}` +
            (chunks[0] === undefined
              ? ''
              : ` · best ${chunks[0].source} ${chunks[0].score.toFixed(3)}`),
        );
      }
      sendJson(res, 200, { chunks });
      return;
    }
    sendJson(res, 404, { error: `no route for ${method} ${path}` });
  }

  return (req: IncomingMessage, res: ServerResponse): void => {
    route(req, res).catch((error: unknown) => {
      if (!res.headersSent) {
        if (error instanceof HttpError) {
          sendJson(res, error.status, { error: error.message });
          return;
        }
        const message = error instanceof Error ? error.message : 'internal error';
        sendJson(res, 500, { error: `gretta-kb: ${message}` });
      } else {
        res.end();
      }
    });
  };
}
