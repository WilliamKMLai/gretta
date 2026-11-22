import { useSettingsStore } from '../features/settings';
import type { KnowledgeBaseClient, KnowledgeBaseClientConfig } from '../services/knowledgebase';
import type { LiteratureClientConfig } from '../services/literature';
import { MockOfficeService } from '../services/office';
import type { HostInfo } from '../services/office';
import { DIRECT_URL, MAC_PROXY_URL } from '../services/ollama';
import type { OllamaClient, OllamaClientConfig } from '../services/ollama';
import {
  createSettingsBoundKbClient,
  createSettingsBoundLiteratureServices,
  createSettingsBoundOllamaClient,
  getServices,
  initServices,
  resetServices,
  setServices,
  type LiteratureServices,
} from './services';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };

const stubClient = (overrides: Partial<OllamaClient> = {}): OllamaClient => ({
  health: () => Promise.resolve({ version: '0.0.0' }),
  listModels: () => Promise.resolve([]),
  showModel: () => {
    throw new Error('unused in this test');
  },
  embed: () => {
    throw new Error('unused');
  },
  chat: () => {
    throw new Error('unused in this test');
  },
  generate: () => {
    throw new Error('unused in this test');
  },
  pullModel: () => {
    throw new Error('unused in this test');
  },
  ...overrides,
});

const stubKbClient = (overrides: Partial<KnowledgeBaseClient> = {}): KnowledgeBaseClient => ({
  health: () => Promise.resolve({ name: 'gretta-kb', ok: true, version: '1.0.0', dataDir: '/tmp' }),
  listCollections: () => Promise.resolve([]),
  upsertCollection: () => {
    throw new Error('unused');
  },
  deleteCollection: () => {
    throw new Error('unused');
  },
  reindexCollection: () => {
    throw new Error('unused');
  },
  pickFolder: () => {
    throw new Error('unused');
  },
  getFigure: () => {
    throw new Error('unused');
  },
  query: () => Promise.resolve([]),
  ...overrides,
});

afterEach(() => {
  initServices(BROWSER_HOST);
  useSettingsStore.getState().resetSettings();
  window.localStorage.clear();
});

describe('composition root', () => {
  it('lazily provides browser-safe defaults (mock Office) with zero setup', () => {
    expect(getServices().office).toBeInstanceOf(MockOfficeService);
    expect(getServices().storage).toBeDefined();
    expect(getServices().clipboard).toBeDefined();
    expect(getServices().literature).toBeDefined();
  });

  it('setServices swaps a single slice and resetServices restores defaults', () => {
    const fakeClipboard = { copy: vi.fn(() => Promise.resolve()) };
    setServices({ clipboard: fakeClipboard });
    expect(getServices().clipboard).toBe(fakeClipboard);
    expect(getServices().office).toBeInstanceOf(MockOfficeService);

    resetServices();
    expect(getServices().clipboard).not.toBe(fakeClipboard);
  });

  it('the settings-bound Ollama client resolves the base URL at call time', async () => {
    const captured: string[] = [];
    const factory = (config: OllamaClientConfig): OllamaClient => {
      captured.push(config.baseUrl);
      return stubClient();
    };
    const client = createSettingsBoundOllamaClient(factory);

    await client.health();
    useSettingsStore.getState().setSettings({ ollamaUrl: MAC_PROXY_URL });
    await client.health();

    expect(captured).toEqual([DIRECT_URL, MAC_PROXY_URL]);
  });

  it('delegates pullModel through the settings-bound Ollama client', async () => {
    const capturedUrls: string[] = [];
    const pullSpy = vi.fn(async function* (name: string) {
      await Promise.resolve();
      yield { status: `pulled:${name}` };
    });
    const client = createSettingsBoundOllamaClient((config) => {
      capturedUrls.push(config.baseUrl);
      return stubClient({ pullModel: pullSpy });
    });

    useSettingsStore.getState().setSettings({ ollamaUrl: MAC_PROXY_URL });
    const events = [];
    for await (const event of client.pullModel('llama3.1:8b')) {
      events.push(event);
    }
    expect(capturedUrls).toEqual([MAC_PROXY_URL]);
    expect(pullSpy).toHaveBeenCalledWith('llama3.1:8b', undefined);
    expect(events).toEqual([{ status: 'pulled:llama3.1:8b' }]);
  });

  it('falls back bi-directionally between DIRECT_URL and MAC_PROXY_URL, persisting only on success', async () => {
    let activeEndpoint: string | null = MAC_PROXY_URL;
    const factory = (config: OllamaClientConfig): OllamaClient =>
      stubClient({
        health: () =>
          config.baseUrl === activeEndpoint
            ? Promise.resolve({ version: '0.6.0' })
            : Promise.reject(new Error('offline')),
      });
    const client = createSettingsBoundOllamaClient(factory);

    useSettingsStore.getState().setSettings({ ollamaUrl: DIRECT_URL });
    await expect(client.health()).resolves.toEqual({ version: '0.6.0' });
    expect(useSettingsStore.getState().ollamaUrl).toBe(MAC_PROXY_URL);

    activeEndpoint = DIRECT_URL;
    await expect(client.health()).resolves.toEqual({ version: '0.6.0' });
    expect(useSettingsStore.getState().ollamaUrl).toBe(DIRECT_URL);

    activeEndpoint = null;
    await expect(client.health()).rejects.toThrow('offline');
    expect(useSettingsStore.getState().ollamaUrl).toBe(DIRECT_URL);
  });

  it('falls back bi-directionally on KB loopback scheme and never rewrites custom KB URLs', async () => {
    let activeKbUrl: string | null = 'http://127.0.0.1:11436';
    const factory = (config: KnowledgeBaseClientConfig): KnowledgeBaseClient =>
      stubKbClient({
        health: () =>
          config.baseUrl === activeKbUrl
            ? Promise.resolve({ name: 'gretta-kb', ok: true, version: '1.0.0', dataDir: '/tmp' })
            : Promise.reject(new Error('kb unreachable')),
      });
    const kb = createSettingsBoundKbClient(factory);

    useSettingsStore.getState().setSettings({ kbUrl: 'https://localhost:11436' });
    await kb.health();
    expect(useSettingsStore.getState().kbUrl).toBe('http://127.0.0.1:11436');

    activeKbUrl = 'https://localhost:11436';
    await kb.health();
    expect(useSettingsStore.getState().kbUrl).toBe('https://localhost:11436');

    activeKbUrl = null;
    useSettingsStore.getState().setSettings({ kbUrl: 'https://kb.lab.internal:11436' });
    await expect(kb.health()).rejects.toThrow('kb unreachable');
    expect(useSettingsStore.getState().kbUrl).toBe('https://kb.lab.internal:11436');
  });

  it('caches literature client instances until litContactEmail or litOpenAlexKey changes', () => {
    const pubmed = vi.fn(
      (config: LiteratureClientConfig): LiteratureServices['pubmed'] =>
        ({ config }) as unknown as LiteratureServices['pubmed'],
    );
    const openalex = vi.fn(
      (config: LiteratureClientConfig): LiteratureServices['openalex'] =>
        ({ config }) as unknown as LiteratureServices['openalex'],
    );
    const crossref = vi.fn(
      (config: LiteratureClientConfig): LiteratureServices['crossref'] =>
        ({ config }) as unknown as LiteratureServices['crossref'],
    );
    const lit = createSettingsBoundLiteratureServices({ pubmed, openalex, crossref });

    const firstCrossref = lit.crossref;
    const secondCrossref = lit.crossref;
    expect(firstCrossref).toBe(secondCrossref);
    expect(crossref).toHaveBeenCalledTimes(1);

    useSettingsStore.getState().setSettings({ litContactEmail: 'author@univ.edu' });
    const updatedCrossref = lit.crossref;
    expect(updatedCrossref).not.toBe(firstCrossref);
    expect(crossref).toHaveBeenCalledTimes(2);
    expect(crossref).toHaveBeenLastCalledWith({
      contactEmail: 'author@univ.edu',
      apiKey: '',
    });

    useSettingsStore.getState().setSettings({ litOpenAlexKey: 'oa-secret' });
    void lit.openalex;
    expect(openalex).toHaveBeenLastCalledWith({
      contactEmail: 'author@univ.edu',
      apiKey: 'oa-secret',
    });
  });
});
