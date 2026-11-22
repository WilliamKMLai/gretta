import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStreamStore } from '../../features/ai';
import { historyToJson, useHistoryStore } from '../../features/history';
import { usePromptsStore } from '../../features/prompts';
import type { GenerationRecord } from '../../types/domain';
import * as downloadModule from '../../utils/download';
import { setServices } from '../services';
import { useUiStore } from '../ui.store';
import { HistoryView } from './HistoryView';

const recordsFixture: GenerationRecord[] = [
  {
    id: 'rec-proofread',
    createdAt: '2026-07-22T12:00:00.000Z',
    prompt: '',
    response: 'Polished abstract prose.',
    model: 'llama3.1:8b',
    outcome: 'completed',
    templateId: 'proofreading',
    templateName: 'Proofreading',
    contextSource: 'paragraph',
    contextExcerpt: {
      text: 'Mitochondrial ATP production increased.',
      totalChars: 39,
    },
    sources: [
      {
        collectionId: 'refs',
        source: 'kinetics-2025.pdf',
        locator: { page: 2, paragraph: null },
        text: 'ATP rate doubled.',
        score: 0.9,
      },
    ],
    applied: { kind: 'replace', at: '2026-07-22T12:02:00.000Z' },
  },
  {
    id: 'rec-free',
    createdAt: '2026-07-21T09:00:00.000Z',
    prompt: 'Draft reviewer rebuttal',
    response: 'We thank Reviewer 2 for this helpful comment.',
    model: 'llama3.1:8b',
    outcome: 'completed',
  },
];

function ViewHarness(): ReactElement {
  const view = useUiStore((state) => state.view);
  return (
    <FluentProvider theme={webLightTheme}>
      <main>
        {view === 'history' ? <HistoryView /> : <textarea aria-label="Prompt" defaultValue="" />}
      </main>
    </FluentProvider>
  );
}

beforeEach(() => {
  useHistoryStore.setState({ records: recordsFixture, activeRecordId: null });
  useStreamStore.getState().reset();
  usePromptsStore.setState({ customPrompts: [], selectedPromptId: null });
  useUiStore.setState({ view: 'history', draft: '', contextSource: 'none' });
});

describe('HistoryView', () => {
  it('renders semantic h2 heading and filters records by search query and Applied toggle', async () => {
    const user = userEvent.setup();
    render(<ViewHarness />);

    expect(screen.getByRole('heading', { level: 2, name: 'History' })).toBeInTheDocument();
    expect(screen.getByText('Proofreading')).toBeInTheDocument();
    expect(screen.getByText('Draft reviewer rebuttal')).toBeInTheDocument();

    const searchBox = screen.getByRole('searchbox', { name: 'Search history' });

    // Match by cited PDF source filename
    await user.type(searchBox, 'kinetics-2025.pdf');
    expect(screen.getByText('Proofreading')).toBeInTheDocument();
    expect(screen.queryByText('Draft reviewer rebuttal')).not.toBeInTheDocument();

    // Match by contextExcerpt text
    await user.clear(searchBox);
    await user.type(searchBox, 'Mitochondrial ATP');
    expect(screen.getByText('Proofreading')).toBeInTheDocument();

    // Empty filter state
    await user.clear(searchBox);
    await user.type(searchBox, 'nonexistent-query-xyz');
    expect(screen.getByText('No matching generations.')).toBeInTheDocument();

    // Applied-only toggle
    await user.clear(searchBox);
    await user.click(screen.getByRole('button', { name: 'Applied' }));
    expect(screen.getByText('Proofreading')).toBeInTheDocument();
    expect(screen.queryByText('Draft reviewer rebuttal')).not.toBeInTheDocument();
  });

  it('exports all records via downloadTextFile and copies all JSON via clipboard fallback', async () => {
    const user = userEvent.setup();
    const downloadSpy = vi.spyOn(downloadModule, 'downloadTextFile').mockImplementation(() => {
      /* no-op in jsdom */
    });
    const copySpy = vi.fn(() => Promise.resolve());
    setServices({ clipboard: { copy: copySpy } });

    render(<ViewHarness />);

    await user.click(screen.getByRole('button', { name: 'Export all' }));
    expect(downloadSpy).toHaveBeenCalledWith(
      expect.stringMatching(/^gretta-history-\d{4}-\d{2}-\d{2}\.json$/u),
      historyToJson(recordsFixture),
      'application/json',
    );

    await user.click(screen.getByRole('button', { name: 'Copy all JSON' }));
    expect(copySpy).toHaveBeenCalledWith(historyToJson(recordsFixture));

    downloadSpy.mockRestore();
  });

  it('restores selectedPrompt BEFORE contextSource on open and focuses the chat Prompt textarea', async () => {
    const user = userEvent.setup();
    const callOrder: string[] = [];
    const origSetPrompt = usePromptsStore.getState().setSelectedPrompt;
    const origSetContext = useUiStore.getState().setContextSource;

    const promptSpy = vi
      .spyOn(usePromptsStore.getState(), 'setSelectedPrompt')
      .mockImplementation((id) => {
        callOrder.push(`setSelectedPrompt:${String(id)}`);
        origSetPrompt(id);
      });
    const contextSpy = vi
      .spyOn(useUiStore.getState(), 'setContextSource')
      .mockImplementation((source) => {
        callOrder.push(`setContextSource:${source}`);
        origSetContext(source);
      });

    render(<ViewHarness />);

    await user.click(screen.getByRole('button', { name: /^Proofreading/ }));

    expect(callOrder).toEqual(['setSelectedPrompt:proofreading', 'setContextSource:paragraph']);
    expect(usePromptsStore.getState().selectedPromptId).toBe('proofreading');
    expect(useUiStore.getState().contextSource).toBe('paragraph');
    expect(useUiStore.getState().view).toBe('chat');

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveFocus();
    });

    promptSpy.mockRestore();
    contextSpy.mockRestore();
  });
});
