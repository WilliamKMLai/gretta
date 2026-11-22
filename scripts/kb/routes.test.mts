/**
 * End-to-end wire-contract suite between `createKnowledgeBaseClient` (pane Zod
 * schemas) and `createKbHandler` (`scripts/kb/routes.mts`) over Node's real
 * `http.createServer` (`port: 0`).
 */
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { Duplex, PassThrough, Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createKnowledgeBaseClient,
  type HttpTransport,
} from '../../src/services/knowledgebase/index.ts';
import { KbError } from '../../src/types/errors.ts';
import type {
  CollectionConfig,
  CollectionStatus,
  FigureImage,
  IndexProgressEvent,
  PickFolderResult,
  RetrievedChunk,
} from '../../src/types/knowledgebase.ts';
import { KB_MAX_CHUNKS } from './index-store.mts';
import { createKbHandler, type KbHandlerOptions, type KbRegistryLike } from './routes.mts';

function makeStatus(
  config: CollectionConfig,
  overrides: Partial<CollectionStatus> = {},
): CollectionStatus {
  return {
    id: config.id,
    name: config.name,
    folders: [...config.folders],
    embeddingModel: config.embeddingModel,
    phase: config.folders.length === 0 ? 'disabled' : 'ready',
    fileCount: 2,
    chunkCount: 12,
    maxChunks: KB_MAX_CHUNKS,
    capacityPct: 0,
    overCapacity: false,
    indexFigures: config.indexFigures,
    figureCount: config.indexFigures ? 1 : 0,
    describedFigureCount: 0,
    skipped: [],
    lastIndexedAt: '2026-11-22T00:00:00.000Z',
    message: null,
    ...overrides,
  };
}

function createInMemoryRegistry(options: { hideGetAfterUpsert?: boolean } = {}): {
  registry: KbRegistryLike;
  emitProgress: (id: string, event: IndexProgressEvent) => void;
  setFigure: (key: string, image: FigureImage) => void;
  setChunks: (chunks: RetrievedChunk[]) => void;
  lastVisionModel: () => string | null;
} {
  const items = new Map<string, CollectionStatus>();
  const listeners = new Map<string, Set<(event: IndexProgressEvent) => void>>();
  const figures = new Map<string, FigureImage>();
  let storedChunks: RetrievedChunk[] = [];
  let seenVisionModel: string | null = null;

  const registry: KbRegistryLike = {
    list: () => [...items.values()],
    get: (id) => {
      if (options.hideGetAfterUpsert === true) return null;
      const current = items.get(id);
      if (current === undefined) return null;
      return {
        status: () => items.get(id) ?? current,
        reindex: (full = false) => {
          items.set(id, {
            ...current,
            phase: full ? 'indexing' : 'scanning',
          });
          return Promise.resolve();
        },
      };
    },
    upsert: (config) => {
      const next = makeStatus(config);
      items.set(config.id, next);
      return Promise.resolve(next);
    },
    delete: (id) => items.delete(id),
    onProgress: (id, listener) => {
      if (!items.has(id)) return null;
      let set = listeners.get(id);
      if (set === undefined) {
        set = new Set();
        listeners.set(id, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    figureImage: (collectionId, figureId, visionModel) => {
      seenVisionModel = visionModel;
      return Promise.resolve(figures.get(`${collectionId}:${figureId}`) ?? null);
    },
    query: (collectionIds, text, k = 5) => {
      if (text.trim() === '') return Promise.resolve([]);
      const allowed = new Set(collectionIds);
      return Promise.resolve(storedChunks.filter((c) => allowed.has(c.collectionId)).slice(0, k));
    },
  };

  return {
    registry,
    emitProgress: (id, event) => {
      for (const fn of listeners.get(id) ?? []) fn(event);
    },
    setFigure: (key, image) => {
      figures.set(key, image);
    },
    setChunks: (chunks) => {
      storedChunks = chunks;
    },
    lastVisionModel: () => seenVisionModel,
  };
}

/**
 * In-process HTTP/1.1 duplex transport into a real `http.Server` instance,
 * used automatically only when OS sandboxing blocks loopback `connect()` with
 * `EPERM` (on CI and normal workstations, native TCP `fetch` to `port: 0` runs).
 */
function createDuplexTransport(server: Server): HttpTransport {
  return (url, init) =>
    new Promise<Response>((resolve, reject) => {
      const c2s = new PassThrough();
      const s2c = new PassThrough();
      const clientSocket = Object.assign(Duplex.from({ readable: s2c, writable: c2s }), {
        setTimeout: () => clientSocket,
        setNoDelay: () => clientSocket,
        setKeepAlive: () => clientSocket,
      }) as unknown as Socket;
      const serverSocket = Object.assign(Duplex.from({ readable: c2s, writable: s2c }), {
        setTimeout: () => serverSocket,
        setNoDelay: () => serverSocket,
        setKeepAlive: () => serverSocket,
        remoteAddress: '127.0.0.1',
      }) as unknown as Socket;

      server.emit('connection', serverSocket);

      const headers: Record<string, string> = {};
      if (init.headers !== undefined) {
        const normalized = new Headers(init.headers);
        normalized.forEach((value, key) => {
          headers[key] = value;
        });
      }

      const req = httpRequest(
        url,
        {
          method: init.method ?? 'GET',
          headers,
          createConnection: () => clientSocket,
        },
        (res) => {
          const resHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) resHeaders.append(key, item);
            } else if (value !== undefined) {
              resHeaders.set(key, value);
            }
          }
          const status = res.statusCode ?? 500;
          const body =
            status === 204 ? null : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>);
          resolve(new Response(body, { status, headers: resHeaders }));
        },
      );

      req.on('error', reject);
      if (init.signal !== null && init.signal !== undefined) {
        if (init.signal.aborted) {
          req.destroy();
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        init.signal.addEventListener(
          'abort',
          () => {
            req.destroy();
          },
          { once: true },
        );
      }

      if (typeof init.body === 'string') {
        req.write(init.body);
      }
      req.end();
    });
}

let activeServers: Server[] = [];

afterEach(async () => {
  const servers = activeServers;
  activeServers = [];
  await Promise.all(
    servers.map(
      (srv) =>
        new Promise<void>((resolve) => {
          if (!srv.listening) {
            resolve();
            return;
          }
          srv.close(() => {
            resolve();
          });
        }),
    ),
  );
});

async function startTestServer(
  options: KbHandlerOptions,
): Promise<{ baseUrl: string; transport: HttpTransport }> {
  const server = createServer(createKbHandler(options));
  activeServers.push(server);

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${String(addr.port)}`;
    // Probe whether the current OS sandbox permits loopback TCP `connect()`.
    await fetch(`${baseUrl}/health`);
    return { baseUrl, transport: (url, init) => fetch(url, init) };
  } catch {
    return { baseUrl: 'http://127.0.0.1:11436', transport: createDuplexTransport(server) };
  }
}

describe('createKbHandler ↔ createKnowledgeBaseClient wire contract', () => {
  it('round-trips health, collection CRUD, reindex, pick-folder, figures, and query through Zod schemas', async () => {
    const { registry, setFigure, setChunks, lastVisionModel } = createInMemoryRegistry();
    let pickOutcome: PickFolderResult = { ok: true, path: '/Users/researcher/Papers' };

    const { baseUrl, transport } = await startTestServer({
      registry,
      dataDir: '/tmp/gretta-kb-test',
      version: '1.2.3',
      isPickFolderSupported: () => true,
      pickFolder: () => Promise.resolve(pickOutcome),
    });

    const client = createKnowledgeBaseClient({ baseUrl, transport });

    // 1. GET /health
    const health = await client.health();
    expect(health).toEqual({
      name: 'gretta-kb',
      version: '1.2.3',
      ok: true,
      dataDir: '/tmp/gretta-kb-test',
      pickFolder: true,
      describeFigures: true,
    });

    // 2. POST /collections & GET /collections
    const created = await client.upsertCollection({
      id: 'refs',
      name: 'Grant References',
      folders: ['/Users/researcher/Papers'],
      embeddingModel: 'nomic-embed-text:latest',
      indexFigures: true,
    });
    expect(created.id).toBe('refs');
    expect(created.name).toBe('Grant References');
    expect(created.indexFigures).toBe(true);

    const listed = await client.listCollections();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe('refs');

    // 3. POST /collections/:id/reindex
    const reindexed = await client.reindexCollection('refs', true);
    expect(reindexed.phase).toBe('indexing');

    await expect(client.reindexCollection('missing', false)).rejects.toMatchObject({
      name: 'KbError',
      kind: 'http',
      code: '404',
    });

    // 4. POST /pick-folder (selected + cancelled outcomes)
    expect(await client.pickFolder()).toEqual({ ok: true, path: '/Users/researcher/Papers' });
    pickOutcome = { ok: false, reason: 'cancelled' };
    expect(await client.pickFolder()).toEqual({ ok: false, reason: 'cancelled' });

    // 5. GET /figures/:collectionId/:figureId
    setFigure('refs:fig-1', {
      id: 'fig-1',
      source: 'nature2025.pdf',
      page: 4,
      caption: 'Figure 1. Dose-response curve.',
      description: ' monotonic increase ',
      mediaType: 'image/png',
      dataBase64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
      width: 320,
      height: 240,
    });
    const fig = await client.getFigure('refs', 'fig-1', 'llava:7b');
    expect(fig?.caption).toBe('Figure 1. Dose-response curve.');
    expect(lastVisionModel()).toBe('llava:7b');
    expect(await client.getFigure('refs', 'missing-fig', 'llava:7b')).toBeNull();

    // 6. POST /query
    setChunks([
      {
        collectionId: 'refs',
        source: 'nature2025.pdf',
        locator: { page: 4, paragraph: null },
        text: 'Dose-response curve across concentrations.',
        score: 0.91,
        figure: { id: 'fig-1', caption: 'Figure 1. Dose-response curve.', described: true },
      },
    ]);
    const chunks = await client.query('dose response', ['refs'], 3);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.figure?.id).toBe('fig-1');

    // 7. DELETE /collections/:id
    await client.deleteCollection('refs');
    expect(await client.listCollections()).toEqual([]);
    await expect(client.deleteCollection('refs')).rejects.toBeInstanceOf(KbError);
  });

  it('returns a schema-valid CollectionStatus on POST /collections even when registry.get(id) is null', async () => {
    // Regression test for the old `{ id: config.id }` fallback at server.mts:218,
    // which violated CollectionSchema in src/services/knowledgebase/schemas.ts.
    const { registry } = createInMemoryRegistry({ hideGetAfterUpsert: true });
    const { baseUrl, transport } = await startTestServer({
      registry,
      dataDir: '/tmp/gretta-kb-fallback',
    });
    const client = createKnowledgeBaseClient({ baseUrl, transport });

    const status = await client.upsertCollection({
      id: 'async-col',
      name: 'Async Collection',
      folders: ['/tmp/docs'],
      embeddingModel: 'nomic-embed-text:latest',
      indexFigures: false,
    });

    expect(status).toMatchObject({
      id: 'async-col',
      name: 'Async Collection',
      folders: ['/tmp/docs'],
      embeddingModel: 'nomic-embed-text:latest',
      phase: 'scanning',
      fileCount: 0,
      chunkCount: 0,
      maxChunks: KB_MAX_CHUNKS,
      indexFigures: false,
    });
  });

  it('streams NDJSON progress events and rejects untrusted cross-origin requests', async () => {
    const { registry, emitProgress } = createInMemoryRegistry();
    const { baseUrl, transport } = await startTestServer({
      registry,
      dataDir: '/tmp/gretta-kb-stream',
    });
    const client = createKnowledgeBaseClient({ baseUrl, transport });

    await client.upsertCollection({
      id: 'stream-col',
      name: 'Stream Collection',
      folders: ['/tmp/docs'],
      embeddingModel: 'nomic-embed-text:latest',
      indexFigures: false,
    });

    const controller = new AbortController();
    const res = await transport(`${baseUrl}/collections/stream-col/status/stream`, {
      method: 'GET',
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
    expect(reader).toBeDefined();
    if (reader === undefined) throw new Error('missing stream reader');
    const decoder = new TextDecoder();

    const first = await reader.read();
    expect(decoder.decode(first.value)).toContain('"type":"phase"');

    emitProgress('stream-col', { type: 'done', chunkCount: 12, fileCount: 2 });
    const second = await reader.read();
    expect(decoder.decode(second.value)).toContain('"type":"done"');
    controller.abort();

    const crossOrigin = await transport(`${baseUrl}/health`, {
      method: 'GET',
      headers: { Origin: 'https://evil.example' },
    });
    expect(crossOrigin.status).toBe(403);
  });
});
