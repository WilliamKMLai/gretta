import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getServices, initServices, setServices } from '../../../app/services';
import type { HostInfo } from '../../../services/office';
import { useHistoryStore } from '../../history';
import { ResultActionsBar } from './ResultActionsBar';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };

beforeEach(() => {
  useHistoryStore.setState({ records: [], activeRecordId: null });
});

afterEach(() => {
  initServices(BROWSER_HOST);
});

const renderBar = (text: string): void => {
  render(
    <FluentProvider theme={webLightTheme}>
      <ResultActionsBar text={text} record={null} onRefine={() => undefined} refineDisabled />
    </FluentProvider>,
  );
};

describe('ResultActionsBar', () => {
  it('disables every action without a result', () => {
    renderBar('');
    for (const name of ['Copy', 'Replace', 'Insert', 'Export']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });

  it('copies the result through the clipboard service', async () => {
    const user = userEvent.setup();
    const copy = vi.fn(() => Promise.resolve());
    setServices({ clipboard: { copy } });
    renderBar('the result');
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(copy).toHaveBeenCalledWith('the result');
  });

  it('hides Comment and Replace (tracked change) when WordApi 1.4 is unsupported', () => {
    vi.spyOn(getServices().office, 'isApiSupported').mockReturnValue(false);
    renderBar('text');
    expect(screen.queryByRole('button', { name: 'Comment' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Replace (tracked change)' }),
    ).not.toBeInTheDocument();
  });

  it('exposes Replace (tracked change), Append to end of document, and shortcut metadata', async () => {
    const user = userEvent.setup();
    const id = useHistoryStore.getState().addRecord({
      prompt: 'revise',
      response: '## Heading\n**Tracked** prose',
      model: 'llama3',
      outcome: 'completed',
    });
    const record = useHistoryStore.getState().records[0] ?? null;
    const replaceTracked = vi.spyOn(getServices().office, 'replaceSelectionTracked');
    const appendText = vi.spyOn(getServices().office, 'appendText');

    render(
      <FluentProvider theme={webLightTheme}>
        <ResultActionsBar
          text={'## Heading\n**Tracked** prose'}
          record={record}
          onRefine={() => undefined}
          refineDisabled={false}
        />
      </FluentProvider>,
    );

    expect(screen.getByRole('toolbar', { name: 'Result actions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Control+Shift+C Meta+Shift+C',
    );
    expect(screen.getByRole('button', { name: 'Insert' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Control+Shift+I Meta+Shift+I',
    );
    expect(screen.getByRole('button', { name: 'Refine' })).not.toHaveAttribute('title');

    await user.click(screen.getByRole('button', { name: 'Replace (tracked change)' }));
    expect(replaceTracked).toHaveBeenCalledWith('Heading\n\nTracked prose');
    await waitFor(() => {
      expect(useHistoryStore.getState().records.find((r) => r.id === id)?.applied?.kind).toBe(
        'replace',
      );
    });

    await user.click(screen.getByRole('button', { name: 'Append to end of document' }));
    expect(appendText).toHaveBeenCalledWith('Heading\n\nTracked prose');
    await waitFor(() => {
      expect(useHistoryStore.getState().records.find((r) => r.id === id)?.applied?.kind).toBe(
        'append',
      );
    });
  });

  it('exports bare results as Markdown', async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn(() => 'blob:mock');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    renderBar('export me');
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Markdown (.md)' }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('marks a record applied only when the Office action succeeds', async () => {
    const user = userEvent.setup();
    const id = useHistoryStore.getState().addRecord({
      prompt: 'tidy',
      response: '**Clean** prose',
      model: 'llama3',
      outcome: 'completed',
    });
    const record = useHistoryStore.getState().records[0] ?? null;
    const replaceSelection = vi
      .spyOn(getServices().office, 'replaceSelection')
      .mockRejectedValueOnce(new Error('Word busy'))
      .mockResolvedValueOnce(undefined);

    render(
      <FluentProvider theme={webLightTheme}>
        <ResultActionsBar
          text="**Clean** prose"
          record={record}
          onRefine={() => undefined}
          refineDisabled
        />
      </FluentProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(replaceSelection).toHaveBeenCalledWith('Clean prose');
    expect(useHistoryStore.getState().records.find((r) => r.id === id)?.applied).toBeUndefined();

    await user.click(screen.getByRole('button', { name: 'Replace' }));
    await waitFor(() => {
      expect(useHistoryStore.getState().records.find((r) => r.id === id)?.applied?.kind).toBe(
        'replace',
      );
    });
  });
});

describe('compact pane (ADR-027)', () => {
  it('keeps Copy and Insert inline and moves the rest behind More', async () => {
    const user = userEvent.setup();
    const appendText = vi.spyOn(getServices().office, 'appendText');
    render(
      <FluentProvider theme={webLightTheme}>
        <ResultActionsBar
          text="result"
          record={null}
          onRefine={() => undefined}
          refineDisabled={false}
          compact
        />
      </FluentProvider>,
    );
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Insert' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More' })).toBeInTheDocument();
    // Replace/Refine/Export are still reachable, just not competing for space.
    expect(screen.queryByRole('button', { name: 'Replace' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(
      await screen.findByRole('menuitem', { name: 'Replace (tracked change)' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Append to end of document' }));
    expect(appendText).toHaveBeenCalledWith('result');
  });

  it('shows every action inline when there is room', () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <ResultActionsBar
          text="result"
          record={null}
          onRefine={() => undefined}
          refineDisabled={false}
        />
      </FluentProvider>,
    );
    expect(screen.getByRole('button', { name: 'Replace' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
  });
});
