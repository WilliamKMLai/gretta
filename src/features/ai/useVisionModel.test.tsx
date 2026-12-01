import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createTestQueryClient } from '../../../tests/renderWithProviders';
import { initServices, setServices } from '../../app/services';
import type { HostInfo } from '../../services/office';
import type { OllamaClient, OllamaModel, OllamaModelDetails } from '../../services/ollama';
import { OllamaError } from '../../types/errors';
import { ollamaKeys } from '../../hooks/useOllamaQueries';
import { useSettingsStore } from '../settings';
import { describeSkippedImages, resolveVisionForRun, useVisionModel } from './useVisionModel';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };
const initialSettings = useSettingsStore.getState();

function makeModel(name: string): OllamaModel {
  return {
    name,
    size: 4_700_000_000,
    modifiedAt: '2026-07-01T00:00:00Z',
    parameterSize: '7B',
    quantization: 'Q4_K_M',
  };
}

function makeDetails(capabilities: string[]): OllamaModelDetails {
  return {
    family: 'llama',
    parameterSize: '8B',
    quantizationLevel: 'Q4_K_M',
    format: 'gguf',
    contextLength: 4096,
    capabilities,
  };
}

function makeOllama(overrides: Partial<OllamaClient> = {}): OllamaClient {
  return {
    health: () => Promise.resolve({ version: '0.9.9' }),
    listModels: () => Promise.resolve([makeModel('llama3.1:8b')]),
    showModel: () => Promise.resolve(makeDetails(['completion'])),
    embed: () => Promise.resolve([]),
    chat: () => {
      throw new Error('unused');
    },
    generate: () => {
      throw new Error('unused');
    },
    pullModel: () => {
      throw new Error('unused');
    },
    ...overrides,
  };
}

function createWrapper() {
  const queryClient = createTestQueryClient();
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

beforeEach(() => {
  useSettingsStore.setState(
    { ...initialSettings, defaultModel: 'llama3.1:8b', visionModel: null },
    true,
  );
});

afterEach(() => {
  initServices(BROWSER_HOST);
});

describe('useVisionModel', () => {
  it('keeps canSendImages strictly false while /api/show is pending (isResolving)', () => {
    setServices({
      ollama: makeOllama({
        showModel: () => new Promise<OllamaModelDetails>(() => undefined),
      }),
    });

    const { result } = renderHook(() => useVisionModel(), { wrapper: createWrapper() });

    expect(result.current).toEqual({
      model: 'llama3.1:8b',
      supportsVision: false,
      canSendImages: false,
      isResolving: true,
      isSeparateModel: false,
      reason: null,
    });
  });

  it('keeps canSendImages strictly false when /api/show fails or times out', async () => {
    setServices({
      ollama: makeOllama({
        showModel: () => Promise.reject(new OllamaError('timeout', 'Timed out')),
      }),
    });

    const { result } = renderHook(() => useVisionModel(), { wrapper: createWrapper() });

    await waitFor(
      () => {
        expect(result.current.isResolving).toBe(false);
      },
      { timeout: 2500 },
    );
    expect(result.current.supportsVision).toBe(false);
    expect(result.current.canSendImages).toBe(false);
    expect(result.current.reason).toBeNull();
  });

  it('never switches to an installed vision model (llava:7b) when visionModel is null and defaultModel lacks vision', async () => {
    const showCalls: string[] = [];
    setServices({
      ollama: makeOllama({
        listModels: () => Promise.resolve([makeModel('llama3.1:8b'), makeModel('llava:7b')]),
        showModel: (name) => {
          showCalls.push(name);
          if (name === 'llava:7b') {
            return Promise.resolve(makeDetails(['completion', 'vision']));
          }
          return Promise.resolve(makeDetails(['completion']));
        },
      }),
    });

    const { result } = renderHook(() => useVisionModel(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.reason).toBe(
        "Ollama reports that llama3.1:8b can't read images. Pick a vision model in Settings to send this.",
      );
    });
    expect(result.current).toEqual({
      model: 'llama3.1:8b',
      supportsVision: false,
      canSendImages: false,
      isResolving: false,
      isSeparateModel: false,
      reason:
        "Ollama reports that llama3.1:8b can't read images. Pick a vision model in Settings to send this.",
    });
    expect(showCalls).toEqual(['llama3.1:8b']);
  });

  it('uses an explicitly selected visionModel (llava:7b) when configured in Settings', async () => {
    useSettingsStore.setState({
      ...initialSettings,
      defaultModel: 'llama3.1:8b',
      visionModel: 'llava:7b',
    });
    const showCalls: string[] = [];
    setServices({
      ollama: makeOllama({
        listModels: () => Promise.resolve([makeModel('llama3.1:8b'), makeModel('llava:7b')]),
        showModel: (name) => {
          showCalls.push(name);
          return Promise.resolve(
            name === 'llava:7b'
              ? makeDetails(['completion', 'vision'])
              : makeDetails(['completion']),
          );
        },
      }),
    });

    const { result } = renderHook(() => useVisionModel(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.canSendImages).toBe(true);
    });
    expect(result.current).toEqual({
      model: 'llava:7b',
      supportsVision: true,
      canSendImages: true,
      isResolving: false,
      isSeparateModel: true,
      reason: null,
    });
    expect(showCalls).toEqual(['llava:7b']);
  });

  it('never switches away from an explicitly chosen non-vision visionModel even if llava:7b is installed', async () => {
    useSettingsStore.setState({
      ...initialSettings,
      defaultModel: 'llama3.1:8b',
      visionModel: 'mistral:7b',
    });
    setServices({
      ollama: makeOllama({
        listModels: () =>
          Promise.resolve([
            makeModel('llama3.1:8b'),
            makeModel('mistral:7b'),
            makeModel('llava:7b'),
          ]),
        showModel: (name) =>
          Promise.resolve(
            name === 'llava:7b'
              ? makeDetails(['completion', 'vision'])
              : makeDetails(['completion']),
          ),
      }),
    });

    const { result } = renderHook(() => useVisionModel(), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.reason).toContain("mistral:7b can't read images");
    });
    expect(result.current.canSendImages).toBe(false);
    expect(result.current.model).toBe('mistral:7b');
  });

  it('formats a clear skipped-images notice naming the text-only model', () => {
    expect(describeSkippedImages('llama3.1:8b')).toBe(
      'Images were not read because no vision model is selected (llama3.1:8b is text-only). Select a vision model in Settings to include figures.',
    );
  });

  it('resolveVisionForRun reuses warm query cache and skips retrying errored /api/show probes', async () => {
    const showModel = vi.fn(() => Promise.resolve(makeDetails(['completion', 'vision'])));
    setServices({ ollama: makeOllama({ showModel }) });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(
      ollamaKeys.model('llama3.1:8b'),
      makeDetails(['completion', 'vision']),
    );

    const warm = await resolveVisionForRun(queryClient);
    expect(warm).toEqual({ model: 'llama3.1:8b', canSendImages: true, reason: null });
    expect(showModel).not.toHaveBeenCalled();

    const failClient = createTestQueryClient();
    const rejectShow = vi.fn(() => Promise.reject(new OllamaError('timeout', 'Timed out')));
    setServices({ ollama: makeOllama({ showModel: rejectShow }) });
    await expect(
      failClient.fetchQuery({
        queryKey: ollamaKeys.model('llama3.1:8b'),
        queryFn: () => rejectShow(),
      }),
    ).rejects.toThrow();
    rejectShow.mockClear();

    const afterError = await resolveVisionForRun(failClient);
    expect(afterError).toEqual({ model: 'llama3.1:8b', canSendImages: false, reason: null });
    expect(rejectShow).not.toHaveBeenCalled();
  });
});
