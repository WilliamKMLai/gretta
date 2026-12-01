#!/usr/bin/env node
/**
 * GRETTA — first-run setup.
 *
 * Why this exists: getting from a stock machine to a working add-in previously
 * meant knowing to install pnpm, then dependencies, then dev certificates, then
 * that Word for Mac cannot reach `http://localhost` from an HTTPS pane and so
 * needs a proxy, then that the Ollama URL in Settings must be changed to point
 * at that proxy. Every one of those is obvious in hindsight and invisible in
 * advance, and missing any of them produces a blank pane or a failed connection
 * check with no useful error.
 *
 * This runs all the checks in order, does what it can, and prints exactly what
 * it could not do and why. It is deliberately chatty: a setup script that
 * succeeds silently teaches nothing, and the person running it is about to have
 * to debug a Word add-in.
 *
 *   node scripts/setup.mjs              # full interactive check (or: pnpm setup)
 *   node scripts/setup.mjs --certs-only # provision/verify HTTPS dev cert only (used by install-mac.sh)
 *
 * It is safe to re-run. Nothing here is destructive.
 */
import { execSync, spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { CERT_VALIDITY_DAYS, certFilePaths, defaultCertDir, loadDevCerts } from './lib/tls.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const isMac = platform() === 'darwin';
const isWindows = platform() === 'win32';
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
const pinnedPnpm =
  typeof pkg.packageManager === 'string' && /^pnpm@[\w.-]+$/u.test(pkg.packageManager)
    ? pkg.packageManager
    : 'pnpm@11.13.1';

const MIN_CERT_DAYS_REMAINING = 7;
const MS_PER_DAY = 86_400_000;

export const MIN_NODE_MAJOR = 22;
export const MIN_NODE_MINOR = 13;

/** Returns `true` when a Node version string (`22.14.0` or `v22.14.0`) meets `>= 22.13`. */
export function isSupportedNodeVersion(rawVersion = process.versions.node) {
  const cleaned = String(rawVersion).trim().replace(/^v/iu, '');
  const [rawMajor = '', rawMinor = ''] = cleaned.split('.');
  if (!/^\d+$/u.test(rawMajor) || !/^\d+$/u.test(rawMinor)) return false;
  const major = Number.parseInt(rawMajor, 10);
  const minor = Number.parseInt(rawMinor, 10);
  return major > MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor >= MIN_NODE_MINOR);
}

export function parseSetupArgs(argv = process.argv.slice(2)) {
  const cleaned = argv.filter((arg) => arg !== '--');
  let certsOnly = false;
  for (const arg of cleaned) {
    if (arg === '--certs-only') {
      certsOnly = true;
    } else {
      throw new Error(`Unknown option "${arg}". Supported options: --certs-only.`);
    }
  }
  return { certsOnly };
}

/** Matches `EMBEDDING_HINTS` in `src/utils/models.ts`. */
export const EMBEDDING_MODEL_RE = /embed|bge|minilm|gte|e5|arctic|mxbai|nomic/iu;

const RESET = '\u001b[0m';
const BOLD = '\u001b[1m';
const GREEN = '\u001b[32m';
const YELLOW = '\u001b[33m';
const RED = '\u001b[31m';
const DIM = '\u001b[2m';

/** Returns remaining certificate validity in days, or `null` if unreadable. */
export function getCertDaysRemaining(certPath, nowMs = Date.now()) {
  if (!existsSync(certPath)) return null;
  try {
    const x509 = new X509Certificate(readFileSync(certPath));
    const validToMs = Date.parse(x509.validTo);
    if (Number.isNaN(validToMs)) return null;
    return (validToMs - nowMs) / MS_PER_DAY;
  } catch {
    return null;
  }
}

/**
 * Verifies both OS CA trust + cert/key cryptographic match via
 * `devCerts.verifyCertificates()` AND checks `X509Certificate.validTo` so an
 * untrusted or soon-expiring (<7 days) certificate is caught and renewed.
 */
export function inspectDevCertificate(devCerts, certDir, nowMs = Date.now()) {
  const { certPath, keyPath } = certFilePaths(certDir);
  if (!existsSync(certPath) || !existsSync(keyPath)) {
    return { valid: false, reason: 'missing', daysRemaining: null };
  }
  const daysRemaining = getCertDaysRemaining(certPath, nowMs);
  if (daysRemaining === null || daysRemaining < MIN_CERT_DAYS_REMAINING) {
    return { valid: false, reason: 'expiring', daysRemaining };
  }
  if (!devCerts || typeof devCerts.verifyCertificates !== 'function') {
    return { valid: false, reason: 'unverified', daysRemaining };
  }
  try {
    const trusted = Boolean(devCerts.verifyCertificates(certPath, keyPath));
    return {
      valid: trusted,
      reason: trusted ? 'ok' : 'untrusted',
      daysRemaining,
    };
  } catch {
    return { valid: false, reason: 'untrusted', daysRemaining };
  }
}

/** Runs a command, returning stdout or null. Never throws. */
function tryRun(command, args) {
  const useCmd = isWindows && command === 'pnpm';
  const result = useCmd
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'pnpm', ...args], {
        encoding: 'utf8',
        windowsHide: true,
      })
    : spawnSync(command, args, { encoding: 'utf8', shell: false, windowsHide: true });
  if (result.error !== undefined || result.status !== 0) return null;
  return (result.stdout ?? '').trim();
}

function run(command) {
  execSync(command, { cwd: repoRoot, stdio: 'inherit' });
}

async function ensureDevCertificate({ certDir = defaultCertDir(), ok, warn, fail, hint }) {
  const devCerts = await loadDevCerts();
  const initialCert = inspectDevCertificate(devCerts, certDir);
  if (initialCert.valid) {
    ok(
      `Development certificate trusted (${String(Math.floor(initialCert.daysRemaining ?? 0))} days remaining)`,
    );
    return;
  }

  const trustPrompt = isMac
    ? 'macOS will ask for your password.'
    : 'your OS may prompt to trust the certificate.';
  if (initialCert.reason === 'expiring') {
    warn(
      `Development certificate is expired or expires in under ${String(MIN_CERT_DAYS_REMAINING)} days. Renewing for ${String(CERT_VALIDITY_DAYS)} days — ${trustPrompt}`,
    );
    // Remove expiring certs first so `office-addin-dev-certs install` regenerates them.
    if (devCerts !== null) {
      try {
        await devCerts.uninstallCaCertificate?.(false, false);
      } catch {
        // Ignore prior CA removal failures before fresh install.
      }
      try {
        devCerts.deleteCertificateFiles?.(certDir);
      } catch {
        // Ignore file removal failures before fresh install.
      }
    }
  } else if (initialCert.reason === 'untrusted') {
    warn(
      `Development certificate exists on disk but is not trusted by the OS. Installing trust — ${trustPrompt}`,
    );
  } else {
    warn(`No development certificate found. Creating one — ${trustPrompt}`);
  }

  try {
    run(`pnpm exec office-addin-dev-certs install --days ${String(CERT_VALIDITY_DAYS)}`);
  } catch {
    // Falls through to `inspectDevCertificate` below, which checks real OS trust + expiry.
  }

  const afterCert = inspectDevCertificate(await loadDevCerts(), certDir);
  if (afterCert.valid) {
    ok(
      `Certificate installed and trusted (${String(Math.floor(afterCert.daysRemaining ?? CERT_VALIDITY_DAYS))} days remaining)`,
    );
  } else {
    fail('Certificate installation did not produce a trusted certificate.');
    hint('Run this in Terminal: pnpm certs:install — to see the full error.');
    hint('It needs administrator rights to trust the certificate authority.');
  }
}

async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseSetupArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  let failures = 0;

  const ok = (message) => {
    console.log(`  ${GREEN}✓${RESET} ${message}`);
  };
  const warn = (message) => {
    console.log(`  ${YELLOW}!${RESET} ${message}`);
  };
  const fail = (message) => {
    failures += 1;
    console.log(`  ${RED}✗${RESET} ${message}`);
  };
  const step = (message) => {
    console.log(`\n${BOLD}${message}${RESET}`);
  };
  const hint = (message) => {
    console.log(`    ${DIM}${message}${RESET}`);
  };

  const grettaBinDir = join(homedir(), '.gretta', 'bin');
  if (!isWindows && existsSync(grettaBinDir)) {
    const currentPath = process.env.PATH ?? '';
    if (!currentPath.split(delimiter).includes(grettaBinDir)) {
      process.env.PATH = `${grettaBinDir}${delimiter}${currentPath}`;
    }
  }

  if (parsed.certsOnly) {
    await ensureDevCertificate({ ok, warn, fail, hint });
    if (failures > 0) process.exitCode = 1;
    return;
  }

  console.log(`\n${BOLD}GRETTA setup${RESET}`);
  console.log(`${DIM}Local-first writing assistance for Word. Nothing here contacts the internet`);
  console.log(`except your package manager.${RESET}`);

  step('1. Node');
  if (isSupportedNodeVersion(process.versions.node)) {
    ok(`Node ${process.versions.node}`);
  } else {
    fail(
      `Node ${process.versions.node} is too old — GRETTA needs Node ${String(MIN_NODE_MAJOR)}.${String(MIN_NODE_MINOR)} or newer.`,
    );
    hint('Install Node from https://nodejs.org, or on macOS run: ./scripts/install-mac.sh');
  }

  if (isMac) {
    for (const ollamaResources of [
      '/Applications/Ollama.app/Contents/Resources',
      join(homedir(), 'Applications', 'Ollama.app', 'Contents', 'Resources'),
    ]) {
      if (existsSync(ollamaResources)) {
        const currentPath = process.env.PATH ?? '';
        if (!currentPath.split(delimiter).includes(ollamaResources)) {
          process.env.PATH = `${currentPath}${delimiter}${ollamaResources}`;
        }
      }
    }
  }

  step('2. Package manager');
  const pnpmVersion = tryRun('pnpm', ['--version']);
  if (pnpmVersion !== null) {
    ok(`pnpm ${pnpmVersion}`);
  } else {
    warn(`pnpm is not installed. Installing ${pinnedPnpm} now via corepack.`);
    try {
      process.env.COREPACK_ENABLE_DOWNLOAD_PROMPT = '0';
      if (isWindows) {
        run(`corepack enable && corepack prepare ${pinnedPnpm} --activate`);
      } else {
        mkdirSync(grettaBinDir, { recursive: true });
        process.env.PATH = `${grettaBinDir}${delimiter}${process.env.PATH ?? ''}`;
        execSync(
          `corepack enable --install-directory "${grettaBinDir}" && corepack prepare ${pinnedPnpm} --activate`,
          { cwd: repoRoot, stdio: 'inherit', env: process.env },
        );
      }
      ok('pnpm installed');
    } catch {
      fail('Could not install pnpm automatically.');
      hint('Run this in Terminal: npm install -g pnpm');
    }
  }

  step('3. Dependencies');
  if (existsSync(join(repoRoot, 'node_modules', '.bin'))) {
    ok('Already installed (re-run `pnpm install` if you changed package.json)');
  } else {
    try {
      run('pnpm install');
      ok('Dependencies installed');
    } catch {
      fail('`pnpm install` failed.');
      hint('If it failed building better-sqlite3, run this in Terminal: xcode-select --install');
    }
  }

  step('4. HTTPS certificate');
  // Office requires the task pane over HTTPS, even in development.
  await ensureDevCertificate({ ok, warn, fail, hint });

  step('5. Ollama');
  const ollamaVersion = tryRun('ollama', ['--version']);
  if (ollamaVersion === null) {
    fail('Ollama is not installed. GRETTA cannot generate anything without it.');
    hint(
      'Install Ollama from https://ollama.com, then run this in Terminal: ollama pull llama3.1:8b',
    );
  } else {
    ok(ollamaVersion.replace(/^ollama version is /iu, 'Ollama '));

    const models = tryRun('ollama', ['list']);
    if (models === null) {
      warn('Ollama is installed, but the server is not running.');
      hint('Open the Ollama app or run this in Terminal: ollama serve');
    } else {
      const lines = models
        .split('\n')
        .slice(1)
        .filter((line) => line.trim() !== '');
      if (lines.length === 0) {
        warn('No models installed.');
        hint('A text model is required — run this in Terminal: ollama pull llama3.1:8b');
        hint('An embedding model powers the knowledge base and literature ranking —');
        hint('run this in Terminal: ollama pull nomic-embed-text');
      } else {
        ok(`${String(lines.length)} model${lines.length === 1 ? '' : 's'} installed`);
        // The embedding model is easy to forget: without one, the knowledge base
        // cannot index and literature results fall back to word overlap.
        const modelNames = lines.map((line) => line.trim().split(/\s+/u)[0] ?? '');
        if (!modelNames.some((name) => EMBEDDING_MODEL_RE.test(name))) {
          warn('None of them looks like an embedding model.');
          hint('Run this in Terminal: ollama pull nomic-embed-text');
        }
      }
    }
  }

  if (isMac) {
    step('6. Mac-specific: the Ollama proxy');
    console.log(`  Word for Mac runs the pane in WKWebView, which blocks an HTTPS page from`);
    console.log(`  calling http://localhost. GRETTA ships a small HTTPS proxy for this, and`);
    console.log(`  ${BOLD}pnpm start${RESET} starts it for you along with everything else.`);
    ok('No action needed — GRETTA detects the proxy automatically on first connection.');
  }

  console.log(`\n${BOLD}${failures === 0 ? 'Ready.' : 'Setup incomplete.'}${RESET}`);
  if (failures === 0) {
    console.log(`\nNext: run this in Terminal: ${BOLD}pnpm start${RESET}`);
    console.log(
      `${DIM}Then open Word, restart it once when prompted, go to the Home tab, and find GRETTA under Add-ins.${RESET}`,
    );
    console.log(
      `\n${DIM}Optional — start GRETTA automatically whenever Microsoft Word opens (zero Node servers running while Word is closed):${RESET}`,
    );
    console.log(`  ${BOLD}pnpm service:install${RESET}`);
    console.log(
      `${DIM}  (Only using Word on the web without desktop Word installed? Run ${RESET}${BOLD}pnpm service:install --always-on${RESET}${DIM} instead.)${RESET}\n`,
    );
  } else {
    const noun = failures === 1 ? 'thing above needs' : 'things above need';
    console.log(
      `\n${String(failures)} ${noun} attention. ` +
        `Fix ${failures === 1 ? 'it' : 'them'} and run ${BOLD}pnpm setup${RESET} again.\n`,
    );
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}
