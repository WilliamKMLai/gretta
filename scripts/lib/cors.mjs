/** Loopback origins (`localhost`, `127.0.0.1`, `[::1]`) on http or https, with optional port. */
export const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/u;

/**
 * Parses a comma-separated allowed-origins env value into normalized origins
 * (trimmed, trailing slashes stripped, empty entries removed).
 */
export function parseAllowedOrigins(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return new Set();
  return new Set(
    raw
      .split(',')
      .map((entry) => entry.trim().replace(/\/+$/u, ''))
      .filter((entry) => entry !== ''),
  );
}

/**
 * True when a request's `Origin` may talk to a local GRETTA service.
 *
 * Missing `Origin` (CLI tools, Node probes) is allowed because browsers always
 * attach `Origin` on cross-origin requests; any browser `Origin` must be local
 * (`localhost`, `127.0.0.1`, `[::1]`) or explicitly listed in `extraOrigins`.
 */
export function isAllowedOrigin(origin, extraOrigins) {
  if (origin === undefined) return true;
  if (typeof origin !== 'string') return false;
  return LOOPBACK_ORIGIN.test(origin) || (extraOrigins?.has(origin) ?? false);
}

/**
 * Builds loopback-scoped CORS response headers for `req`. Never emits `*`.
 */
export function corsHeaders(
  req,
  { extraOrigins, methods = 'GET, POST, DELETE, OPTIONS', headers = 'Content-Type' } = {},
) {
  const origin = req.headers.origin;
  const out = {
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': headers,
  };
  if (typeof origin === 'string' && isAllowedOrigin(origin, extraOrigins)) {
    out['Access-Control-Allow-Origin'] = origin;
    out.Vary = 'Origin';
  }
  return out;
}

/**
 * Applies loopback-scoped CORS headers onto `res` and reports whether the
 * caller's `Origin` is permitted.
 */
export function applyCors(req, res, extraOrigins, options) {
  if (!isAllowedOrigin(req.headers.origin, extraOrigins)) return false;
  for (const [name, value] of Object.entries(corsHeaders(req, { ...options, extraOrigins }))) {
    res.setHeader(name, value);
  }
  return true;
}
