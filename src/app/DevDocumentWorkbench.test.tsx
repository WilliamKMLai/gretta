import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { initServices, setServices } from './services';
import { MockOfficeService, type HostInfo } from '../services/office';
import { OfficeError } from '../types/errors';
import {
  DevDocumentWorkbench,
  DevHostApp,
  SCIENTIFIC_ABSTRACT_SELECTION,
} from './DevDocumentWorkbench';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };

afterEach(() => {
  initServices(BROWSER_HOST);
});

describe('DevDocumentWorkbench', () => {
  it('syncs textarea edits and selection offsets to MockOfficeService', async () => {
    const mock = new MockOfficeService({ initialText: 'Alpha beta gamma.' });
    render(<DevDocumentWorkbench mock={mock} defaultOpen />);

    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Mock document' });
    expect(textarea.value).toBe('Alpha beta gamma.');

    textarea.setSelectionRange(6, 10);
    fireEvent.select(textarea);
    await expect(mock.getSelection()).resolves.toEqual({ text: 'beta', isEmpty: false });
    expect(screen.getByText(/Selection: 6–10 \(4 chars\)/)).toBeInTheDocument();
  });

  it('exercises abstract, PNG, WMF, hostInfo.available, failNextOperation, and live inspectors', async () => {
    const user = userEvent.setup();
    const mock = new MockOfficeService({
      initialText: 'Seed text',
      hostInfo: { available: false, host: 'unknown', platform: 'unknown' },
    });
    render(<DevDocumentWorkbench mock={mock} defaultOpen />);

    await user.click(screen.getByRole('button', { name: 'Load scientific abstract' }));
    await expect(mock.getSelection()).resolves.toEqual({
      text: SCIENTIFIC_ABSTRACT_SELECTION,
      isEmpty: false,
    });

    await user.click(screen.getByRole('button', { name: 'Seed PNG figure' }));
    expect((await mock.getSelectedImages()).images).toHaveLength(1);
    expect(screen.getByRole('checkbox', { name: 'Word host available' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Seed WMF metafile' }));
    expect((await mock.getSelectedImages()).undecodable).toEqual(['image/x-wmf']);

    await user.click(screen.getByRole('button', { name: 'Fail next Office call' }));
    expect(
      screen.getByRole('button', { name: 'Fail next Office call (armed)' }),
    ).toBeInTheDocument();

    await act(async () => {
      await expect(mock.getDocument()).rejects.toBeInstanceOf(OfficeError);
      await mock.replaceSelectionTracked('Updated claim sentence.');
      await mock.createComment('Verify donor n=6.');
      await mock.setDocumentSetting('kb:collections', '["oncology"]');
    });

    expect(screen.getByRole('region', { name: 'Tracked changes inspector' })).toHaveTextContent(
      'Updated claim sentence.',
    );
    expect(screen.getByRole('region', { name: 'Comments inspector' })).toHaveTextContent(
      'Verify donor n=6.',
    );
    expect(screen.getByRole('region', { name: 'Document settings inspector' })).toHaveTextContent(
      'kb:collections',
    );

    await user.click(screen.getByRole('button', { name: 'Collapse mock doc' }));
    expect(screen.getByRole('button', { name: 'Open mock doc' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('keeps DevHostApp hostInfo synchronized when Word host availability is toggled', async () => {
    const user = userEvent.setup();
    const mock = new MockOfficeService({
      initialText: 'Draft text',
      hostInfo: BROWSER_HOST,
    });
    setServices({ office: mock });

    render(
      <div>
        <DevDocumentWorkbench mock={mock} defaultOpen />
        <DevHostApp mock={mock} />
      </div>,
    );

    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText(/browser dev mode/i)).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Word host available' }));
    expect(screen.getByText(/running in word/i)).toBeInTheDocument();
  });

  it('collapses selection on figure presets and clears figures when selecting prose', async () => {
    const user = userEvent.setup();
    const mock = new MockOfficeService({ initialText: 'Alpha beta gamma.' });
    render(<DevDocumentWorkbench mock={mock} defaultOpen />);

    await user.click(screen.getByRole('button', { name: 'Seed PNG figure' }));
    expect((await mock.getSelectedImages()).images).toHaveLength(1);
    expect(await mock.getSelection()).toEqual({ text: '', isEmpty: true });

    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Mock document' });
    textarea.focus();
    textarea.setSelectionRange(0, 5);
    fireEvent.select(textarea);
    expect((await mock.getSelectedImages()).images).toEqual([]);
    expect(await mock.getSelection()).toEqual({ text: 'Alpha', isEmpty: false });

    await user.click(screen.getByRole('button', { name: 'Seed PNG figure' }));
    expect((await mock.getSelectedImages()).images).toHaveLength(1);
    expect(await mock.getSelection()).toEqual({ text: '', isEmpty: true });
  });
});
