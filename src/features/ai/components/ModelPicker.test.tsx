import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement, ReactNode } from 'react';
import { initServices, setServices } from '../../../app/services';
import type { HostInfo } from '../../../services/office';
import type { OllamaClient, OllamaModel } from '../../../services/ollama';
import { useSettingsStore } from '../../settings';
import { ModelPicker } from './ModelPicker';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };
const initialSettings = useSettingsStore.getState();

const model: OllamaModel = {
  name: 'llama3.1:8b',
  size: 4_920_000_000,
  modifiedAt: '2026-07-01T00:00:00Z',
  parameterSize: '8.0B',
  quantization: 'Q4_K_M',
};

const stubClient = (overrides: Partial<OllamaClient> = {}): OllamaClient => ({
  health: () => Promise.resolve({ version: '0.0.0' }),
  listModels: () => Promise.resolve([model]),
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
  ...overrides,
});

function wrap(children: ReactNode): ReactElement {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <FluentProvider theme={webLightTheme}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </FluentProvider>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  useSettingsStore.setState(initialSettings, true);
});
afterEach(() => {
  initServices(BROWSER_HOST);
});

describe('ModelPicker', () => {
  it('shows the loading state while the list is pending', () => {
    setServices({ ollama: stubClient({ listModels: () => new Promise(() => undefined) }) });
    render(wrap(<ModelPicker />));
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(screen.getByText('Loading models…')).toBeInTheDocument();
  });

  it('shows the empty state with a pull hint', async () => {
    setServices({ ollama: stubClient({ listModels: () => Promise.resolve([]) }) });
    render(wrap(<ModelPicker />));
    await waitFor(() => {
      expect(screen.getByText('No models installed')).toBeInTheDocument();
    });
    expect(screen.getByText(/ollama pull/)).toBeInTheDocument();
  });

  it('persists the selection to settings.defaultModel', async () => {
    const user = userEvent.setup();
    setServices({ ollama: stubClient() });
    render(wrap(<ModelPicker />));
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Model' })).toBeEnabled();
    });
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    await user.click(await screen.findByRole('option', { name: /llama3\.1:8b/ }));
    expect(useSettingsStore.getState().defaultModel).toBe('llama3.1:8b');
  });

  it('auto-selects the first non-embedding model when defaultModel is null and hides embedding models', async () => {
    const user = userEvent.setup();
    const embedModel: OllamaModel = {
      name: 'nomic-embed-text:latest',
      size: 274_000_000,
      modifiedAt: '2026-07-01T00:00:00Z',
      parameterSize: '137M',
      quantization: 'F16',
    };
    const secondChatModel: OllamaModel = {
      name: 'mistral:7b',
      size: 4_100_000_000,
      modifiedAt: '2026-07-01T00:00:00Z',
      parameterSize: '7.2B',
      quantization: 'Q4_0',
    };
    setServices({
      ollama: stubClient({
        listModels: () => Promise.resolve([embedModel, model, secondChatModel]),
      }),
    });

    render(wrap(<ModelPicker />));

    await waitFor(() => {
      expect(useSettingsStore.getState().defaultModel).toBe('llama3.1:8b');
    });

    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(screen.getByRole('option', { name: /llama3\.1:8b/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /mistral:7b/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /nomic-embed-text/ })).not.toBeInTheDocument();
  });

  it('shows empty state with llama3.1:8b pull hint when only embedding models are installed', async () => {
    const embedOnly: OllamaModel = {
      name: 'bge-m3:latest',
      size: 1_200_000_000,
      modifiedAt: '2026-07-01T00:00:00Z',
      parameterSize: '567M',
      quantization: 'F16',
    };
    setServices({ ollama: stubClient({ listModels: () => Promise.resolve([embedOnly]) }) });
    render(wrap(<ModelPicker />));

    await waitFor(() => {
      expect(screen.getByText('No models installed')).toBeInTheDocument();
    });
    expect(screen.getByText(/ollama pull llama3\.1:8b/)).toBeInTheDocument();
    expect(useSettingsStore.getState().defaultModel).toBeNull();
  });
});
