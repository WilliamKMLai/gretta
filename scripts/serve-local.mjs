#!/usr/bin/env node
/**
 * GRETTA — zero-terminal local static HTTPS daemon (`scripts/serve-local.mjs`).
 *
 * Serves the built `dist/` bundle over `https://127.0.0.1:3000` with
 * `Cache-Control: no-store` (matching `vite.config.ts`) and supervises the
 * Ollama HTTPS proxy (`:11435` on macOS) and knowledge-base companion
 * (`:11436`) without keeping a ~200 MB Vite HMR dev server or an open Terminal
 * window alive all day.
 *
 * Designed for OS login services (`LaunchAgent` on macOS, `schtasks` on
 * Windows) where Homebrew/nvm/Volta `PATH` entries are absent: every build and
 * child process is invoked strictly via `process.execPath` (`node` directly),
 * never `pnpm`.
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:https';
import { homedir, platform } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createProcessSupervisor } from './lib/supervisor.mjs';
import { defaultCertDir, loadTlsOptions } from './lib/tls.mjs';

const defaultRepoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

export function mimeTypeFor(filePath) {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Resolves a URL pathname safely inside `distDir`, returning `null` if the
 * decoded path attempts to escape `distDir`.
 */
export function resolveSafeAssetPath(distDir, rawUrl = '/') {
  const rawPathname = rawUrl.split(/[?#]/u)[0] ?? '/';
  let pathname;
  try {
    pathname = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (pathname.includes('\u0000') || !pathname.startsWith('/')) return null;
  const segments = pathname.split(/[\\/]/u);
  if (segments.includes('..')) return null;
  const normalized = pathname === '/' ? '/taskpane.html' : pathname;
  const resolvedDist = resolve(distDir);
  const candidate = resolve(resolvedDist, `.${normalized}`);
  if (candidate !== resolvedDist && !candidate.startsWith(`${resolvedDist}${sep}`)) {
    return null;
  }
  return candidate;
}

function newestMtimeInTree(targetPath) {
  if (!existsSync(targetPath)) return 0;
  let stat;
  try {
    stat = statSync(targetPath);
  } catch {
    return 0;
  }
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  let entries;
  try {
    entries = readdirSync(targetPath, { withFileTypes: true });
  } catch {
    return newest;
  }
  for (const entry of entries) {
    const fullPath = join(targetPath, entry.name);
    const childMtime = entry.isDirectory()
      ? newestMtimeInTree(fullPath)
      : (() => {
          try {
            return statSync(fullPath).mtimeMs;
          } catch {
            return 0;
          }
        })();
    if (childMtime > newest) newest = childMtime;
  }
  return newest;
}

/**
 * Returns `true` when `dist/taskpane.html` (or `dist/commands.html`) is missing
 * or older than `src/`, `public/`, `package.json`, `vite.config.ts`,
 * `taskpane.html`, or `commands.html` — so a `git pull` rebuilds automatically.
 */
export function isDistStale(repoRoot = defaultRepoRoot) {
  const taskpaneDist = join(repoRoot, 'dist', 'taskpane.html');
  const commandsDist = join(repoRoot, 'dist', 'commands.html');
  if (!existsSync(taskpaneDist) || !existsSync(commandsDist)) return true;

  let distMtime;
  try {
    distMtime = Math.min(statSync(taskpaneDist).mtimeMs, statSync(commandsDist).mtimeMs);
  } catch {
    return true;
  }

  const watchedInputs = [
    join(repoRoot, 'src'),
    join(repoRoot, 'public'),
    join(repoRoot, 'package.json'),
    join(repoRoot, 'vite.config.ts'),
    join(repoRoot, 'taskpane.html'),
    join(repoRoot, 'commands.html'),
  ];

  for (const input of watchedInputs) {
    if (newestMtimeInTree(input) > distMtime) return true;
  }
  return false;
}

async function resolveDaemonTlsOptions(certDir) {
  try {
    return await loadTlsOptions({ certDir });
  } catch (error) {
    throw new Error(
      `Could not load localhost HTTPS certificate (${error instanceof Error ? error.message : String(error)}). Run "pnpm certs:install" once in Terminal.`,
      { cause: error },
    );
  }
}

function parseLogFileArg(argv) {
  const idx = argv.indexOf('--log-file');
  if (idx !== -1 && typeof argv[idx + 1] === 'string' && argv[idx + 1] !== '') {
    return argv[idx + 1];
  }
  return process.env.GRETTA_LOG_FILE ?? null;
}

async function main() {
  const osPlatform = platform();
  const host = process.env.GRETTA_HOST ?? '127.0.0.1';
  const port = Number(process.env.GRETTA_PORT ?? 3000);
  const dataDir =
    process.env.GRETTA_KB_DIR ?? process.env.GRETTA_STATE_DIR ?? join(homedir(), '.gretta');
  const certDir = process.env.GRETTA_CERT_DIR ?? defaultCertDir();
  const distDir = join(defaultRepoRoot, 'dist');
  const pidFile = join(dataDir, 'daemon.pid');
  const logFile = parseLogFileArg(process.argv.slice(2));

  if (logFile !== null) {
    mkdirSync(dirname(logFile), { recursive: true });
  }
  mkdirSync(dataDir, { recursive: true });

  const log = (level, message) => {
    const line = `${new Date().toISOString()} [${level}] ${message}`;
    if (level === 'ERROR') console.error(line);
    else console.log(line);
    if (logFile !== null) {
      try {
        appendFileSync(logFile, `${line}\n`);
      } catch {
        // Never crash the daemon over log-append errors.
      }
    }
  };

  if (isDistStale(defaultRepoRoot)) {
    log('INFO', 'Building fresh production bundle via Vite (process.execPath)…');
    const viteBin = join(defaultRepoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
    const buildResult = spawnSync(process.execPath, [viteBin, 'build'], {
      cwd: defaultRepoRoot,
      env: process.env,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (buildResult.stdout) log('BUILD', buildResult.stdout.trim());
    if (buildResult.stderr) log('BUILD', buildResult.stderr.trim());
    if (buildResult.status !== 0) {
      log('ERROR', `Vite build failed with exit code ${String(buildResult.status)}.`);
      process.exit(1);
    }
  }

  const tlsOptions = await resolveDaemonTlsOptions(certDir);

  const server = createServer(tlsOptions, (req, res) => {
    const method = req.method ?? 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('Method Not Allowed');
      return;
    }

    const assetPath = resolveSafeAssetPath(distDir, req.url ?? '/');
    if (assetPath === null) {
      res.writeHead(403, {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('Forbidden');
      return;
    }

    let stat;
    try {
      stat = statSync(assetPath);
    } catch {
      res.writeHead(404, {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('Not Found');
      return;
    }
    if (!stat.isFile()) {
      res.writeHead(404, {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('Not Found');
      return;
    }

    const body = method === 'HEAD' ? null : readFileSync(assetPath);
    res.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Length': String(stat.size),
      'Content-Type': mimeTypeFor(assetPath),
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body ?? undefined);
  });

  const removePidFile = () => {
    try {
      rmSync(pidFile, { force: true });
    } catch {
      // Ignore cleanup errors on exit.
    }
  };

  const supervisor = createProcessSupervisor({
    cwd: defaultRepoRoot,
    osPlatform,
    onShutdown: () => {
      log('INFO', 'Shutting down local daemon and child services…');
      removePidFile();
      server.close();
    },
    onChildError: (label, _displayName, error) => {
      log('ERROR', `${label} failed to spawn: ${error.message}`);
      supervisor.shutdown(1);
    },
    onUnexpectedExit: (label, _displayName, code) => {
      log('ERROR', `${label} exited unexpectedly (code ${String(code)}).`);
    },
  });
  supervisor.registerSignals();

  server.on('error', (error) => {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : error.message;
    log('ERROR', `HTTPS static server on ${host}:${String(port)} failed: ${code}`);
    supervisor.shutdown(1);
  });

  await new Promise((resolveListen) => {
    server.listen(port, host, () => {
      resolveListen(undefined);
    });
  });

  writeFileSync(pidFile, `${String(process.pid)}\n`, 'utf8');
  log('INFO', `Serving dist/ at https://localhost:${String(port)} (${host})`);

  supervisor.launchCompanions({
    logHandlersFor: (label) => ({
      onStdoutLine: (line) => {
        log('INFO', `[${label}] ${line}`);
      },
      onStderrLine: (line) => {
        log('WARN', `[${label}] ${line}`);
      },
    }),
  });
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
