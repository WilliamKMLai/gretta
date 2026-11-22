import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { resetServices, setServices } from '../../../app/services';
import { kbKeys } from '../../../hooks/useKbQueries';
import type { OllamaClient, OllamaModel } from '../../../services/ollama';
import { DEFAULT_SETTINGS, useSettingsStore } from '../settings.store';
import { useSettingsForm } from '../useSettingsForm';
import { KnowledgeBaseSection } from './KnowledgeBaseSection';

const initialSettings = useSettingsStore.getState();

function stubOllama(overrides: Partial<OllamaClient> = {}): OllamaClient {
  return {
    health: () => Promise.resolve({ version: '0.6.0' }),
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
  };
}

function SectionHarness(): ReactElement {
  const settingsForm = useSettingsForm();
  return <KnowledgeBaseSection {...settingsForm} />;
}

beforeEach(() => {
  window.localStorage.clear();
  useSettingsStore.setState(initialSettings, true);
  setServices({ ollama: stubOllama() });
});

afterEach(() => {
  resetServices();
});

describe('KnowledgeBaseSection', () => {
  it('renders an h3 heading and hides Companion URL until kbEnabled is turned on', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={queryClient}>
          <SectionHarness />
        </QueryClientProvider>
      </FluentProvider>,
    );

    expect(screen.getByRole('heading', { level: 3, name: 'Knowledge base' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Companion URL/ })).not.toBeInTheDocument();
  });

  it('commits a valid Companion URL on blur/Enter and invalidates kb health + collections queries', async () => {
    const user = userEvent.setup();
    useSettingsStore.setState({ kbEnabled: true });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    render(
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={queryClient}>
          <SectionHarness />
        </QueryClientProvider>
      </FluentProvider>,
    );

    const input = screen.getByRole('textbox', { name: /Companion URL/ });
    expect(input).toHaveValue(DEFAULT_SETTINGS.kbUrl);

    await user.clear(input);
    await user.type(input, 'http://localhost:11436');
    expect(useSettingsStore.getState().kbUrl).toBe(DEFAULT_SETTINGS.kbUrl);

    await user.tab();
    expect(useSettingsStore.getState().kbUrl).toBe('http://localhost:11436');
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: kbKeys.health });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: kbKeys.collections });
  });

  it('blocks an invalid Companion URL without overwriting the store or invalidating queries', async () => {
    const user = userEvent.setup();
    useSettingsStore.setState({ kbEnabled: true });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    render(
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={queryClient}>
          <SectionHarness />
        </QueryClientProvider>
      </FluentProvider>,
    );

    const input = screen.getByRole('textbox', { name: /Companion URL/ });
    await user.clear(input);
    await user.type(input, 'localhost:11436');
    await user.tab();

    expect(await screen.findByText(/full URL including http/)).toBeInTheDocument();
    expect(useSettingsStore.getState().kbUrl).toBe(DEFAULT_SETTINGS.kbUrl);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('offers inline 1-click download when KB is enabled and the embedding model is missing', async () => {
    const user = userEvent.setup();
    useSettingsStore.setState({ kbEnabled: true });
    let installed: OllamaModel[] = [];
    const pullModel = vi.fn(async function* () {
      await Promise.resolve();
      installed = [
        {
          name: 'nomic-embed-text:latest',
          size: 274_000_000,
          modifiedAt: '2026-07-01T00:00:00Z',
          parameterSize: '137M',
          quantization: 'F16',
        },
      ];
      yield { status: 'success' };
    });
    setServices({
      ollama: stubOllama({
        listModels: () => Promise.resolve(installed),
        pullModel,
      }),
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={queryClient}>
          <SectionHarness />
        </QueryClientProvider>
      </FluentProvider>,
    );

    const downloadBtn = await screen.findByRole('button', {
      name: 'Download nomic-embed-text:latest (~274 MB)',
    });
    expect(
      screen.getByText(/Downloads model weights from ollama\.com via your local Ollama/i),
    ).toBeInTheDocument();

    await user.click(downloadBtn);
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: /Download nomic-embed-text/ }),
      ).not.toBeInTheDocument();
    });
    expect(pullModel).toHaveBeenCalledWith('nomic-embed-text:latest', expect.any(AbortSignal));
  });
});
