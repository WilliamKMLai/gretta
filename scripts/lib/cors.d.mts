import type { IncomingMessage, ServerResponse } from 'node:http';

export const LOOPBACK_ORIGIN: RegExp;

export interface CorsHeaderOptions {
  extraOrigins?: ReadonlySet<string> | undefined;
  methods?: string | undefined;
  headers?: string | undefined;
}

export function parseAllowedOrigins(raw: string | undefined): Set<string>;
export function isAllowedOrigin(
  origin: string | undefined,
  extraOrigins?: ReadonlySet<string>,
): boolean;
export function corsHeaders(
  req: IncomingMessage,
  options?: CorsHeaderOptions,
): Record<string, string>;
export function applyCors(
  req: IncomingMessage,
  res: ServerResponse,
  extraOrigins?: ReadonlySet<string>,
  options?: Omit<CorsHeaderOptions, 'extraOrigins'>,
): boolean;
