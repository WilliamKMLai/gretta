/**
 * Composition root (ARCHITECTURE.md §7.4, ADR-003 + Phase 5 amendment).
 *
 * One module owns the concrete service instances; hooks, stores, and features
 * consume `getServices()`. No DI framework, no React Context. In the
 * boundaries layer graph this file is its own element (`services-root`) so
 * features may import it without gaining access to the rest of app/.
 *
 * The Ollama client honors §7.2's "base URL is read from settings at call
 * time": each call builds a throwaway client bound to the CURRENT settings
 * URL (client construction is a cheap closure), so URL changes apply without
 * reloads or re-wiring.
 */
import { useSettingsStore } from '../features/settings';
import { createClipboardService } from '../services/clipboard';
import type { ClipboardService } from '../services/clipboard';
import { createOfficeService } from '../services/office';
import type { HostInfo, OfficeService } from '../services/office';
import { createKnowledgeBaseClient } from '../services/knowledgebase';
import type { KnowledgeBaseClient, KnowledgeBaseClientConfig } from '../services/knowledgebase';
import {
  createCrossrefClient,
  createOpenAlexClient,
  createPubMedClient,
} from '../services/literature';
import type { LiteratureClientConfig, OpenAlexClient, PubMedClient } from '../services/literature';
import { createOllamaClient, findOllama } from '../services/ollama';
import type { OllamaClient, OllamaClientConfig } from '../services/ollama';
import { storageService } from '../services/storage';
import type { StorageService } from '../services/storage';

export type CrossrefClientService = ReturnType<typeof createCrossrefClient>;

/**
 * Scholarly literature clients (ADR-028/031). Cached on the user's configured
 * `litContactEmail` + `litOpenAlexKey` so per-host rate-limit pacing
 * (`lastRequestAt` / learned `pacingMs`) persists across `biorxiv`, `medrxiv`,
 * `lookupUpdates`, `enrich`, and repeat searches.
 */
export interface LiteratureServices {
  pubmed: PubMedClient;
  openalex: OpenAlexClient;
  crossref: CrossrefClientService;
}

export interface LiteratureClientFactories {
  pubmed?: (config: LiteratureClientConfig) => PubMedClient;
  openalex?: (config: LiteratureClientConfig) => OpenAlexClient;
  crossref?: (config: LiteratureClientConfig) => CrossrefClientService;
}

export interface Services {
  office: OfficeService;
  ollama: OllamaClient;
  storage: StorageService;
  clipboard: ClipboardService;
  /** Local knowledge-base companion (ADR-020); optional at runtime. */
  kb: KnowledgeBaseClient;
  /** Opt-in scholarly literature clients (ADR-028); never touched by generation. */
  literature: LiteratureServices;
}

/** jsdom/browser fallback so tests and dev tools need zero setup. */
const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };

const KB_HTTPS_URL = 'https://localhost:11436';
const KB_HTTP_URL = 'http://127.0.0.1:11436';

function alternateKbLoopbackUrl(configuredUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(configuredUrl);
  } catch {
    return null;
  }
  const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (
    !isLoopback ||
    parsed.port !== '11436' ||
    (parsed.pathname !== '/' && parsed.pathname !== '')
  ) {
    return null;
  }
  if (parsed.protocol === 'https:') return KB_HTTP_URL;
  if (parsed.protocol === 'http:') return KB_HTTPS_URL;
  return null;
}

/**
 * OllamaClient façade that resolves the base URL from the settings store on
 * every call. `factory` is injectable for tests.
 */
export function createSettingsBoundOllamaClient(
  factory: (config: OllamaClientConfig) => OllamaClient = createOllamaClient,
): OllamaClient {
  const client = (baseUrl?: string): OllamaClient =>
    factory({ baseUrl: baseUrl ?? useSettingsStore.getState().ollamaUrl });
  return {
    /*
     * Tries the configured address, then the alternate loopback endpoint
     * (`DIRECT_URL` ↔ `MAC_PROXY_URL`) once via `findOllama`.
     *
     * Word for Mac runs the pane in WKWebView, which blocks HTTPS → HTTP
     * loopback calls (`DIRECT_URL → MAC_PROXY_URL`), while switching back to
     * `pnpm dev:web` or a non-proxy browser session goes the opposite way
     * (`MAC_PROXY_URL → DIRECT_URL`). Custom remote URLs are never rewritten,
     * and settings are updated only when the fallback actually answers.
     */
    health: async (signal, baseUrlOverride) => {
      if (baseUrlOverride !== undefined) return client(baseUrlOverride).health(signal);

      const configured = useSettingsStore.getState().ollamaUrl;
      const attempt: {
        health: Awaited<ReturnType<OllamaClient['health']>> | null;
        error: unknown;
      } = { health: null, error: undefined };

      const found = await findOllama(configured, async (candidate) => {
        try {
          attempt.health = await client(candidate).health(signal);
          return true;
        } catch (error) {
          if (signal?.aborted === true) throw error;
          if (candidate === configured) attempt.error = error;
          return false;
        }
      });

      if (found.url === null || attempt.health === null) {
        throw attempt.error;
      }
      if (found.changed) {
        useSettingsStore.getState().setSettings({ ollamaUrl: found.url });
      }
      return attempt.health;
    },
    listModels: (signal) => client().listModels(signal),
    showModel: (name, signal) => client().showModel(name, signal),
    embed: (model, input, signal) => client().embed(model, input, signal),
    chat: (request, signal) => client().chat(request, signal),
    generate: (request, signal) => client().generate(request, signal),
    pullModel: (name, signal) => client().pullModel(name, signal),
  };
}

/**
 * KnowledgeBaseClient façade that resolves the companion URL from settings on
 * every call, with bi-directional loopback scheme fallback
 * (`https://localhost:11436` ↔ `http://127.0.0.1:11436`) on `health()`.
 */
export function createSettingsBoundKbClient(
  factory: (config: KnowledgeBaseClientConfig) => KnowledgeBaseClient = createKnowledgeBaseClient,
): KnowledgeBaseClient {
  const client = (baseUrl?: string): KnowledgeBaseClient =>
    factory({ baseUrl: baseUrl ?? useSettingsStore.getState().kbUrl });
  return {
    health: async (signal) => {
      const configured = useSettingsStore.getState().kbUrl;
      try {
        return await client(configured).health(signal);
      } catch (error) {
        if (signal?.aborted === true) throw error;
        const fallback = alternateKbLoopbackUrl(configured);
        if (fallback === null || fallback === configured) throw error;
        const viaFallback = await client(fallback)
          .health(signal)
          .catch(() => null);
        if (viaFallback === null) throw error;
        useSettingsStore.getState().setSettings({ kbUrl: fallback });
        return viaFallback;
      }
    },
    listCollections: (signal) => client().listCollections(signal),
    upsertCollection: (config, signal) => client().upsertCollection(config, signal),
    deleteCollection: (id, signal) => client().deleteCollection(id, signal),
    reindexCollection: (id, full, signal) => client().reindexCollection(id, full, signal),
    pickFolder: (signal) => client().pickFolder(signal),
    getFigure: (collectionId, figureId, visionModel, signal) =>
      client().getFigure(collectionId, figureId, visionModel, signal),
    query: (query, ids, k, signal) => client().query(query, ids, k, signal),
  };
}

/**
 * LiteratureServices façade that caches client instances keyed on
 * `litContactEmail + litOpenAlexKey` so rate-limit state survives across calls
 * while credential edits in Settings take effect immediately.
 */
export function createSettingsBoundLiteratureServices(
  factories: LiteratureClientFactories = {},
): LiteratureServices {
  const makePubMed = factories.pubmed ?? createPubMedClient;
  const makeOpenAlex = factories.openalex ?? createOpenAlexClient;
  const makeCrossref = factories.crossref ?? createCrossrefClient;

  let cachedKey: string | null = null;
  let cached: LiteratureServices | null = null;

  const resolve = (): LiteratureServices => {
    const { litContactEmail, litOpenAlexKey } = useSettingsStore.getState();
    const key = `${litContactEmail}\u0000${litOpenAlexKey}`;
    if (cached === null || cachedKey !== key) {
      const shared: LiteratureClientConfig = {
        contactEmail: litContactEmail,
        apiKey: litOpenAlexKey,
      };
      cachedKey = key;
      cached = {
        pubmed: makePubMed(shared),
        openalex: makeOpenAlex(shared),
        crossref: makeCrossref(shared),
      };
    }
    return cached;
  };

  return {
    get pubmed(): PubMedClient {
      return resolve().pubmed;
    },
    get openalex(): OpenAlexClient {
      return resolve().openalex;
    },
    get crossref(): CrossrefClientService {
      return resolve().crossref;
    },
  };
}

export function createDefaultServices(hostInfo: HostInfo): Services {
  return {
    office: createOfficeService(hostInfo),
    ollama: createSettingsBoundOllamaClient(),
    storage: storageService,
    clipboard: createClipboardService(),
    kb: createSettingsBoundKbClient(),
    literature: createSettingsBoundLiteratureServices(),
  };
}

let current: Services | null = null;

/** Called once from main.tsx with the real detected host, before render. */
export function initServices(hostInfo: HostInfo): Services {
  current = createDefaultServices(hostInfo);
  return current;
}

/** Lazily falls back to browser-safe defaults (mock Office) when uninitialized. */
export function getServices(): Services {
  current ??= createDefaultServices(BROWSER_HOST);
  return current;
}

/** Test/dev only — swap implementations. */
export function setServices(overrides: Partial<Services>): void {
  current = { ...getServices(), ...overrides };
}

/** Test/dev only — discard cached composition-root instances. */
export function resetServices(): void {
  current = null;
}
