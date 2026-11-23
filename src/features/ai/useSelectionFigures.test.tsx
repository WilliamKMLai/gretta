/**
 * Live `onSelectionChanged` figure registration (ADR-035 second amendment).
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setServices } from '../../app/services';
import { MockOfficeService } from '../../services/office';
import { useAttachmentsStore } from './attachments.store';
import { useStreamStore } from './stream.store';
import { SELECTION_DEBOUNCE_MS, useSelectionFigures } from './useSelectionFigures';

const PNG_1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

beforeEach(() => {
  vi.useFakeTimers();
  useAttachmentsStore.getState().clear();
  useStreamStore.getState().reset();

  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 48, height: 48, close: vi.fn() })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    `data:image/png;base64,${PNG_1}`,
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useSelectionFigures', () => {
  it('stages selected figures on mount, debounces selection changes, and preserves user attachments when clicking plain text', async () => {
    const mock = new MockOfficeService({ initialText: 'Plain paragraph text.' });
    mock.setSelectedImages({
      images: [{ name: '/word/media/figure1.png', mediaType: 'image/png', dataBase64: PNG_1 }],
      undecodable: [],
    });
    setServices({ office: mock });

    // Pre-stage a user-uploaded attachment that must survive selection changes.
    useAttachmentsStore.getState().add([
      {
        id: 'user-1',
        name: 'uploaded.png',
        dataBase64: 'VVNFUkJZVEVT',
        width: 32,
        height: 32,
        bytes: 9,
        source: 'user',
      },
    ]);

    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => {
        useSelectionFigures(enabled);
      },
      { initialProps: { enabled: true } },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(useAttachmentsStore.getState().images.map((i) => [i.name, i.source])).toEqual([
      ['uploaded.png', 'user'],
      ['Figure 1', 'selection'],
    ]);

    // Clicking plain text clears 'selection' images after debounce while keeping 'user' images.
    act(() => {
      mock.setSelectedImages({ images: [], undecodable: [] });
      mock.selectText('Plain paragraph');
    });
    // Before 200ms debounce expires, nothing has re-scanned yet.
    expect(useAttachmentsStore.getState().images).toHaveLength(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SELECTION_DEBOUNCE_MS);
    });
    expect(useAttachmentsStore.getState().images.map((i) => i.name)).toEqual(['uploaded.png']);

    // Re-selecting a figure stages it again; disabling Context: Selection clears selection images.
    act(() => {
      mock.setSelection(0, 0);
      mock.setSelectedImages({
        images: [{ name: '/word/media/figure1.png', mediaType: 'image/png', dataBase64: PNG_1 }],
        undecodable: [],
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SELECTION_DEBOUNCE_MS);
    });
    expect(useAttachmentsStore.getState().images).toHaveLength(2);

    rerender({ enabled: false });
    expect(useAttachmentsStore.getState().images.map((i) => i.name)).toEqual(['uploaded.png']);
  });

  it('respects manual × dismiss until onSelectionChanged fires on a new selection', async () => {
    const mock = new MockOfficeService({ initialText: 'Caption' });
    mock.setSelectedImages({
      images: [{ name: 'Figure 1', mediaType: 'image/png', dataBase64: PNG_1 }],
      undecodable: [],
    });
    setServices({ office: mock });

    renderHook(() => {
      useSelectionFigures(true);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const stagedId = useAttachmentsStore.getState().images[0]?.id ?? '';
    expect(stagedId).not.toBe('');

    act(() => {
      useAttachmentsStore.getState().remove(stagedId);
    });
    expect(useAttachmentsStore.getState().images).toEqual([]);

    // Once the user changes selection in Word, the dismissal resets.
    act(() => {
      mock.setSelectedImages({
        images: [{ name: 'Figure 1', mediaType: 'image/png', dataBase64: PNG_1 }],
        undecodable: [],
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SELECTION_DEBOUNCE_MS);
    });
    expect(useAttachmentsStore.getState().images).toHaveLength(1);
  });
});
