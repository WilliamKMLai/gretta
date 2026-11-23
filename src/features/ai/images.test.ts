/**
 * Image preparation & WebKit decode fallback (ADR-034, ADR-035 second amendment).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_IMAGE_EDGE_PX,
  MAX_SOURCE_BYTES,
  base64ToBlob,
  prepareImage,
  scaleToFit,
  stripDataUrlPrefix,
} from './images';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('scaleToFit', () => {
  it('leaves an image that already fits completely alone', () => {
    expect(scaleToFit(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it('does not upscale a small image to the ceiling', () => {
    expect(scaleToFit(64, 64)).toEqual({ width: 64, height: 64 });
  });

  it('caps the long edge and preserves the aspect ratio', () => {
    const { width, height } = scaleToFit(4000, 2000);
    expect(width).toBe(MAX_IMAGE_EDGE_PX);
    expect(height).toBe(MAX_IMAGE_EDGE_PX / 2);
  });

  it('caps the long edge when the image is portrait', () => {
    const { width, height } = scaleToFit(1000, 5000);
    expect(height).toBe(MAX_IMAGE_EDGE_PX);
    expect(width).toBe(280);
  });

  it('never rounds a degenerate edge down to zero', () => {
    // A 4000x1 banner is odd but not an error; a zero-width canvas is.
    const { width, height } = scaleToFit(4000, 1);
    expect(width).toBe(MAX_IMAGE_EDGE_PX);
    expect(height).toBe(1);
  });

  it('treats an image exactly at the ceiling as fitting', () => {
    const square = scaleToFit(MAX_IMAGE_EDGE_PX, MAX_IMAGE_EDGE_PX);
    expect(square).toEqual({ width: MAX_IMAGE_EDGE_PX, height: MAX_IMAGE_EDGE_PX });
  });
});

describe('stripDataUrlPrefix & base64ToBlob', () => {
  it('removes a data-URI prefix, because Ollama wants raw base64', () => {
    expect(stripDataUrlPrefix('data:image/png;base64,AAAB')).toBe('AAAB');
  });

  it('leaves bare base64 untouched', () => {
    expect(stripDataUrlPrefix('AAAB')).toBe('AAAB');
  });

  it('does not cut at a comma in a payload that is not a data URI', () => {
    expect(stripDataUrlPrefix('AA,AB')).toBe('AA,AB');
  });

  it('converts valid base64 into a typed Blob and returns null on malformed base64', () => {
    const blob = base64ToBlob('AAEC', 'image/tiff');
    expect(blob).not.toBeNull();
    expect(blob?.type).toBe('image/tiff');
    expect(blob?.size).toBe(3);
    expect(base64ToBlob('%%%not-base64%%%', 'image/png')).toBeNull();
  });
});

describe('prepareImage', () => {
  function mockCanvasEncoding(dataUrl = 'data:image/png;base64,iVBORw0KGgo=') {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(dataUrl);
    return { drawImage };
  }

  it('rejects oversized blobs and non-image MIME types up front', async () => {
    const huge = { size: MAX_SOURCE_BYTES + 1, type: 'image/png' } as Blob;
    await expect(prepareImage(huge, 'giant.png')).resolves.toEqual({
      ok: false,
      reason: 'giant.png is too large to send (over 40 MB).',
    });

    const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
    await expect(prepareImage(pdf, 'paper.pdf')).resolves.toEqual({
      ok: false,
      reason: 'paper.pdf is not an image.',
    });
  });

  it('decodes via createImageBitmap when supported and closes the bitmap', async () => {
    const close = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 2800, height: 1400, close })),
    );
    const { drawImage } = mockCanvasEncoding('data:image/png;base64,QUFBQg==');

    const result = await prepareImage(new Blob(['png'], { type: 'image/png' }), 'plot.png');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.image.width).toBe(1400);
    expect(result.image.height).toBe(700);
    expect(result.image.dataBase64).toBe('QUFBQg==');
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1400, 700);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('falls back to HTMLImageElement + createObjectURL when createImageBitmap throws (SVG/TIFF) and revokes URL in finally', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject(new DOMException('Unsupported format', 'InvalidStateError'))),
    );
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-svg');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const { drawImage } = mockCanvasEncoding('data:image/png;base64,U1ZHQklUTUFQ');

    class FakeImage {
      naturalWidth = 0;
      naturalHeight = 0;
      width = 0;
      height = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          this.onload?.();
        });
      }
    }
    vi.stubGlobal('Image', FakeImage);

    const svgBlob = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], {
      type: 'image/svg+xml',
    });
    const result = await prepareImage(svgBlob, 'vector.svg');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Zero intrinsic SVG dimensions fall back to 800x800.
    expect(result.image.width).toBe(800);
    expect(result.image.height).toBe(800);
    expect(result.image.dataBase64).toBe('U1ZHQklUTUFQ');
    expect(createObjectURL).toHaveBeenCalledWith(svgBlob);
    expect(drawImage).toHaveBeenCalledWith(expect.any(FakeImage), 0, 0, 800, 800);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-svg');
  });

  it('revokes the object URL in finally and returns ok: false when HTMLImageElement also fails', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject(new Error('nope'))),
    );
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:broken-tiff');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    class BrokenImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          this.onerror?.();
        });
      }
    }
    vi.stubGlobal('Image', BrokenImage);

    const result = await prepareImage(new Blob(['corrupt'], { type: 'image/tiff' }), 'panel.tiff');
    expect(result).toEqual({ ok: false, reason: 'panel.tiff could not be read as an image.' });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:broken-tiff');
  });

  it('catches encodeToPng exceptions on ImageBitmap and returns ok: false without throwing', async () => {
    const close = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 400, height: 300, close })),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => {
      throw new DOMException('Tainted canvas may not be exported.', 'SecurityError');
    });

    const result = await prepareImage(new Blob(['png'], { type: 'image/png' }), 'tainted.png');
    expect(result).toEqual({ ok: false, reason: 'tainted.png could not be encoded.' });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('catches drawImage exceptions even if bitmap.close() also throws', async () => {
    const close = vi.fn(() => {
      throw new Error('Detached bitmap');
    });
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 0, height: 0, close })),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(() => {
        throw new DOMException('Invalid image state', 'InvalidStateError');
      }),
    } as unknown as CanvasRenderingContext2D);

    const result = await prepareImage(new Blob(['png'], { type: 'image/png' }), 'broken.png');
    expect(result).toEqual({ ok: false, reason: 'broken.png could not be encoded.' });
    expect(close).toHaveBeenCalledTimes(1);
  });
});
