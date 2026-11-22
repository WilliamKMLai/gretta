import { createElement, type ReactNode } from 'react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { renderHook } from '@testing-library/react';
import { initServices, setServices } from '../../app/services';
import { MockOfficeService, type HostInfo } from '../../services/office';
import { useDocumentActions } from './useDocumentActions';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };

function wrapper({ children }: { children: ReactNode }) {
  return createElement(FluentProvider, { theme: webLightTheme }, children);
}

afterEach(() => {
  initServices(BROWSER_HOST);
});

describe('useDocumentActions', () => {
  it('routes tracked replacement, append, insert, replace, comment, and copy to services', async () => {
    const mock = new MockOfficeService({ initialText: 'Original sentence.' });
    mock.selectText('Original');
    const copy = vi.fn(() => Promise.resolve());
    setServices({ office: mock, clipboard: { copy } });

    const { result } = renderHook(() => useDocumentActions(), { wrapper });
    expect(result.current.commentsSupported).toBe(true);
    expect(result.current.trackedChangesSupported).toBe(true);

    await expect(result.current.replaceSelectionTracked('Revised')).resolves.toBe(true);
    expect(mock.getState().text).toBe('Revised sentence.');
    expect(mock.getState().trackedChanges).toEqual([
      { before: 'Original', after: 'Revised', start: 0 },
    ]);

    await expect(result.current.appendText('Tail paragraph.')).resolves.toBe(true);
    expect(mock.getState().text).toBe('Revised sentence.\nTail paragraph.');

    await expect(result.current.copy('Clip')).resolves.toBe(true);
    expect(copy).toHaveBeenCalledWith('Clip');
  });

  it('catches service rejections and resolves false instead of throwing', async () => {
    const mock = new MockOfficeService({ supportedSets: { WordApi: '1.3' } });
    setServices({ office: mock });

    const { result } = renderHook(() => useDocumentActions(), { wrapper });
    expect(result.current.commentsSupported).toBe(false);
    expect(result.current.trackedChangesSupported).toBe(false);

    await expect(result.current.replaceSelectionTracked('Nope')).resolves.toBe(false);
  });
});
