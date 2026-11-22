#!/usr/bin/env node
/**
 * GRETTA — user-level background login service manager (`scripts/service.mjs`).
 *
 * Eliminates daily terminal-juggling by registering `scripts/serve-local.mjs`
 * as a zero-admin per-user login daemon:
 *   - macOS:   `~/Library/LaunchAgents/com.gretta.local.plist` (`launchctl`)
 *   - Windows: Scheduled Task `GRETTA` (`/SC ONLOGON`) wrapped in hidden
 *              `powershell.exe -WindowStyle Hidden` so no console window flashes.
 *
 * Commands:
 *   pnpm service:install     # register + start background daemon (+ sideload manifest)
 *   pnpm service:uninstall   # stop + remove background daemon
 *   pnpm service:status      # check whether the daemon is installed and running
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { sideloadManifest } from './start.mjs';

export const MAC_SERVICE_LABEL = 'com.gretta.local';
export const WIN_TASK_NAME = 'GRETTA';

const defaultRepoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function escapePowerShellSingleQuoted(value) {
  return String(value).replaceAll("'", "''");
}

export function launchAgentPlistPath(home = homedir()) {
  return join(home, 'Library', 'LaunchAgents', `${MAC_SERVICE_LABEL}.plist`);
}

/**
 * Generates the macOS `LaunchAgent` plist XML invoking `nodePath` (`process.execPath`)
 * directly on `scripts/serve-local.mjs` — never `pnpm`, which is absent from
 * `launchd`'s minimal `PATH`.
 */
export function buildLaunchAgentPlist({
  nodePath = process.execPath,
  repoRoot = defaultRepoRoot,
  logDir = join(homedir(), '.gretta', 'logs'),
} = {}) {
  const serveScript = join(repoRoot, 'scripts', 'serve-local.mjs');
  const outLog = join(logDir, 'daemon.out.log');
  const errLog = join(logDir, 'daemon.err.log');
  const nodeBinDir = dirname(nodePath);
  const servicePath = `${nodeBinDir}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(MAC_SERVICE_LABEL)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${escapeXml(nodePath)}</string>`,
    `    <string>${escapeXml(serveScript)}</string>`,
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${escapeXml(repoRoot)}</string>`,
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(outLog)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(errLog)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>NODE_ENV</key>',
    '    <string>production</string>',
    '    <key>PATH</key>',
    `    <string>${escapeXml(servicePath)}</string>`,
    '  </dict>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/**
 * Generates the hidden Windows `schtasks /TR` command string launching
 * `node.exe scripts/serve-local.mjs` windowless via
 * `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden`.
 */
export function buildWindowsTaskCommand({
  nodePath = process.execPath,
  repoRoot = defaultRepoRoot,
  logFile = win32.join(homedir(), '.gretta', 'logs', 'daemon.log'),
} = {}) {
  const serveScript = win32.join(repoRoot, 'scripts', 'serve-local.mjs');
  const psInvoke = `& '${escapePowerShellSingleQuoted(nodePath)}' '${escapePowerShellSingleQuoted(serveScript)}' '--log-file' '${escapePowerShellSingleQuoted(logFile)}'`;
  return `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "${psInvoke}"`;
}

export function buildSchtasksCreateArgs(options = {}) {
  return [
    '/Create',
    '/SC',
    'ONLOGON',
    '/TN',
    WIN_TASK_NAME,
    '/TR',
    buildWindowsTaskCommand(options),
    '/F',
  ];
}

function defaultRun(command, args, { allowFailure = false } = {}) {
  try {
    const out = execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return { ok: true, stdout: out ?? '' };
  } catch (error) {
    if (allowFailure) {
      return {
        ok: false,
        stdout: error instanceof Error ? error.message : String(error),
      };
    }
    throw error;
  }
}

export function installService({
  osPlatform = platform(),
  home = homedir(),
  repoRoot = defaultRepoRoot,
  nodePath = process.execPath,
  uid = process.getuid?.() ?? 501,
  run = defaultRun,
  sideload = sideloadManifest,
} = {}) {
  const dataDir = join(home, '.gretta');
  const logDir = join(dataDir, 'logs');
  mkdirSync(logDir, { recursive: true });

  const manifestPath = join(repoRoot, 'manifest', 'manifest.xml');
  if (existsSync(manifestPath)) {
    try {
      sideload({
        osPlatform,
        home,
        manifestPath,
        execFile: (cmd, args) => {
          run(cmd, args);
        },
      });
    } catch {
      // Non-fatal: service installation can proceed even if sideload needs manual fallback.
    }
  }

  if (osPlatform === 'darwin') {
    const plistPath = launchAgentPlistPath(home);
    mkdirSync(dirname(plistPath), { recursive: true });
    writeFileSync(plistPath, buildLaunchAgentPlist({ nodePath, repoRoot, logDir }), 'utf8');

    const domain = `gui/${String(uid)}`;
    run('launchctl', ['bootout', domain, plistPath], { allowFailure: true });
    run('launchctl', ['bootstrap', domain, plistPath]);
    run('launchctl', ['kickstart', '-k', `${domain}/${MAC_SERVICE_LABEL}`], {
      allowFailure: true,
    });
    return { platform: 'darwin', target: plistPath, logDir };
  }

  if (osPlatform === 'win32') {
    const logFile = join(logDir, 'daemon.log');
    const createArgs = buildSchtasksCreateArgs({ nodePath, repoRoot, logFile });
    run('schtasks.exe', createArgs);
    run('schtasks.exe', ['/Run', '/TN', WIN_TASK_NAME], { allowFailure: true });
    return { platform: 'win32', target: WIN_TASK_NAME, logDir };
  }

  throw new Error(
    `Automatic login service installation is supported on macOS and Windows (detected: ${osPlatform}).`,
  );
}

export function uninstallService({
  osPlatform = platform(),
  home = homedir(),
  uid = process.getuid?.() ?? 501,
  run = defaultRun,
} = {}) {
  const pidFile = join(home, '.gretta', 'daemon.pid');

  if (osPlatform === 'darwin') {
    const plistPath = launchAgentPlistPath(home);
    const domain = `gui/${String(uid)}`;
    run('launchctl', ['bootout', domain, plistPath], { allowFailure: true });
    run('launchctl', ['bootout', `${domain}/${MAC_SERVICE_LABEL}`], { allowFailure: true });
    const existed = existsSync(plistPath);
    rmSync(plistPath, { force: true });
    rmSync(pidFile, { force: true });
    return { platform: 'darwin', removed: existed, target: plistPath };
  }

  if (osPlatform === 'win32') {
    if (existsSync(pidFile)) {
      const rawPid = readFileSync(pidFile, 'utf8').trim();
      if (/^\d+$/u.test(rawPid)) {
        run('taskkill.exe', ['/PID', rawPid, '/T', '/F'], { allowFailure: true });
      }
      rmSync(pidFile, { force: true });
    }
    run('schtasks.exe', ['/End', '/TN', WIN_TASK_NAME], { allowFailure: true });
    const deleted = run('schtasks.exe', ['/Delete', '/TN', WIN_TASK_NAME, '/F'], {
      allowFailure: true,
    });
    return { platform: 'win32', removed: deleted.ok, target: WIN_TASK_NAME };
  }

  throw new Error(
    `Automatic login service removal is supported on macOS and Windows (detected: ${osPlatform}).`,
  );
}

export function getServiceStatus({
  osPlatform = platform(),
  home = homedir(),
  uid = process.getuid?.() ?? 501,
  run = defaultRun,
} = {}) {
  const logDir = join(home, '.gretta', 'logs');
  const pidFile = join(home, '.gretta', 'daemon.pid');

  if (osPlatform === 'darwin') {
    const plistPath = launchAgentPlistPath(home);
    const installed = existsSync(plistPath);
    const domainTarget = `gui/${String(uid)}/${MAC_SERVICE_LABEL}`;
    const probe = run('launchctl', ['print', domainTarget], { allowFailure: true });
    const pidMatch = /\bpid = (\d+)/u.exec(probe.stdout);
    const pid = pidMatch?.[1] !== undefined ? Number(pidMatch[1]) : null;
    const running = probe.ok && (pid !== null || /state = running/iu.test(probe.stdout));
    return { installed, running, pid, target: plistPath, logDir };
  }

  if (osPlatform === 'win32') {
    const query = run('schtasks.exe', ['/Query', '/TN', WIN_TASK_NAME, '/FO', 'LIST'], {
      allowFailure: true,
    });
    const installed = query.ok;
    let pid = null;
    if (existsSync(pidFile)) {
      const rawPid = readFileSync(pidFile, 'utf8').trim();
      if (/^\d+$/u.test(rawPid)) pid = Number(rawPid);
    }
    const running = installed && (pid !== null || /Running/iu.test(query.stdout));
    return { installed, running, pid, target: WIN_TASK_NAME, logDir };
  }

  return { installed: false, running: false, pid: null, target: null, logDir };
}

function runCli(argv = process.argv.slice(2)) {
  const subcommand = argv[0] ?? 'status';

  // Ensure a fresh production bundle exists before registering the login daemon
  // so the service starts serving immediately within seconds of bootstrap.
  if (subcommand === 'install') {
    const taskpaneDist = join(defaultRepoRoot, 'dist', 'taskpane.html');
    if (!existsSync(taskpaneDist)) {
      console.log('Building production bundle for the background daemon…');
      const viteBin = join(defaultRepoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
      const build = spawnSync(process.execPath, [viteBin, 'build'], {
        cwd: defaultRepoRoot,
        stdio: 'inherit',
        windowsHide: true,
      });
      if (build.status !== 0) {
        console.error('✖ Build failed — fix build errors above and retry `pnpm service:install`.');
        process.exit(1);
      }
    }
    const res = installService();
    console.log(`✓ Installed and started GRETTA background service (${res.target}).`);
    console.log(`  Logs: ${res.logDir}`);
    console.log('  GRETTA now starts automatically at login — no open terminal window needed.');
    console.log(
      '  Check status anytime with `pnpm service:status` or remove with `pnpm service:uninstall`.',
    );
    return;
  }

  if (subcommand === 'uninstall') {
    const res = uninstallService();
    if (res.removed) {
      console.log(`✓ Stopped and removed GRETTA background service (${res.target}).`);
    } else {
      console.log(`› GRETTA background service was not installed (${res.target}).`);
    }
    return;
  }

  if (subcommand === 'status') {
    const info = getServiceStatus();
    if (!info.installed) {
      console.log('GRETTA background service: not installed.');
      console.log('  Run `pnpm service:install` to start GRETTA automatically at login.');
      return;
    }
    const state = info.running
      ? `running${info.pid !== null ? ` (PID ${String(info.pid)})` : ''}`
      : 'installed (stopped)';
    console.log(`GRETTA background service: ${state}`);
    console.log(`  Target: ${String(info.target)}`);
    console.log(`  Logs:   ${info.logDir}`);
    return;
  }

  console.error(`Unknown service command "${subcommand}". Expected: install | uninstall | status`);
  process.exit(1);
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli();
}
