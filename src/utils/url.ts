/**
 * Joins a base URL and a path without producing double or missing slashes.
 * Used by services/ollama to build endpoint URLs from the user-configured
 * base URL, which may or may not carry a trailing slash.
 */
export function joinUrl(base: string, path: string): string {
  const trimmedBase = base.replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${trimmedBase}${normalizedPath}`;
}

export interface LoopbackPair {
  /** Plain-HTTP loopback endpoint (e.g. `http://127.0.0.1:11434`). */
  httpUrl: string;
  /** HTTPS loopback endpoint (e.g. `https://localhost:11435`). */
  httpsUrl: string;
}

/**
 * Returns the opposite endpoint in `pair` when `configuredUrl` is a root-path
 * loopback URL (`127.0.0.1` or `localhost`) matching one of `pair`'s scheme +
 * port combinations, or `null` for any custom host, port, or path so
 * user-configured remote servers are never rewritten.
 */
export function alternateLoopbackUrl(configuredUrl: string, pair: LoopbackPair): string | null {
  let parsed: URL;
  try {
    parsed = new URL(configuredUrl);
  } catch {
    return null;
  }
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (!isLoopback || (parsed.pathname !== '/' && parsed.pathname !== '')) {
    return null;
  }
  const httpEndpoint = new URL(pair.httpUrl);
  const httpsEndpoint = new URL(pair.httpsUrl);
  if (parsed.protocol === 'http:' && parsed.port === httpEndpoint.port) {
    return pair.httpsUrl;
  }
  if (parsed.protocol === 'https:' && parsed.port === httpsEndpoint.port) {
    return pair.httpUrl;
  }
  return null;
}
