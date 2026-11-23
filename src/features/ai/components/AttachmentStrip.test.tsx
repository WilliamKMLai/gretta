import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { initServices, setServices } from '../../../app/services';
import type { HostInfo } from '../../../services/office';
import type { OllamaClient, OllamaModel } from '../../../services/ollama';
import { useSettingsStore } from '../../settings';
import { useAttachmentsStore } from '../attachments.store';
import { AttachmentStrip } from './AttachmentStrip';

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

function makeOllama(overrides: Partial<OllamaClient> = {}): OllamaClient {
  return {
    health: () => Promise.resolve({ version: '0.9.9' }),
    listModels: () => Promise.resolve([makeModel('llava:7b')]),
    showModel: () =>
      Promise.resolve({
        family: 'llava',
        parameterSize: '7B',
        quantizationLevel: 'Q4_0',
        format: 'gguf',
        capabilities: ['completion', 'vision'],
        contextLength: 4096,
      }),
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

beforeEach(() => {
  useAttachmentsStore.getState().clear();
  useSettingsStore.setState(
    { ...initialSettings, defaultModel: 'llava:7b', visionModel: null },
    true,
  );
  setServices({ ollama: makeOllama() });
});

afterEach(() => {
  initServices(BROWSER_HOST);
});

describe('AttachmentStrip', () => {
  it('renders staged thumbnail and removes it via the accessible dismiss button', async () => {
    const user = userEvent.setup();
    useAttachmentsStore.getState().add([
      {
        id: 'att-1',
        name: 'figure1.png',
        dataBase64: 'AAAA',
        width: 64,
        height: 64,
        bytes: 3,
      },
    ]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={queryClient}>
          <AttachmentStrip />
        </QueryClientProvider>
      </FluentProvider>,
    );

    expect(screen.getByAltText('figure1.png')).toBeInTheDocument();
    const removeButton = screen.getByRole('button', { name: 'Remove figure1.png' });
    await user.click(removeButton);
    expect(useAttachmentsStore.getState().images).toEqual([]);
  });

  it('shows inline 1-click llava:7b download (auto-setting visionModel on success) and Open Settings when blocked', async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();
    useSettingsStore.setState(
      { ...initialSettings, defaultModel: 'llama3.1:8b', visionModel: null },
      true,
    );
    useAttachmentsStore.getState().add([
      {
        id: 'att-blocked',
        name: 'Figure 1',
        dataBase64: 'AAAA',
        width: 64,
        height: 64,
        bytes: 3,
      },
    ]);

    let installed = [makeModel('llama3.1:8b')];
    const pullModel = vi.fn(async function* () {
      await Promise.resolve();
      installed = [makeModel('llama3.1:8b'), makeModel('llava:7b')];
      yield { status: 'success' };
    });

    setServices({
      ollama: makeOllama({
        listModels: () => Promise.resolve(installed),
        showModel: (name) =>
          Promise.resolve({
            family: name.startsWith('llava') ? 'llava' : 'llama',
            parameterSize: '7B',
            quantizationLevel: 'Q4_K_M',
            format: 'gguf',
            capabilities: name === 'llava:7b' ? ['completion', 'vision'] : ['completion'],
            contextLength: 4096,
          }),
        pullModel,
      }),
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <FluentProvider theme={webLightTheme}>
        <QueryClientProvider client={queryClient}>
          <AttachmentStrip onOpenSettings={onOpenSettings} />
        </QueryClientProvider>
      </FluentProvider>,
    );

    expect(
      await screen.findByText(
        "Ollama reports that llama3.1:8b can't read images. Pick a vision model in Settings to send this.",
      ),
    ).toBeInTheDocument();

    const openSettingsBtn = screen.getByRole('button', { name: 'Open Settings' });
    await user.click(openSettingsBtn);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    const downloadBtn = await screen.findByRole('button', { name: 'Download llava:7b (~4.7 GB)' });
    await user.click(downloadBtn);

    await waitFor(() => {
      expect(useSettingsStore.getState().visionModel).toBe('llava:7b');
    });
    expect(useSettingsStore.getState().defaultModel).toBe('llama3.1:8b');
    expect(pullModel).toHaveBeenCalledWith('llava:7b', expect.any(AbortSignal));
  });
});
