/**
 * Etiquette tests (DECISIONS.md ADR-028). The bias under test is "start slow,
 * speed up on evidence" — a client that starts fast and backs off after a 429
 * has already been impolite.
 */
import { describe, expect, it, vi } from 'vitest';
import { LiteratureError } from '../../types/errors';
import {
  FALLBACK_INTERVAL_MS,
  MAX_BACKOFF_MS,
  abortableSleep,
  backoffMs,
  chunk,
  createPacedRequester,
  minIntervalMs,
  parseRateLimit,
  withContact,
} from './etiquette';

const headers = (entries: Record<string, string>): Headers => new Headers(entries);

describe('chunk', () => {
  it('splits items into fixed-size batches and preserves a partial tail', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });
});

describe('parseRateLimit', () => {
  it('reads the advertised limit and interval', () => {
    expect(
      parseRateLimit(headers({ 'X-Rate-Limit-Limit': '50', 'X-Rate-Limit-Interval': '1s' })),
    ).toEqual({ limit: 50, intervalSeconds: 1 });
  });

  it('returns null when the headers are absent', () => {
    expect(parseRateLimit(headers({}))).toBeNull();
  });

  it('returns null on nonsense rather than trusting it', () => {
    expect(
      parseRateLimit(headers({ 'X-Rate-Limit-Limit': '0', 'X-Rate-Limit-Interval': '1s' })),
    ).toBeNull();
    expect(
      parseRateLimit(headers({ 'X-Rate-Limit-Limit': 'many', 'X-Rate-Limit-Interval': '1s' })),
    ).toBeNull();
  });
});

describe('minIntervalMs', () => {
  it('falls back to the conservative pace before any limit is known', () => {
    expect(minIntervalMs(null)).toBe(FALLBACK_INTERVAL_MS);
  });

  it('spaces requests across the advertised interval rather than bursting', () => {
    expect(minIntervalMs({ limit: 50, intervalSeconds: 1 })).toBe(20);
  });

  it('speeds up when the server advertises a generous limit', () => {
    expect(minIntervalMs({ limit: 1000, intervalSeconds: 1 })).toBeLessThan(FALLBACK_INTERVAL_MS);
  });
});

describe('backoffMs', () => {
  it('obeys an explicit Retry-After', () => {
    expect(backoffMs(0, '5')).toBe(5_000);
  });

  it('doubles per attempt when the server says nothing', () => {
    expect(backoffMs(0, null)).toBe(1_000);
    expect(backoffMs(1, null)).toBe(2_000);
    expect(backoffMs(2, null)).toBe(4_000);
  });

  it('caps so a wedged source cannot stall a search indefinitely', () => {
    expect(backoffMs(20, null)).toBe(MAX_BACKOFF_MS);
    expect(backoffMs(0, '99999')).toBe(MAX_BACKOFF_MS);
  });

  it('ignores an unparseable Retry-After instead of waiting forever', () => {
    expect(backoffMs(0, 'soon')).toBe(1_000);
  });
});

describe('withContact', () => {
  it('leaves the URL untouched when no address is configured', () => {
    expect(withContact('https://api.crossref.org/works?rows=5', null)).toBe(
      'https://api.crossref.org/works?rows=5',
    );
  });

  it('appends to an existing query string', () => {
    expect(withContact('https://api.crossref.org/works?rows=5', 'sci@example.org')).toBe(
      'https://api.crossref.org/works?rows=5&mailto=sci%40example.org',
    );
  });

  it('starts a query string when there is none', () => {
    expect(withContact('https://api.crossref.org/works', 'sci@example.org')).toContain('?mailto=');
  });
});

describe('abortableSleep', () => {
  it('resolves immediately for a non-positive delay', async () => {
    await expect(abortableSleep(0)).resolves.toBeUndefined();
    await expect(abortableSleep(-10)).resolves.toBeUndefined();
  });

  it('resolves once the delay elapses when not aborted', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const pending = abortableSleep(50, controller.signal);
      await vi.advanceTimersByTimeAsync(50);
      await expect(pending).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects immediately when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(abortableSleep(5_000, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('interrupts an in-flight backoff as soon as the signal aborts', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const pending = abortableSleep(30_000, controller.signal);
      const expectation = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      controller.abort();
      await expectation;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('createPacedRequester', () => {
  it('learns server-advertised pacing, retries 5xx, and surfaces custom 429 copy', async () => {
    let call = 0;
    const transport = vi.fn(() => {
      call += 1;
      if (call === 1) {
        return Promise.resolve(
          new Response('', {
            status: 503,
            headers: {
              'Retry-After': '0',
              'X-Rate-Limit-Limit': '1000',
              'X-Rate-Limit-Interval': '1s',
            },
          }),
        );
      }
      return Promise.resolve(
        new Response('{"ok":true}', {
          status: 200,
          headers: {
            'X-Rate-Limit-Limit': '1000',
            'X-Rate-Limit-Interval': '1s',
          },
        }),
      );
    });

    const request = createPacedRequester<unknown>({
      source: 'openalex',
      label: 'OpenAlex',
      headers: { Accept: 'application/json' },
      parseResponse: (res) => res.json() as Promise<unknown>,
      transport,
      initialPacingMs: 0,
    });

    await expect(request('https://api.openalex.org/works')).resolves.toEqual({ ok: true });
    expect(transport).toHaveBeenCalledTimes(2);

    const throttled = createPacedRequester<unknown>({
      source: 'openalex',
      label: 'OpenAlex',
      parseResponse: (res) => res.json() as Promise<unknown>,
      rateLimitedMessage: 'Custom 429 guidance.',
      transport: () =>
        Promise.resolve(new Response('', { status: 429, headers: { 'Retry-After': '0' } })),
      initialPacingMs: 0,
    });

    await expect(throttled('https://api.openalex.org/works')).rejects.toEqual(
      expect.objectContaining({
        kind: 'rate-limited',
        source: 'openalex',
        message: 'Custom 429 guidance.',
      }),
    );
  });

  it('normalizes transport failures to offline while letting caller aborts pass through', async () => {
    const offline = createPacedRequester<string>({
      source: 'pubmed',
      label: 'PubMed',
      parseResponse: (res) => res.text(),
      transport: () => Promise.reject(new TypeError('network down')),
      initialPacingMs: 0,
    });

    await expect(offline('https://example.org')).rejects.toBeInstanceOf(LiteratureError);

    const controller = new AbortController();
    controller.abort();
    await expect(offline('https://example.org', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
