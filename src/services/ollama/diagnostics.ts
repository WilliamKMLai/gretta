/**
 * Fetch-failure classification (ARCHITECTURE.md §12.3). Browsers report
 * offline, CORS-blocked, and mixed-content-blocked identically (an opaque
 * `TypeError`), so after a failed `fetch` we ping the base URL with
 * `mode: 'no-cors'`: an opaque response proves *something* is listening
 * (`cors-or-mixed-content`), while a rejection means nothing is (`offline`).
 *
 * Caveat: WebKit can reject even the opaque ping under mixed content, so
 * Mac+http may classify as `offline` — UI copy (`describeOllamaError`) for
 * that combination mentions the HTTPS proxy either way.
 */
import type { HttpTransport } from './client.types';
import { composeAbort } from './transport';

const PING_TIMEOUT_MS = 3000;

/** True when *anything* answers a no-cors ping — reachable but maybe blocked. */
export async function answersOpaquePing(
  baseUrl: string,
  transport: HttpTransport,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted === true) return false;
  const abort = composeAbort(signal, PING_TIMEOUT_MS);
  try {
    await transport(baseUrl, {
      method: 'GET',
      mode: 'no-cors',
      signal: abort.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    abort.cleanup();
  }
}

/**
 * Shared with the client's error mapping: after a fetch TypeError, decides
 * between `offline` and `cors-or-mixed-content` (the client doesn't know the
 * platform, so the finer mixed-content-vs-CORS split stays UI-side).
 */
export async function classifyFetchFailure(
  baseUrl: string,
  transport: HttpTransport,
  signal?: AbortSignal,
): Promise<'offline' | 'cors-or-mixed-content'> {
  return (await answersOpaquePing(baseUrl, transport, signal))
    ? 'cors-or-mixed-content'
    : 'offline';
}
