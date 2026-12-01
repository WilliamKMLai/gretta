import type { HttpTransport } from './client.types';
import { answersOpaquePing, classifyFetchFailure } from './diagnostics';

const BASE = 'http://127.0.0.1:11434';

describe('answersOpaquePing', () => {
  it('returns true when a no-cors GET resolves', async () => {
    const transport: HttpTransport = vi.fn(() => Promise.resolve(new Response(null)));
    await expect(answersOpaquePing(BASE, transport)).resolves.toBe(true);
    expect(transport).toHaveBeenCalledWith(
      BASE,
      expect.objectContaining({ method: 'GET', mode: 'no-cors' }),
    );
  });

  it('returns false when the no-cors GET rejects', async () => {
    const transport: HttpTransport = () => Promise.reject(new TypeError('fetch failed'));
    await expect(answersOpaquePing(BASE, transport)).resolves.toBe(false);
  });

  it('short-circuits without probing when the caller signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const transport: HttpTransport = vi.fn(() => Promise.resolve(new Response(null)));

    await expect(answersOpaquePing(BASE, transport, controller.signal)).resolves.toBe(false);
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('classifyFetchFailure', () => {
  it('reports offline when nothing answers even the opaque ping', async () => {
    const transport: HttpTransport = () => Promise.reject(new TypeError('fetch failed'));
    await expect(classifyFetchFailure(BASE, transport)).resolves.toBe('offline');
  });

  it('reports cors-or-mixed-content when the opaque ping answers', async () => {
    const transport: HttpTransport = (_url, init) =>
      init.mode === 'no-cors'
        ? Promise.resolve(new Response(null))
        : Promise.reject(new TypeError('blocked'));

    await expect(classifyFetchFailure(BASE, transport)).resolves.toBe('cors-or-mixed-content');
  });
});
