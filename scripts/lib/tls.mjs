import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 365-day TLS leaf lifetime (within WebKit/Chromium's 398-day cap). */
export const CERT_VALIDITY_DAYS = 365;

export function defaultCertDir(home = homedir()) {
  return join(home, '.office-addin-dev-certs');
}

export function certFilePaths(certDir = defaultCertDir()) {
  return {
    certPath: join(certDir, 'localhost.crt'),
    keyPath: join(certDir, 'localhost.key'),
  };
}

/**
 * Dynamically loads `office-addin-dev-certs`, normalizing CJS/ESM default
 * interop and returning `null` when unavailable.
 */
export async function loadDevCerts() {
  try {
    const mod = await import('office-addin-dev-certs');
    return mod.default ?? mod;
  } catch {
    return null;
  }
}

/**
 * Resolves localhost HTTPS credentials via `office-addin-dev-certs`
 * (auto-generating if missing or expired), falling back to raw
 * `localhost.crt` / `localhost.key` files on disk when enabled.
 */
export async function loadTlsOptions({
  certDir = defaultCertDir(),
  days = CERT_VALIDITY_DAYS,
  allowDiskFallback = true,
  onDiskFallback,
} = {}) {
  try {
    const mod = await import('office-addin-dev-certs');
    const devCerts = mod.default ?? mod;
    const { cert, key, ca } = await devCerts.getHttpsServerOptions(days);
    return ca ? { cert, key, ca } : { cert, key };
  } catch (error) {
    if (allowDiskFallback) {
      const { certPath, keyPath } = certFilePaths(certDir);
      if (existsSync(certPath) && existsSync(keyPath)) {
        onDiskFallback?.(error);
        return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
      }
    }
    throw error;
  }
}
