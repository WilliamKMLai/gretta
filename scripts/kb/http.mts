/**
 * The companion's small HTTP plumbing (DECISIONS.md ADR-020).
 *
 * Extracted from `server.mts` rather than added to it: that file was already at
 * the 300-line limit before ADR-033's `/pick-folder` route, and these three
 * helpers are the part of it with no dependency on the registry, the store, or
 * any module-level state — which also makes them the part worth testing
 * directly, since `server.mts` starts listening at import and cannot be loaded
 * from a test at all.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
export { applyCors, isAllowedOrigin, parseAllowedOrigins } from '../lib/cors.mjs';

/** Client-attributable HTTP error (`400` malformed input, `413` oversized body). */
export class HttpError extends Error {
  readonly status: 400 | 413;

  constructor(status: 400 | 413, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** URI-decodes a route segment, mapping malformed `%` escapes to `HttpError(400)`. */
export function safeDecodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'malformed URL parameter');
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads and parses a JSON object body, bounded by `maxBytes`.
 *
 * Enforces the byte ceiling as chunks arrive (destroying the request stream and
 * raising `413`), treats an empty body as `{}`, and rejects invalid or
 * non-object JSON (`null`, arrays, primitives) with `400`.
 */
export async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > maxBytes) {
      req.destroy();
      throw new HttpError(413, 'request body too large');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'request body must be valid JSON');
  }
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, 'request body must be a JSON object');
  }
  return parsed;
}
