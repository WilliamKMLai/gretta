import { execFileSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * GRETTA Vite configuration (ARCHITECTURE.md §5.3, DECISIONS.md ADR-002).
 *
 * Entries:
 *  - taskpane.html  → the add-in UI (manifest <SourceLocation>)
 *  - commands.html  → the function-command runtime (manifest <FunctionFile>)
 *
 * Modes:
 *  - default        → HTTPS on https://localhost:3000 using the trusted certificate
 *                     from office-addin-dev-certs, as Office hosts require.
 *  - `browser`      → plain HTTP with VITE_OFFICE_MOCK=1 (.env.browser); used by
 *                     `pnpm dev:web` and Playwright so the app runs outside Word.
 */

const rootDir = fileURLToPath(new URL('.', import.meta.url));
const entry = (name: string): string => fileURLToPath(new URL(name, import.meta.url));

/** 365-day TLS leaf lifetime (within WebKit/Chromium's 398-day cap). */
const CERT_VALIDITY_DAYS = 365;

interface HttpsServerOptions {
  ca: Buffer | string;
  cert: Buffer | string;
  key: Buffer | string;
}

/**
 * Computes a build stamp (`<short-sha> · <utc-iso>`) for pre-JS boot diagnostics
 * and crash reports, falling back cleanly to the UTC timestamp outside a git clone.
 */
export function resolveBuildStamp(cwd: string = rootDir, now: Date = new Date()): string {
  const iso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  try {
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return sha !== '' ? `${sha} · ${iso}` : iso;
  } catch {
    return iso;
  }
}

/**
 * Injects `__GRETTA_BUILD__` into HTML entries and, in browser mode (`pnpm dev:web`
 * and Playwright), strips the synchronous Office.js CDN `<script>` tag so the pane
 * boots hermetically offline.
 */
export function grettaHtmlPlugin(buildStamp: string, isBrowserMode: boolean): Plugin {
  return {
    name: 'gretta-html',
    transformIndexHtml(html) {
      let transformed = html.replaceAll('__GRETTA_BUILD__', buildStamp);
      if (isBrowserMode) {
        transformed = transformed.replace(
          /\s*<script\b[^>]*src="https:\/\/appsforoffice\.microsoft\.com\/lib\/1\/hosted\/office\.js"[^>]*><\/script>/gi,
          '',
        );
      }
      return transformed;
    },
  };
}

/**
 * Loads the trusted localhost certificate created by `pnpm certs:install`.
 * Falls back to HTTP with a warning so browser-only workflows (and CI containers
 * without a trust store) still function; Word itself requires the HTTPS path.
 */
async function loadHttpsOptions(): Promise<HttpsServerOptions | undefined> {
  try {
    const mod = (await import('office-addin-dev-certs')) as
      | typeof import('office-addin-dev-certs')
      | { default: typeof import('office-addin-dev-certs') };
    const devCerts = 'default' in mod ? mod.default : mod;
    const { ca, cert, key } = await devCerts.getHttpsServerOptions(CERT_VALIDITY_DAYS);
    return { ca, cert, key };
  } catch (error) {
    console.warn(
      '[gretta] HTTPS dev certificate unavailable — serving over HTTP. ' +
        'Run "pnpm certs:install" before sideloading into Word.',
      error instanceof Error ? `(${error.message})` : '',
    );
    return undefined;
  }
}

export default defineConfig(async ({ command, mode }) => {
  const isBrowserMode = mode === 'browser';
  const buildStamp = resolveBuildStamp();
  const https = command === 'serve' && !isBrowserMode ? await loadHttpsOptions() : undefined;

  return {
    root: rootDir,
    define: {
      __GRETTA_BUILD__: JSON.stringify(buildStamp),
    },
    plugins: [react(), grettaHtmlPlugin(buildStamp, isBrowserMode)],
    server: {
      port: 3000,
      strictPort: true,
      open: false,
      // Office webviews cache dev responses aggressively; never let them.
      headers: { 'Cache-Control': 'no-store' },
      ...(https ? { https } : {}),
    },
    preview: {
      port: 3000,
      strictPort: true,
      ...(https ? { https } : {}),
    },
    build: {
      target: 'es2020',
      outDir: 'dist',
      sourcemap: true,
      rollupOptions: {
        input: {
          taskpane: entry('taskpane.html'),
          commands: entry('commands.html'),
        },
      },
    },
  };
});
