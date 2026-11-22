import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { initServices, setServices } from '../../../app/services';
import type { HostInfo } from '../../../services/office';
import type { OllamaClient } from '../../../services/ollama';
import { useSettingsStore } from '../../settings';
import { useAttachmentsStore } from '../attachments.store';
import { AttachmentStrip } from './AttachmentStrip';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };
const initialSettings = useSettingsStore.getState();

const stubOllama: OllamaClient = {
  health: () => Promise.resolve({ version: '0.9.9' }),
  listModels: () => Promise.resolve([]),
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
};

beforeEach(() => {
  useAttachmentsStore.getState().clear();
  useSettingsStore.setState({ ...initialSettings, defaultModel: 'llava:7b' }, true);
  setServices({ ollama: stubOllama });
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
});
