/**
 * Request etiquette and shared paced HTTP transport for third-party scholarly
 * APIs (DECISIONS.md ADR-028).
 *
 * ADR-028 deliberately records no rate-limit numbers, on the grounds that a
 * figure copied from memory into a decision document acquires authority it has
 * not earned. It turns out not to need any: Crossref advertises the limit in
 * force on every response, in `X-Rate-Limit-Limit` and `X-Rate-Limit-Interval`,
 * and revised those limits in December 2025 — so a hardcoded constant would
 * already be stale. Reading the advertised value is both more polite and less
 * work than tracking a published number.
 *
 * The fallback pace applies only until a first response has been seen, and is
 * deliberately slower than any published limit: a client that starts cautious
 * and speeds up on evidence cannot get a user blocked, whereas one that starts
 * fast and slows down on a 429 already has.
 */
import { LiteratureError } from '../../types/errors';
import type { HttpTransport } from './client.types';

/** Conservative pace before any server-advertised limit has been observed. */
export const FALLBACK_INTERVAL_MS = 1_000;

/** Ceiling on backoff, so a wedged source cannot stall a search indefinitely. */
export const MAX_BACKOFF_MS = 30_000;

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;

const defaultTransport: HttpTransport = (url, init) => fetch(url, init);

export interface RateLimit {
  /** Requests permitted per interval. */
  limit: number;
  /** Interval length in seconds; Crossref always expresses this in seconds. */
  intervalSeconds: number;
}

/** Splits `items` into contiguous slices of at most `size` elements. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

/**
 * Reads the advertised limit from a response. Returns null when the headers are
 * absent or unusable, which is not an error — most sources do not advertise,
 * and the caller falls back to the conservative pace.
 */
export function parseRateLimit(headers: Headers): RateLimit | null {
  const rawLimit = headers.get('X-Rate-Limit-Limit');
  const rawInterval = headers.get('X-Rate-Limit-Interval');
  if (rawLimit === null || rawInterval === null) return null;

  const limit = Number.parseInt(rawLimit, 10);
  // The interval may arrive as a bare number or suffixed, e.g. "1s".
  const intervalSeconds = Number.parseInt(rawInterval, 10);
  if (!Number.isFinite(limit) || !Number.isFinite(intervalSeconds)) return null;
  if (limit <= 0 || intervalSeconds <= 0) return null;

  return { limit, intervalSeconds };
}

/**
 * Minimum spacing between requests implied by an advertised limit. GRETTA
 * deliberately uses the *full* interval per request rather than the permitted
 * burst: a pane doing a handful of lookups per search has no need of headroom
 * that exists for bulk consumers, and leaving it unused costs a user nothing
 * perceptible.
 */
export function minIntervalMs(rateLimit: RateLimit | null): number {
  if (rateLimit === null) return FALLBACK_INTERVAL_MS;
  return Math.ceil((rateLimit.intervalSeconds * 1_000) / rateLimit.limit);
}

/**
 * How long to wait before retrying. An explicit `Retry-After` is obeyed —
 * the server has said what it wants and guessing differently is impolite —
 * and otherwise the delay doubles per attempt from a one-second base.
 */
export function backoffMs(attempt: number, retryAfterHeader: string | null): number {
  if (retryAfterHeader !== null) {
    const seconds = Number.parseInt(retryAfterHeader, 10);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1_000, MAX_BACKOFF_MS);
    }
  }
  const exponential = 1_000 * 2 ** Math.max(0, attempt);
  return Math.min(exponential, MAX_BACKOFF_MS);
}

function toAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException('The operation was aborted.', 'AbortError');
}

/** Throws immediately when `signal` has already aborted. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw toAbortError(signal);
  }
}

/**
 * Pauses for `ms` milliseconds unless `signal` aborts first.
 *
 * Pacing (~1 s) and `429`/`5xx` `Retry-After` backoffs (up to 30 s) must yield
 * immediately when a search is cancelled or superseded; an uninterruptible
 * `setTimeout` leaves cancelled runs hanging and firing requests after abort.
 */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) {
    return Promise.reject(toAbortError(signal));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal === undefined) {
      setTimeout(resolve, ms);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(toAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Appends the polite-pool `mailto` when one is configured. Returns the URL
 * unchanged otherwise — an absent address must degrade to the public pool, not
 * to a placeholder address, which would misdirect any contact attempt.
 */
export function withContact(url: string, contactEmail: string | null): string {
  const trimmed = contactEmail?.trim() ?? '';
  if (trimmed === '') return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}mailto=${encodeURIComponent(trimmed)}`;
}

export interface PacedRequesterOptions<T> {
  /** Machine source id (`'crossref' | 'openalex' | 'pubmed'`). */
  source: string;
  /** Human-readable source label used in `LiteratureError` messages. */
  label: string;
  /** Body decoder (`response.json()` or `response.text()`). */
  parseResponse: (response: Response) => Promise<T>;
  /** Custom `invalid-response` message when `parseResponse` rejects. */
  invalidResponseMessage?: string;
  /** Custom final-attempt 429 message (e.g. OpenAlex missing API key). */
  rateLimitedMessage?: string | undefined;
  /** Request headers; omitted entirely when undefined so simple GETs stay preflight-free. */
  headers?: Record<string, string>;
  transport?: HttpTransport | undefined;
  timeoutMs?: number | undefined;
  initialPacingMs?: number | undefined;
}

/**
 * Builds a stateful GET requester that enforces per-client request spacing,
 * adapts to `X-Rate-Limit-*` headers, retries `429`/`5xx` with `Retry-After` or
 * exponential backoff, honours caller `AbortSignal` cancellation during sleeps
 * and in-flight fetches, and normalizes failures into `LiteratureError`.
 */
export function createPacedRequester<T>(
  options: PacedRequesterOptions<T>,
): (url: string, signal?: AbortSignal) => Promise<T> {
  const transport = options.transport ?? defaultTransport;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fallbackPacingMs = options.initialPacingMs ?? minIntervalMs(null);
  let pacingMs = fallbackPacingMs;
  let lastRequestAt = 0;

  return async function request(url: string, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      throwIfAborted(signal);
      const elapsed = Date.now() - lastRequestAt;
      if (elapsed < pacingMs) await abortableSleep(pacingMs - elapsed, signal);

      const controller = new AbortController();
      const onAbort = (): void => {
        controller.abort();
      };
      if (signal !== undefined) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      const timer = setTimeout(onAbort, timeoutMs);

      let response: Response;
      try {
        response = await transport(url, {
          method: 'GET',
          ...(options.headers === undefined ? {} : { headers: options.headers }),
          signal: controller.signal,
        });
      } catch (cause) {
        if (signal?.aborted === true) throw cause;
        throw new LiteratureError('offline', options.source, `Could not reach ${options.label}.`, {
          cause,
        });
      } finally {
        clearTimeout(timer);
        lastRequestAt = Date.now();
        signal?.removeEventListener('abort', onAbort);
      }

      const advertised = parseRateLimit(response.headers);
      pacingMs = advertised === null ? fallbackPacingMs : minIntervalMs(advertised);

      if (response.status === 429 || response.status >= 500) {
        if (attempt === MAX_ATTEMPTS - 1) {
          const rateLimited = response.status === 429;
          throw new LiteratureError(
            rateLimited ? 'rate-limited' : 'http',
            options.source,
            rateLimited && options.rateLimitedMessage !== undefined
              ? options.rateLimitedMessage
              : `${options.label} is rate-limiting or unavailable (HTTP ${String(response.status)}).`,
            { code: String(response.status) },
          );
        }
        await abortableSleep(backoffMs(attempt, response.headers.get('Retry-After')), signal);
        continue;
      }

      if (!response.ok) {
        throw new LiteratureError(
          'http',
          options.source,
          `${options.label} returned HTTP ${String(response.status)}.`,
          { code: String(response.status) },
        );
      }

      try {
        return await options.parseResponse(response);
      } catch (cause) {
        throw new LiteratureError(
          'invalid-response',
          options.source,
          options.invalidResponseMessage ??
            `${options.label} returned a response that could not be read as JSON.`,
          { cause },
        );
      }
    }

    throw new LiteratureError(
      'http',
      options.source,
      `${options.label} did not respond successfully.`,
    );
  };
}
