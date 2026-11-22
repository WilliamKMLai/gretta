import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { resetServices, setServices } from '../../../app/services';
import type { OllamaClient, OllamaModel, OllamaModelDetails } from '../../../services/ollama';
import { useSettingsStore } from '../settings.store';
import { useSettingsForm } from '../useSettingsForm';
import { VisionModelField } from './VisionModelField';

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
    parameterSize: '8.0B',
    quantizationLevel: 'Q4_K_M',
    format: 'gguf',
    contextLength: 4096,
    capabilities,
  };
}

function stubOllama(overrides: Partial<OllamaClient> = {}): OllamaClient {
  return {
    health: () => Promise.resolve({ version: '0.6.0' }),
    listModels: () => Promise.resolve([makeModel('llama3.1:8b')]),
    showModel: () => Promise.resolve(makeDetails(['completion', 'tools'])),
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

function FieldHarness(): ReactElement {
  const { form, setAndCommit } = useSettingsForm();
  return <VisionModelField form={form} setAndCommit={setAndCommit} />;
}

function renderField(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={queryClient}>
        <FieldHarness />
      </QueryClientProvider>
    </FluentProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  useSettingsStore.setState(initialSettings, true);
});

afterEach(() => {
  resetServices();
});

describe('VisionModelField', () => {
  it('offers 1-click download of llava:7b when no vision-capable model is installed and selects it on completion', async () => {
    const user = userEvent.setup();
    useSettingsStore.setState({ defaultModel: 'llama3.1:8b', visionModel: null });
    let installed = [makeModel('llama3.1:8b')];
    const pullModel = vi.fn(async function* () {
      await Promise.resolve();
      installed = [makeModel('llama3.1:8b'), makeModel('llava:7b')];
      yield { status: 'success' };
    });

    setServices({
      ollama: stubOllama({
        listModels: () => Promise.resolve(installed),
        showModel: (name) =>
          Promise.resolve(
            name === 'llava:7b'
              ? makeDetails(['completion', 'vision'])
              : makeDetails(['completion', 'tools']),
          ),
        pullModel,
      }),
    });

    renderField();

    const downloadBtn = await screen.findByRole('button', { name: 'Download llava:7b (~4.7 GB)' });
    expect(
      screen.getByText(/Downloads model weights from ollama\.com via your local Ollama/i),
    ).toBeInTheDocument();

    await user.click(downloadBtn);
    await waitFor(() => {
      expect(useSettingsStore.getState().visionModel).toBe('llava:7b');
    });
    expect(pullModel).toHaveBeenCalledWith('llava:7b', expect.any(AbortSignal));
  });

  it('offers 1-click download of a configured but missing vision model tag', async () => {
    useSettingsStore.setState({ defaultModel: 'llama3.1:8b', visionModel: 'qwen2.5vl:7b' });
    setServices({ ollama: stubOllama() });

    renderField();

    expect(
      await screen.findByRole('button', { name: 'Download qwen2.5vl:7b (~6.0 GB)' }),
    ).toBeInTheDocument();
  });

  it('hides the download button when the effective model already supports vision', async () => {
    useSettingsStore.setState({ defaultModel: 'llava:7b', visionModel: null });
    setServices({
      ollama: stubOllama({
        listModels: () => Promise.resolve([makeModel('llava:7b')]),
        showModel: () => Promise.resolve(makeDetails(['completion', 'vision'])),
      }),
    });

    renderField();

    expect(await screen.findByText(/llava:7b can read images/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Download/i })).not.toBeInTheDocument();
  });
});
