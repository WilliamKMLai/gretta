import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getServices, setServices } from '../../../app/services';
import type { KnowledgeBaseClient } from '../../../services/knowledgebase';
import { MockOfficeService } from '../../../services/office';
import type { CollectionStatus } from '../../../types/knowledgebase';
import { useSettingsStore } from '../../settings';
import { KB_BINDING_KEY, useKnowledgeBaseStore } from '../knowledgebase.store';
import { KbBindingChip } from './KbBindingChip';

const makeCollection = (id: string, name: string): CollectionStatus => ({
  id,
  name,
  folders: [`/Users/me/${id}`],
  embeddingModel: 'nomic-embed-text',
  phase: 'ready',
  fileCount: 5,
  chunkCount: 120,
  maxChunks: 30_000,
  capacityPct: 1,
  overCapacity: false,
  skipped: [],
  lastIndexedAt: '2026-07-22T00:00:00.000Z',
  message: null,
  indexFigures: false,
  figureCount: 0,
  describedFigureCount: 0,
});

const stubKb = (overrides: Partial<KnowledgeBaseClient> = {}): KnowledgeBaseClient => ({
  health: () => Promise.resolve({ name: 'gretta-kb', version: '1.0.0', ok: true }),
  listCollections: () =>
    Promise.resolve([
      makeCollection('refs', 'Reference library'),
      makeCollection('protocols', 'Lab protocols'),
    ]),
  upsertCollection: () => Promise.resolve(makeCollection('refs', 'Reference library')),
  deleteCollection: () => Promise.resolve(),
  reindexCollection: () => Promise.resolve(makeCollection('refs', 'Reference library')),
  getFigure: vi.fn(() => Promise.resolve(null)),
  pickFolder: () => Promise.resolve({ ok: false, reason: 'unsupported' as const }),
  query: () => Promise.resolve([]),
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
  setServices({ kb: stubKb(), office: new MockOfficeService({}) });
  useKnowledgeBaseStore.setState({ boundCollectionIds: [], bindingLoaded: false, progress: {} });
  useSettingsStore.setState({ kbEnabled: true });
});

describe('KbBindingChip', () => {
  it('renders nothing when knowledge base is disabled', () => {
    useSettingsStore.setState({ kbEnabled: false });
    render(wrap(<KbBindingChip />));
    expect(
      screen.queryByRole('button', { name: /knowledge base collections/i }),
    ).not.toBeInTheDocument();
  });

  it('shows bound status and toggles document collection bindings in-place', async () => {
    const user = userEvent.setup();
    render(wrap(<KbBindingChip />));

    const trigger = screen.getByRole('button', { name: /knowledge base collections/i });
    expect(trigger).toHaveTextContent('KB: None');

    await user.click(trigger);
    const refsItem = await screen.findByRole('menuitemcheckbox', { name: 'Reference library' });
    await waitFor(() => {
      expect(refsItem).not.toHaveAttribute('aria-disabled', 'true');
    });

    await user.click(refsItem);
    await waitFor(() => {
      expect(trigger).toHaveTextContent('KB: Reference library');
    });
    expect(await getServices().office.getDocumentSetting(KB_BINDING_KEY)).toBe('["refs"]');

    // MenuItemCheckbox keeps the menu open so multiple collections can be toggled together
    const protocolsItem = await screen.findByRole('menuitemcheckbox', { name: 'Lab protocols' });
    await user.click(protocolsItem);
    await waitFor(() => {
      expect(trigger).toHaveTextContent('KB: 2 collections');
    });
    expect(await getServices().office.getDocumentSetting(KB_BINDING_KEY)).toBe(
      '["refs","protocols"]',
    );
  });

  it('invokes onManage (or header Knowledge base toggle fallback) when Manage… is clicked', async () => {
    const user = userEvent.setup();
    const onManage = vi.fn();
    const { unmount } = render(wrap(<KbBindingChip onManage={onManage} />));

    await user.click(screen.getByRole('button', { name: /knowledge base collections/i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Manage…' }));
    expect(onManage).toHaveBeenCalledTimes(1);
    unmount();

    const headerClick = vi.fn();
    render(
      wrap(
        <>
          <header>
            <button type="button" aria-label="Knowledge base" onClick={headerClick}>
              KB Nav
            </button>
          </header>
          <KbBindingChip />
        </>,
      ),
    );
    await user.click(screen.getByRole('button', { name: /knowledge base collections/i }));
    await user.click(await screen.findByRole('menuitem', { name: 'Manage…' }));
    expect(headerClick).toHaveBeenCalledTimes(1);
  });

  it('shows companion offline state in menu without crashing', async () => {
    const user = userEvent.setup();
    setServices({
      kb: stubKb({ listCollections: () => Promise.reject(new Error('offline')) }),
    });
    render(wrap(<KbBindingChip />));

    await user.click(screen.getByRole('button', { name: /knowledge base collections/i }));
    expect(await screen.findByText('Companion not running')).toBeInTheDocument();
  });
});
