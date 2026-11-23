/**
 * Automatic & explicit figure attachment paths (ADR-035 & second amendment).
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setServices } from '../../app/services';
import { MockOfficeService, type OfficeService } from '../../services/office';
import { useAttachmentsStore } from './attachments.store';
import { MAX_SELECTION_OOXML_CHARS, useImageAttach } from './useImageAttach';

const toastSpies = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../../components/toaster', () => ({
  APP_TOASTER_ID: 'test-toaster',
  useAppToasts: () => toastSpies,
}));

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

beforeEach(() => {
  useAttachmentsStore.getState().clear();
  toastSpies.success.mockClear();
  toastSpies.error.mockClear();
  toastSpies.info.mockClear();

  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 64, height: 64, close: vi.fn() })),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    `data:image/png;base64,${PNG_B64}`,
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useImageAttach — attachSelectionFigures', () => {
  it('uses the fast inline-picture read without calling getSelectedImages when inline pictures exist', async () => {
    const getSelectedInlinePictures = vi.fn(() =>
      Promise.resolve([{ name: 'Figure 1', mediaType: 'image/png', dataBase64: PNG_B64 }]),
    );
    const getSelectedImages = vi.fn();
    setServices({
      office: {
        getSelectedInlinePictures,
        getSelectedImages,
        getSelection: vi.fn(() => Promise.resolve({ text: '', isEmpty: true })),
      } as unknown as OfficeService,
    });

    const { result } = renderHook(() => useImageAttach());
    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.attachSelectionFigures();
    });

    expect(outcome).toBe('attached');
    expect(getSelectedInlinePictures).toHaveBeenCalledTimes(1);
    expect(getSelectedImages).not.toHaveBeenCalled();
    expect(useAttachmentsStore.getState().images).toHaveLength(1);
    expect(useAttachmentsStore.getState().images[0]?.source).toBe('selection');
  });

  it('falls back to getSelectedImages (OOXML) for floating <wp:anchor> figures when text.length <= 4,000', async () => {
    const mock = new MockOfficeService({ initialText: 'Figure 2 caption.' });
    mock.selectText('Figure 2 caption.');
    mock.setSelectedImages(
      {
        images: [{ name: '/word/media/image2.png', mediaType: 'image/png', dataBase64: PNG_B64 }],
        undecodable: [],
      },
      { floatingOnly: true },
    );
    setServices({ office: mock });

    const { result } = renderHook(() => useImageAttach());
    await act(async () => {
      const outcome = await result.current.attachSelectionFigures();
      expect(outcome).toBe('attached');
    });

    expect(useAttachmentsStore.getState().images).toHaveLength(1);
    expect(useAttachmentsStore.getState().images[0]?.name).toBe('Figure 1');
  });

  it('skips getSelectedImages (OOXML) when selection text exceeds 4,000 characters', async () => {
    const longProse = 'a'.repeat(MAX_SELECTION_OOXML_CHARS + 1);
    const getSelectedImages = vi.fn();
    setServices({
      office: {
        getSelectedInlinePictures: vi.fn(() => Promise.resolve([])),
        getSelection: vi.fn(() => Promise.resolve({ text: longProse, isEmpty: false })),
        getSelectedImages,
      } as unknown as OfficeService,
    });

    const { result } = renderHook(() => useImageAttach());
    await act(async () => {
      const outcome = await result.current.attachSelectionFigures();
      expect(outcome).toBe('none');
    });

    expect(getSelectedImages).not.toHaveBeenCalled();
    expect(useAttachmentsStore.getState().images).toEqual([]);
  });

  it('surfaces the paste workaround toast when a figure-only selection holds an EMF/WMF metafile', async () => {
    const mock = new MockOfficeService({ initialText: '\u0001' });
    mock.setSelection(0, 1);
    mock.setSelectedImages({ images: [], undecodable: ['image/x-wmf'] });
    setServices({ office: mock });

    const { result } = renderHook(() => useImageAttach());
    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.attachSelectionFigures();
    });

    expect(outcome).toBe('undecodable');
    expect(toastSpies.info).toHaveBeenCalledWith(
      expect.stringMatching(/metafile.*paste it into the prompt box/i),
    );
    expect(useAttachmentsStore.getState().images).toEqual([]);
  });

  it('falls through to OOXML when inlinePictures returns undecodable WMF/SVG bytes so metafiles and OOXML raster twins still work', async () => {
    // Reject the first decode attempt (inline WMF bytes) while succeeding on OOXML's PNG fallback.
    let call = 0;
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => {
        call += 1;
        if (call === 1) return Promise.reject(new Error('WMF/SVG inline bytes rejected'));
        return Promise.resolve({ width: 64, height: 64, close: vi.fn() });
      }),
    );
    class RejectingImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) {
        queueMicrotask(() => {
          this.onerror?.();
        });
      }
    }
    vi.stubGlobal('Image', RejectingImage);

    const getSelectedInlinePictures = vi.fn(() =>
      Promise.resolve([{ name: 'Figure 1', mediaType: 'image/png', dataBase64: PNG_B64 }]),
    );
    const getSelectedImages = vi.fn(() =>
      Promise.resolve({
        images: [{ name: '/word/media/image1.png', mediaType: 'image/png', dataBase64: PNG_B64 }],
        undecodable: [],
      }),
    );
    setServices({
      office: {
        getSelectedInlinePictures,
        getSelection: vi.fn(() => Promise.resolve({ text: '\u0001', isEmpty: true })),
        getSelectedImages,
      } as unknown as OfficeService,
    });

    const { result } = renderHook(() => useImageAttach());
    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.attachSelectionFigures();
    });

    expect(outcome).toBe('attached');
    expect(getSelectedInlinePictures).toHaveBeenCalledTimes(1);
    expect(getSelectedImages).toHaveBeenCalledTimes(1);
    expect(useAttachmentsStore.getState().images).toHaveLength(1);

    // Also verify an inline WMF chart (where inline decode fails AND OOXML reports undecodable) surfaces the metafile toast.
    useAttachmentsStore.getState().clear();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject(new Error('WMF bytes'))),
    );
    setServices({
      office: {
        getSelectedInlinePictures: vi.fn(() =>
          Promise.resolve([
            { name: 'Figure 1', mediaType: 'image/png', dataBase64: 'V01GQllURVM=' },
          ]),
        ),
        getSelection: vi.fn(() => Promise.resolve({ text: '\u0001', isEmpty: true })),
        getSelectedImages: vi.fn(() =>
          Promise.resolve({ images: [], undecodable: ['image/x-wmf'] }),
        ),
      } as unknown as OfficeService,
    });

    let wmfOutcome: string | undefined;
    await act(async () => {
      wmfOutcome = await result.current.attachSelectionFigures();
    });
    expect(wmfOutcome).toBe('undecodable');
    expect(toastSpies.info).toHaveBeenCalledWith(
      expect.stringMatching(/metafile.*paste it into the prompt box/i),
    );
  });
});
