import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setServices } from '../../../app/services';
import type { KnowledgeBaseClient } from '../../../services/knowledgebase';
import type { GenerationStats } from '../../../types/domain';
import { OllamaError } from '../../../types/errors';
import { useStreamStore } from '../stream.store';
import { ResponseView } from './ResponseView';

const initial = useStreamStore.getState();
beforeEach(() => {
  useStreamStore.setState(initial, true);
});

const stats: GenerationStats = {
  totalDurationMs: 2500,
  evalCount: 10,
  promptEvalCount: 4,
  tokensPerSecond: 4,
};

const renderView = (): ReturnType<typeof render> =>
  render(
    <FluentProvider theme={webLightTheme}>
      <ResponseView />
    </FluentProvider>,
  );

describe('ResponseView', () => {
  it('shows the empty state while idle and keeps the polite live region mounted across transitions', () => {
    const { container } = renderView();
    expect(screen.getByText('Ready when you are')).toBeInTheDocument();

    const liveRegion = container.querySelector('[aria-live="polite"][role="status"]');
    expect(liveRegion).not.toBeNull();
    expect(liveRegion).toHaveTextContent('');

    act(() => {
      useStreamStore.getState().start({ model: 'm', promptId: null });
    });
    expect(container.querySelector('[aria-live="polite"][role="status"]')).toBe(liveRegion);
    expect(liveRegion).toHaveTextContent('Contacting model…');

    act(() => {
      useStreamStore.getState().appendToken('done text');
      useStreamStore.getState().complete(stats);
    });
    expect(container.querySelector('[aria-live="polite"][role="status"]')).toBe(liveRegion);
    expect(liveRegion).toHaveTextContent('Response complete — 10 tokens.');
  });

  it('renders streamed text', () => {
    useStreamStore.getState().start({ model: 'm', promptId: null });
    useStreamStore.getState().appendToken('Hello\nworld');
    renderView();
    expect(screen.getByText(/Hello/)).toBeInTheDocument();
    expect(screen.getByText('Generating…')).toBeInTheDocument();
  });

  it('marks cancelled runs and keeps the partial text', () => {
    useStreamStore.getState().start({ model: 'm', promptId: null });
    useStreamStore.getState().appendToken('partial answer');
    useStreamStore.getState().cancel();
    renderView();
    expect(screen.getByText('Stopped — partial result kept.')).toBeInTheDocument();
    expect(screen.getByText('partial answer')).toBeInTheDocument();
  });

  it('announces completion (with stats) in the live region', () => {
    useStreamStore.getState().start({ model: 'm', promptId: null });
    useStreamStore.getState().appendToken('done text');
    useStreamStore.getState().complete(stats);
    renderView();
    expect(screen.getByRole('status')).toHaveTextContent('Response complete — 10 tokens.');
    expect(screen.getByText(/10 tokens · 4 tok\/s/)).toBeInTheDocument();
  });

  it('shows the error banner and keeps the partial text on failure', () => {
    useStreamStore.getState().start({ model: 'm', promptId: null });
    useStreamStore.getState().appendToken('half a thought');
    useStreamStore.getState().fail(new OllamaError('timeout', 'Ollama took too long.'));
    renderView();
    expect(screen.getByText('Generation failed')).toBeInTheDocument();
    expect(screen.getByText('Ollama took too long.')).toBeInTheDocument();
    expect(screen.getByText('half a thought')).toBeInTheDocument();
  });

  it('re-pins auto-scroll when a new generation starts after scrolling up', () => {
    useStreamStore.getState().start({ model: 'm', promptId: null });
    useStreamStore.getState().appendToken('first run');
    renderView();

    const textEl = screen.getByText('first run');
    const scroller = textEl.parentElement as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollHeight', { value: 500, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 100, configurable: true });
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);

    act(() => {
      useStreamStore.getState().complete(stats);
      useStreamStore.getState().start({ model: 'm', promptId: null });
      useStreamStore.getState().appendToken('second run');
    });

    expect(scroller.scrollTop).toBe(500);
  });

  it('expands cited sources to reveal excerpt text, copy excerpt, and lazy figure preview', async () => {
    const user = userEvent.setup();
    const copy = vi.fn(() => Promise.resolve());
    const getFigure = vi.fn<KnowledgeBaseClient['getFigure']>(() =>
      Promise.resolve({
        id: 'fig-1',
        source: 'paper.pdf',
        page: 4,
        caption: 'Figure 2: Enzyme kinetics curve',
        description: null,
        mediaType: 'image/png',
        dataBase64: 'iVBORw0KGgo=',
        width: 320,
        height: 200,
      }),
    );
    setServices({
      clipboard: { copy },
      kb: {
        health: vi.fn(),
        listCollections: vi.fn(),
        upsertCollection: vi.fn(),
        deleteCollection: vi.fn(),
        reindexCollection: vi.fn(),
        getFigure,
        pickFolder: vi.fn(),
        query: vi.fn(),
      },
    });

    useStreamStore.getState().start({
      model: 'm',
      promptId: null,
      sources: [
        {
          collectionId: 'refs',
          source: 'paper.pdf',
          locator: { page: 4, paragraph: null },
          text: 'Vmax reached 14.2 umol/min at pH 7.4.',
          score: 0.88,
          figure: { id: 'fig-1', caption: 'Figure 2: Enzyme kinetics curve', described: false },
        },
      ],
    });
    useStreamStore.getState().appendToken('Grounded response.');
    useStreamStore.getState().complete(stats);

    renderView();

    const toggle = screen.getByRole('button', { name: '[1] paper.pdf, p. 4' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Vmax reached 14.2 umol/min at pH 7.4.')).not.toBeInTheDocument();
    expect(getFigure).not.toHaveBeenCalled();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Vmax reached 14.2 umol/min at pH 7.4.')).toBeInTheDocument();

    await waitFor(() => {
      expect(getFigure).toHaveBeenCalledWith('refs', 'fig-1', '', expect.any(AbortSignal));
    });
    const img = await screen.findByRole('img', { name: 'Figure 2: Enzyme kinetics curve' });
    expect(img).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');

    await user.click(screen.getByRole('button', { name: 'Copy excerpt' }));
    expect(copy).toHaveBeenCalledWith('Vmax reached 14.2 umol/min at pH 7.4.');
  });

  it('renders a calm info notice when images were not read because no vision model is selected and clears it on next normal run', () => {
    const notice =
      'Images were not read because no vision model is selected (llama3.1:8b is text-only). Select a vision model in Settings to include figures.';
    useStreamStore.getState().start({
      model: 'llama3.1:8b',
      promptId: null,
      imagesSkippedReason: notice,
    });
    useStreamStore.getState().appendToken('Text-only reply.');
    useStreamStore.getState().complete(stats);

    renderView();

    expect(screen.getByText(notice)).toBeInTheDocument();
    expect(screen.getByText('Text-only reply.')).toBeInTheDocument();

    act(() => {
      useStreamStore.getState().start({ model: 'llama3.1:8b', promptId: null });
      useStreamStore.getState().appendToken('Clean text run.');
      useStreamStore.getState().complete(stats);
    });

    expect(screen.queryByText(notice)).not.toBeInTheDocument();
  });
});
