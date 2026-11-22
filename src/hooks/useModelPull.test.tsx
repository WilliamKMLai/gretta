import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { initServices, setServices } from '../app/services';
import type { HostInfo } from '../services/office';
import type { OllamaClient, OllamaModel, PullProgressEvent } from '../services/ollama';
import { OllamaError } from '../types/errors';
import { isModelInstalled, useModelPull } from './useModelPull';
import { ollamaKeys } from './useOllamaQueries';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };

const stubClient = (overrides: Partial<OllamaClient> = {}): OllamaClient => ({
  health: () => Promise.resolve({ version: '0.9.9' }),
  listModels: () => Promise.resolve([]),
  showModel: () => {
    throw new Error('unused');
  },
  embed: () => {
    throw new Error('unused');
  },
  chat: () => {
    throw new Error('unused');
  },
  generate: () => {
    throw new Error('unused');
  },
  pullModel: async function* () {
    await Promise.resolve();
    yield { status: 'success' };
  },
  ...overrides,
});

function makeWrapper(
  queryClient: QueryClient,
): ({ children }: { children: ReactNode }) => ReactElement {
  return ({ children }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  initServices(BROWSER_HOST);
});

describe('isModelInstalled', () => {
  const installed: OllamaModel[] = [
    {
      name: 'nomic-embed-text:latest',
      size: 274_000_000,
      modifiedAt: '2026-07-01T00:00:00Z',
      parameterSize: '137M',
      quantization: 'F16',
    },
    {
      name: 'llama3.1:8b',
      size: 4_700_000_000,
      modifiedAt: '2026-07-01T00:00:00Z',
      parameterSize: '8.0B',
      quantization: 'Q4_K_M',
    },
  ];

  it('matches exact tags and untagged/:latest aliases without confusing distinct tags', () => {
    expect(isModelInstalled(installed, 'nomic-embed-text:latest')).toBe(true);
    expect(isModelInstalled(installed, 'nomic-embed-text')).toBe(true);
    expect(isModelInstalled(installed, 'llama3.1:8b')).toBe(true);
    expect(isModelInstalled(installed, 'llama3.1:70b')).toBe(false);
    expect(isModelInstalled(installed, 'llava:7b')).toBe(false);
  });
});

describe('useModelPull', () => {
  it('tracks live progress, invalidates models + model detail queries, and fires onSuccess', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const onSuccess = vi.fn();

    let releaseSecondChunk: () => void = () => undefined;
    const secondChunkGate = new Promise<void>((resolve) => {
      releaseSecondChunk = resolve;
    });

    setServices({
      ollama: stubClient({
        pullModel: async function* (): AsyncIterable<PullProgressEvent> {
          yield { status: 'pulling manifest' };
          yield { status: 'pulling layer', completed: 1_000, total: 4_000 };
          await secondChunkGate;
          yield { status: 'success' };
        },
      }),
    });

    const { result } = renderHook(() => useModelPull('llama3.1:8b', { onSuccess }), {
      wrapper: makeWrapper(queryClient),
    });

    act(() => {
      result.current.startPull();
    });

    await waitFor(() => {
      expect(result.current.isPulling).toBe(true);
      expect(result.current.status).toBe('pulling layer');
      expect(result.current.completed).toBe(1_000);
      expect(result.current.total).toBe(4_000);
      expect(result.current.fraction).toBe(0.25);
    });

    act(() => {
      releaseSecondChunk();
    });

    await waitFor(() => {
      expect(result.current.isPulling).toBe(false);
    });
    expect(result.current.error).toBeNull();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ollamaKeys.models });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ollamaKeys.model('llama3.1:8b') });
    expect(onSuccess).toHaveBeenCalledWith('llama3.1:8b');
  });

  it('surfaces mid-stream errors without invalidating queries or calling onSuccess', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const onSuccess = vi.fn();

    setServices({
      ollama: stubClient({
        pullModel: async function* (): AsyncIterable<PullProgressEvent> {
          await Promise.resolve();
          yield { status: 'pulling manifest' };
          throw new OllamaError('http', 'no space left on device');
        },
      }),
    });

    const { result } = renderHook(() => useModelPull('llama3.1:8b', { onSuccess }), {
      wrapper: makeWrapper(queryClient),
    });

    act(() => {
      result.current.startPull();
    });

    await waitFor(() => {
      expect(result.current.isPulling).toBe(false);
      expect(result.current.error).toBe('no space left on device');
    });
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('aborts cleanly on cancelPull() and unmount without setting error or calling onSuccess', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onSuccess = vi.fn();
    const signals: AbortSignal[] = [];

    setServices({
      ollama: stubClient({
        pullModel: async function* (_name, signal): AsyncIterable<PullProgressEvent> {
          if (signal !== undefined) signals.push(signal);
          yield { status: 'pulling manifest' };
          await new Promise<void>((_, reject) => {
            signal?.addEventListener(
              'abort',
              () => {
                reject(new DOMException('Aborted', 'AbortError'));
              },
              { once: true },
            );
          });
        },
      }),
    });

    const { result, unmount } = renderHook(() => useModelPull('llama3.1:8b', { onSuccess }), {
      wrapper: makeWrapper(queryClient),
    });

    act(() => {
      result.current.startPull();
    });
    await waitFor(() => {
      expect(result.current.isPulling).toBe(true);
    });

    act(() => {
      result.current.cancelPull();
    });
    expect(result.current.isPulling).toBe(false);
    expect(result.current.error).toBeNull();
    expect(signals[0]?.aborted).toBe(true);
    expect(onSuccess).not.toHaveBeenCalled();

    // Start again and verify unmount also aborts the active signal cleanly.
    act(() => {
      result.current.startPull();
    });
    await waitFor(() => {
      expect(signals).toHaveLength(2);
    });
    unmount();
    expect(signals[1]?.aborted).toBe(true);
    expect(onSuccess).not.toHaveBeenCalled();
  });
});
