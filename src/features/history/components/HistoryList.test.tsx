import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerationRecord } from '../../../types/domain';
import { useHistoryStore } from '../history.store';
import { HistoryList } from './HistoryList';

const firstRecord: GenerationRecord = {
  id: 'rec-active',
  createdAt: '2026-07-22T10:00:00.000Z',
  prompt: 'Summarize methods',
  response: 'Methods summary.',
  model: 'llama3.1:8b',
  outcome: 'completed',
  contextSource: 'selection',
  contextExcerpt: {
    text: 'Opening of methods section',
    totalChars: 1500,
  },
  applied: { kind: 'insert', at: '2026-07-22T10:01:00.000Z' },
};

const secondRecord: GenerationRecord = {
  id: 'rec-other',
  createdAt: '2026-07-21T10:00:00.000Z',
  prompt: 'Check grammar',
  response: 'Checked.',
  model: 'llama3.1:8b',
  outcome: 'completed',
};

beforeEach(() => {
  useHistoryStore.setState({
    records: [firstRecord, secondRecord],
    activeRecordId: 'rec-active',
  });
});

describe('HistoryList', () => {
  it('marks the active record button with aria-current="true" and renders excerpt provenance', () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <HistoryList onOpen={vi.fn()} />
      </FluentProvider>,
    );

    const activeBtn = screen.getByRole('button', { name: /^Summarize methods/ });
    const otherBtn = screen.getByRole('button', { name: /^Check grammar/ });
    expect(activeBtn).toHaveAttribute('aria-current', 'true');
    expect(otherBtn).not.toHaveAttribute('aria-current');
    expect(screen.getByText(/opening of 1,500 characters/i)).toBeInTheDocument();
    expect(screen.getByText('inserted')).toBeInTheDocument();
  });

  it('renders an explicit records subset when passed as a prop and deletes via menu', async () => {
    const user = userEvent.setup();
    render(
      <FluentProvider theme={webLightTheme}>
        <HistoryList records={[secondRecord]} onOpen={vi.fn()} />
      </FluentProvider>,
    );

    expect(screen.queryByText('Summarize methods')).not.toBeInTheDocument();
    expect(screen.getByText('Check grammar')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Actions for Check grammar' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(useHistoryStore.getState().records.map((r) => r.id)).toEqual(['rec-active']);
  });
});
