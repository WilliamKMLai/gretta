#!/usr/bin/env node
/**
 * GRETTA — cross-platform one-command launcher (`pnpm start`).
 *
 * Sideloads the add-in manifest with zero admin rights on both macOS
 * (`~/Library/Containers/com.microsoft.Word/Data/Documents/wef/manifest.xml`)
 * and Windows (`HKCU\Software\Microsoft\Office\16.0\Wef\Developer` — no SMB
 * network share required), provisions/verifies the 365-day localhost TLS
 * certificate ONCE before spawning children (eliminating the 3-process
 * certificate generation race), and supervises Vite (`:3000`), the macOS
 * Ollama HTTPS proxy (`:11435`), and the hot-reloading knowledge-base
 * companion (`:11436`) together under prefixed logs.
 *
 * Usage:
 *   pnpm start                   # sideload + dev + (proxy on Mac) + kb (--watch)
 *   pnpm start --no-sideload     # skip manifest registration
 *   pnpm start --uninstall       # remove sideloaded manifest (or: pnpm uninstall:addin)
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const ADDIN_ID = '0a1d1e0b-8bf7-4b1d-b07b-6bcdc8d1f307';
export const WIN_DEV_REG_KEY = 'HKCU\\Software\\Microsoft\\Office\\16.0\\Wef\\Developer';
export const CERT_DAYS = 365;

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const defaultManifestPath = join(repoRoot, 'manifest', 'manifest.xml');

// ── tiny ANSI helpers (no dependency) ────────────────────────────────────────
const paint = (code, text) => `\u001b[${code}m${text}\u001b[0m`;
const bold = (text) => paint('1', text);
const dim = (text) => paint('2', text);
const cyan = (text) => paint('36', text);
const magenta = (text) => paint('35', text);
const green = (text) => paint('32', text);
const red = (text) => paint('31', text);
const yellow = (text) => paint('33', text);

export function macWefDir(home = homedir()) {
  return join(home, 'Library', 'Containers', 'com.microsoft.Word', 'Data', 'Documents', 'wef');
}

/**
 * Registers `manifestPath` with desktop Word on macOS (`wef` folder) or
 * Windows (`HKCU\Software\Microsoft\Office\16.0\Wef\Developer`).
 */
export function sideloadManifest({
  osPlatform = platform(),
  home = homedir(),
  manifestPath = defaultManifestPath,
  execFile = execFileSync,
} = {}) {
  if (!existsSync(manifestPath)) {
    throw new Error(`Manifest not found at ${manifestPath}`);
  }
  if (osPlatform === 'darwin') {
    const dir = macWefDir(home);
    mkdirSync(dir, { recursive: true });
    copyFileSync(manifestPath, join(dir, 'manifest.xml'));
    return { method: 'wef', target: join(dir, 'manifest.xml') };
  }
  if (osPlatform === 'win32') {
    execFile(
      'reg.exe',
      ['add', WIN_DEV_REG_KEY, '/v', ADDIN_ID, '/t', 'REG_SZ', '/d', manifestPath, '/f'],
      { stdio: 'pipe', windowsHide: true },
    );
    return { method: 'registry', target: `${WIN_DEV_REG_KEY}\\${ADDIN_ID}` };
  }
  return { method: 'none', target: null };
}

/**
 * Removes the sideloaded manifest on macOS or deletes the `Wef\Developer`
 * registry entry on Windows.
 */
export function uninstallManifest({
  osPlatform = platform(),
  home = homedir(),
  execFile = execFileSync,
} = {}) {
  if (osPlatform === 'darwin') {
    const target = join(macWefDir(home), 'manifest.xml');
    if (!existsSync(target)) return { removed: false, target };
    rmSync(target, { force: true });
    return { removed: true, target };
  }
  if (osPlatform === 'win32') {
    const target = `${WIN_DEV_REG_KEY}\\${ADDIN_ID}`;
    try {
      execFile('reg.exe', ['delete', WIN_DEV_REG_KEY, '/v', ADDIN_ID, '/f'], {
        stdio: 'pipe',
        windowsHide: true,
      });
      return { removed: true, target };
    } catch {
      return { removed: false, target };
    }
  }
  return { removed: false, target: null };
}

/**
 * Terminates a supervised child process tree cleanly on both Windows
 * (`taskkill /PID <pid> /T /F`) and POSIX (`process.kill(-pid, 'SIGTERM')`).
 */
export function terminateChildTree(child, osPlatform = platform(), runSync = spawnSync) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (osPlatform === 'win32') {
    if (child.pid) {
      runSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      child.kill();
    }
    return;
  }
  try {
    if (child.pid) process.kill(-child.pid, 'SIGTERM');
    else child.kill('SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
}

export async function runLauncher(argv = process.argv.slice(2)) {
  const osPlatform = platform();
  const isMac = osPlatform === 'darwin';
  const isWindows = osPlatform === 'win32';

  if (argv.includes('--uninstall')) {
    const outcome = uninstallManifest({ osPlatform });
    if (outcome.removed) {
      console.log(`${green('✓')} Uninstalled GRETTA add-in registration (${dim(outcome.target)}).`);
      console.log(`  ${dim('Quit and reopen Word to finish removing the ribbon button.')}`);
    } else if (outcome.target !== null) {
      console.log(dim(`› Nothing to remove at ${outcome.target}.`));
    } else {
      console.log(
        dim('› Automatic add-in uninstall applies to macOS and Windows desktop Word only.'),
      );
    }
    return;
  }

  const children = [];
  let shuttingDown = false;

  const fail = (message, hint) => {
    console.error(`\n${red('✖ start')} ${message}`);
    if (hint) console.error(`  ${dim(hint)}`);
    for (const child of children) {
      terminateChildTree(child, osPlatform);
    }
    process.exit(1);
  };

  if (argv.includes('--no-sideload')) {
    console.log(dim('› Skipping manifest sideload (--no-sideload).'));
  } else {
    try {
      const result = sideloadManifest({ osPlatform });
      if (result.method === 'wef') {
        console.log(`${green('✓')} Sideloaded manifest → ${dim(result.target)}`);
      } else if (result.method === 'registry') {
        console.log(
          `${green('✓')} Registered manifest in Word developer catalog → ${dim(result.target)}`,
        );
      } else {
        console.log(
          dim(
            '› Desktop sideload skipped on this OS — upload manifest/manifest.xml in Word on the web.',
          ),
        );
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (isWindows) {
        console.warn(`${yellow('!')} Could not write developer registry key (${detail}).`);
        console.warn(`  ${dim('See docs/SIDELOADING.md for the Shared Folder fallback.')}`);
      } else {
        fail(detail, 'Run from the repository root.');
      }
    }
  }

  // Provision/verify the 365-day localhost TLS certificate ONCE in the parent
  // before spawning Vite, proxy, and kb so all three never race Keychain/cert
  // generation simultaneously.
  try {
    const mod = await import('office-addin-dev-certs');
    const devCerts = mod.default ?? mod;
    await devCerts.getHttpsServerOptions(CERT_DAYS);
  } catch (error) {
    console.warn(
      `${yellow('!')} Could not pre-provision HTTPS dev certificate (${error instanceof Error ? error.message : String(error)}).`,
    );
    console.warn(`  ${dim('Run "pnpm certs:install" if Word refuses to load the task pane.')}`);
  }

  const launch = (label, colorFn, command, args) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWindows,
      windowsHide: true,
    });
    child.on('error', (err) => {
      if (shuttingDown) return;
      fail(
        `Failed to start ${label}: ${err.message}`,
        'Ensure dependencies are installed (`pnpm install`).',
      );
    });
    const prefix = colorFn(`[${label}]`);
    const forward = (stream, sink) => {
      let buffer = '';
      stream.on('data', (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) sink(`${prefix} ${line}`);
      });
    };
    forward(child.stdout, (line) => {
      console.log(line);
    });
    forward(child.stderr, (line) => {
      console.error(line);
    });
    return child;
  };

  const shutdown = (code) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${dim('› Shutting down GRETTA services…')}`);
    for (const child of children) {
      terminateChildTree(child, osPlatform);
    }
    setTimeout(() => {
      process.exit(code);
    }, 400);
  };

  const superviseExit = (label) => (code) => {
    if (shuttingDown) return;
    console.error(`\n${red('✖')} ${bold(label)} exited unexpectedly (code ${String(code)}).`);
    shutdown(1);
  };

  const viteBin = join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  const dev = launch('dev', cyan, process.execPath, [viteBin]);
  children.push(dev);
  dev.on('exit', superviseExit('Dev server'));

  if (isMac || process.env.GRETTA_WITH_PROXY === '1') {
    const proxy = launch('proxy', magenta, process.execPath, ['scripts/ollama-https-proxy.mjs']);
    children.push(proxy);
    proxy.on('exit', superviseExit('Proxy'));
  }

  const kb = launch('kb', green, process.execPath, [
    '--watch',
    '--experimental-strip-types',
    'scripts/kb/server.mts',
  ]);
  children.push(kb);
  kb.on('exit', superviseExit('Knowledge-base companion'));

  process.on('SIGINT', () => {
    shutdown(0);
  });
  process.on('SIGTERM', () => {
    shutdown(0);
  });
  if (!isWindows) {
    process.on('SIGHUP', () => {
      shutdown(0);
    });
  }

  const banner = isMac
    ? [
        '',
        yellow('┌───────────────────────────────────────────────────────────────┐'),
        `${yellow('│')}  ${bold('One step left: restart Word.')}                                 ${yellow('│')}`,
        `${yellow('│')}  ${dim('Word only reads the add-in folder at launch, so quit Word')}    ${yellow('│')}`,
        `${yellow('│')}  ${dim('completely (⌘Q) and reopen it. Then: Home → Add-ins →')}        ${yellow('│')}`,
        `${yellow('│')}  ${dim('GRETTA. Proxy')} ${cyan('https://localhost:11435')} ${dim('is auto-detected.')}      ${yellow('│')}`,
        `${yellow('└───────────────────────────────────────────────────────────────┘')}`,
        dim('  Dev server, proxy, and KB companion (--watch) are running. Press Ctrl+C to stop.'),
        '',
      ]
    : [
        '',
        yellow('┌───────────────────────────────────────────────────────────────┐'),
        `${yellow('│')}  ${bold('One step left: restart Word.')}                                 ${yellow('│')}`,
        `${yellow('│')}  ${dim('Close Word completely and reopen it, then open:')}              ${yellow('│')}`,
        `${yellow('│')}  ${dim('Home → Add-ins → More Add-ins → MY ADD-INS → GRETTA.')}         ${yellow('│')}`,
        `${yellow('└───────────────────────────────────────────────────────────────┘')}`,
        dim('  Dev server and KB companion (--watch) are running. Press Ctrl+C to stop.'),
        '',
      ];

  setTimeout(() => {
    if (!shuttingDown) console.log(banner.join('\n'));
  }, 1500);
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runLauncher();
}
