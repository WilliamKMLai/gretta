#!/usr/bin/env node
/**
 * GRETTA — user-level background login service manager (`scripts/service.mjs`).
 *
 * Eliminates daily terminal-juggling without leaving idle Node servers running
 * all day:
 *   - Default (`word-watch` mode): registers a tiny Word-process watcher
 *     (`scripts/word-watch.sh` on macOS, `scripts/word-watch.ps1` on Windows)
 *     that keeps ZERO Node.js processes running while Microsoft Word is closed,
 *     starts `scripts/serve-local.mjs` (:3000 + :11435 + :11436) automatically
 *     when Word opens, and stops it cleanly after Word closes.
 *   - Opt-in (`--always-on` mode): runs `scripts/serve-local.mjs` continuously
 *     at login for users who only use Word on the web without desktop Word.
 *
 * Commands:
 *   pnpm service:install [--always-on]  # register + start background service (+ sideload manifest)
 *   pnpm service:uninstall              # stop + remove background watcher & daemon
 *   pnpm service:status                 # inspect watcher & Node server status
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

function assertValidMode(mode) {
  if (mode !== 'word-watch' && mode !== 'always-on') {
    throw new Error(
      `Unsupported service mode "${String(mode)}". Expected "word-watch" or "always-on".`,
    );
  }
}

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

function escapeWinDoubleQuoted(value) {
  return String(value).replaceAll('"', '\\"');
}

export function launchAgentPlistPath(home = homedir()) {
  return join(home, 'Library', 'LaunchAgents', `${MAC_SERVICE_LABEL}.plist`);
}

function readPidFile(pidFilePath) {
  if (!existsSync(pidFilePath)) return null;
  try {
    const raw = readFileSync(pidFilePath, 'utf8').trim();
    if (!/^\d+$/u.test(raw)) return null;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'EPERM');
  }
}

function defaultKillPosixPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Process has already exited or is unreachable.
  }
}

function readSavedMode(serviceModeFile) {
  if (!existsSync(serviceModeFile)) return null;
  try {
    const raw = readFileSync(serviceModeFile, 'utf8').trim();
    if (raw === 'word-watch' || raw === 'always-on') return raw;
  } catch {
    // Ignore unreadable mode marker.
  }
  return null;
}

/**
 * Generates the macOS `LaunchAgent` plist XML.
 *
 * - `mode: 'word-watch'` (default): runs `/bin/bash <repoRoot>/scripts/word-watch.sh <nodePath> <serveScript>`,
 *   keeping zero Node processes running while Microsoft Word is closed.
 * - `mode: 'always-on'`: invokes `<nodePath> <serveScript>` directly for Word-on-the-web users.
 *
 * Never invokes `pnpm`, which is absent from `launchd`'s minimal `PATH`.
 */
export function buildLaunchAgentPlist({
  nodePath = process.execPath,
  repoRoot = defaultRepoRoot,
  logDir = join(homedir(), '.gretta', 'logs'),
  mode = 'word-watch',
} = {}) {
  assertValidMode(mode);
  const watchScript = join(repoRoot, 'scripts', 'word-watch.sh');
  const serveScript = join(repoRoot, 'scripts', 'serve-local.mjs');
  const outLog = join(logDir, 'daemon.out.log');
  const errLog = join(logDir, 'daemon.err.log');
  const nodeBinDir = dirname(nodePath);
  const servicePath = `${nodeBinDir}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;

  const programArgs =
    mode === 'word-watch'
      ? ['/bin/bash', watchScript, nodePath, serveScript]
      : [nodePath, serveScript];

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(MAC_SERVICE_LABEL)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...programArgs.map((arg) => `    <string>${escapeXml(arg)}</string>`),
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
 * Generates the hidden Windows `schtasks /TR` command string:
 *   - `mode: 'word-watch'` (default): launches `scripts/word-watch.ps1` windowless via
 *     `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ...`
 *   - `mode: 'always-on'`: launches `node.exe scripts/serve-local.mjs` directly windowless.
 */
export function buildWindowsTaskCommand({
  nodePath = process.execPath,
  repoRoot = defaultRepoRoot,
  logFile = win32.join(homedir(), '.gretta', 'logs', 'daemon.log'),
  mode = 'word-watch',
} = {}) {
  assertValidMode(mode);
  if (mode === 'word-watch') {
    const watchScript = win32.join(repoRoot, 'scripts', 'word-watch.ps1');
    return `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${escapeWinDoubleQuoted(watchScript)}" -NodePath "${escapeWinDoubleQuoted(nodePath)}" -LogFile "${escapeWinDoubleQuoted(logFile)}"`;
  }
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
  mode = 'word-watch',
  run = defaultRun,
  sideload = sideloadManifest,
  killPid = defaultKillPosixPid,
} = {}) {
  assertValidMode(mode);
  const dataDir = join(home, '.gretta');
  const logDir = join(dataDir, 'logs');
  const watcherPidFile = join(dataDir, 'watcher.pid');
  const daemonPidFile = join(dataDir, 'daemon.pid');
  const serviceModeFile = join(dataDir, 'service-mode');
  mkdirSync(logDir, { recursive: true });
  writeFileSync(serviceModeFile, `${mode}\n`, 'utf8');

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

    const domain = `gui/${String(uid)}`;
    run('launchctl', ['bootout', domain, plistPath], { allowFailure: true });
    for (const pidFilePath of [watcherPidFile, daemonPidFile]) {
      const pid = readPidFile(pidFilePath);
      if (pid !== null) killPid(pid);
      rmSync(pidFilePath, { force: true });
    }

    writeFileSync(plistPath, buildLaunchAgentPlist({ nodePath, repoRoot, logDir, mode }), 'utf8');
    run('launchctl', ['bootstrap', domain, plistPath]);
    run('launchctl', ['kickstart', '-k', `${domain}/${MAC_SERVICE_LABEL}`], {
      allowFailure: true,
    });
    return { platform: 'darwin', target: plistPath, logDir, mode };
  }

  if (osPlatform === 'win32') {
    for (const pidFilePath of [watcherPidFile, daemonPidFile]) {
      const pid = readPidFile(pidFilePath);
      if (pid !== null) {
        run('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { allowFailure: true });
      }
      rmSync(pidFilePath, { force: true });
    }
    const logFile = join(logDir, 'daemon.log');
    const createArgs = buildSchtasksCreateArgs({ nodePath, repoRoot, logFile, mode });
    run('schtasks.exe', createArgs);
    run('schtasks.exe', ['/Run', '/TN', WIN_TASK_NAME], { allowFailure: true });
    return { platform: 'win32', target: WIN_TASK_NAME, logDir, mode };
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
  killPid = defaultKillPosixPid,
} = {}) {
  const dataDir = join(home, '.gretta');
  const watcherPidFile = join(dataDir, 'watcher.pid');
  const daemonPidFile = join(dataDir, 'daemon.pid');
  const serviceModeFile = join(dataDir, 'service-mode');

  if (osPlatform === 'darwin') {
    const plistPath = launchAgentPlistPath(home);
    const domain = `gui/${String(uid)}`;
    run('launchctl', ['bootout', domain, plistPath], { allowFailure: true });
    run('launchctl', ['bootout', `${domain}/${MAC_SERVICE_LABEL}`], { allowFailure: true });

    // Terminate watcher first so it cannot respawn the daemon, then terminate daemon.
    for (const pidFilePath of [watcherPidFile, daemonPidFile]) {
      const pid = readPidFile(pidFilePath);
      if (pid !== null) killPid(pid);
      rmSync(pidFilePath, { force: true });
    }
    rmSync(serviceModeFile, { force: true });

    const existed = existsSync(plistPath);
    rmSync(plistPath, { force: true });
    return { platform: 'darwin', removed: existed, target: plistPath };
  }

  if (osPlatform === 'win32') {
    run('schtasks.exe', ['/End', '/TN', WIN_TASK_NAME], { allowFailure: true });
    for (const pidFilePath of [watcherPidFile, daemonPidFile]) {
      const pid = readPidFile(pidFilePath);
      if (pid !== null) {
        run('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { allowFailure: true });
      }
      rmSync(pidFilePath, { force: true });
    }
    rmSync(serviceModeFile, { force: true });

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
  isPidAlive = defaultIsPidAlive,
} = {}) {
  const dataDir = join(home, '.gretta');
  const logDir = join(dataDir, 'logs');
  const watcherPidFile = join(dataDir, 'watcher.pid');
  const daemonPidFile = join(dataDir, 'daemon.pid');
  const serviceModeFile = join(dataDir, 'service-mode');

  const rawWatcherPid = readPidFile(watcherPidFile);
  const liveWatcherPid = rawWatcherPid !== null && isPidAlive(rawWatcherPid) ? rawWatcherPid : null;

  const rawDaemonPid = readPidFile(daemonPidFile);
  const liveDaemonPid = rawDaemonPid !== null && isPidAlive(rawDaemonPid) ? rawDaemonPid : null;

  if (osPlatform === 'darwin') {
    const plistPath = launchAgentPlistPath(home);
    const installed = existsSync(plistPath);
    let mode = readSavedMode(serviceModeFile) ?? 'word-watch';
    if (installed) {
      try {
        const plistXml = readFileSync(plistPath, 'utf8');
        mode = plistXml.includes('word-watch.sh') ? 'word-watch' : 'always-on';
      } catch {
        // Keep saved or default mode if plist cannot be read.
      }
    }

    const domainTarget = `gui/${String(uid)}/${MAC_SERVICE_LABEL}`;
    const probe = run('launchctl', ['print', domainTarget], { allowFailure: true });
    const pidMatch = /\bpid = (\d+)/u.exec(probe.stdout);
    const launchdPid = pidMatch?.[1] !== undefined ? Number(pidMatch[1]) : null;
    const launchdRunning =
      probe.ok && (launchdPid !== null || /state = running/iu.test(probe.stdout));

    if (mode === 'word-watch') {
      const watcherPid = launchdPid ?? liveWatcherPid;
      const watcherRunning = launchdRunning || liveWatcherPid !== null;
      const daemonPid = liveDaemonPid;
      const daemonRunning = daemonPid !== null;
      const running = watcherRunning || daemonRunning;
      const pid = daemonPid ?? watcherPid;
      return {
        installed,
        mode,
        running,
        pid,
        watcherRunning,
        watcherPid,
        daemonRunning,
        daemonPid,
        target: plistPath,
        logDir,
      };
    }

    const daemonPid = liveDaemonPid ?? launchdPid;
    const daemonRunning = launchdRunning || liveDaemonPid !== null;
    return {
      installed,
      mode,
      running: daemonRunning,
      pid: daemonPid,
      watcherRunning: false,
      watcherPid: null,
      daemonRunning,
      daemonPid,
      target: plistPath,
      logDir,
    };
  }

  if (osPlatform === 'win32') {
    const query = run('schtasks.exe', ['/Query', '/TN', WIN_TASK_NAME, '/FO', 'LIST'], {
      allowFailure: true,
    });
    const installed = query.ok;
    const mode = readSavedMode(serviceModeFile) ?? 'word-watch';
    const taskRunning = installed && /Running/iu.test(query.stdout);

    if (mode === 'word-watch') {
      const watcherPid = liveWatcherPid;
      const watcherRunning = installed && (watcherPid !== null || taskRunning);
      const daemonPid = liveDaemonPid;
      const daemonRunning = daemonPid !== null;
      const running = watcherRunning || daemonRunning;
      const pid = daemonPid ?? watcherPid;
      return {
        installed,
        mode,
        running,
        pid,
        watcherRunning,
        watcherPid,
        daemonRunning,
        daemonPid,
        target: WIN_TASK_NAME,
        logDir,
      };
    }

    const daemonPid = liveDaemonPid;
    const daemonRunning = installed && (daemonPid !== null || taskRunning);
    return {
      installed,
      mode,
      running: daemonRunning,
      pid: daemonPid,
      watcherRunning: false,
      watcherPid: null,
      daemonRunning,
      daemonPid,
      target: WIN_TASK_NAME,
      logDir,
    };
  }

  return {
    installed: false,
    mode: 'word-watch',
    running: false,
    pid: null,
    watcherRunning: false,
    watcherPid: null,
    daemonRunning: false,
    daemonPid: null,
    target: null,
    logDir,
  };
}

export function formatServiceStatus(info) {
  if (!info.installed) {
    return [
      'GRETTA background service: not installed.',
      '  Run `pnpm service:install` to start GRETTA automatically whenever Microsoft Word opens.',
    ].join('\n');
  }

  if (info.mode === 'word-watch') {
    let headline;
    if (info.daemonRunning) {
      const nodeLabel =
        info.daemonPid !== null ? `Node server PID ${String(info.daemonPid)}` : 'Node server: on';
      const watcherLabel =
        info.watcherPid !== null ? `, watcher PID ${String(info.watcherPid)}` : '';
      headline = `GRETTA background service: running — Microsoft Word is open (${nodeLabel}${watcherLabel})`;
    } else if (info.watcherRunning) {
      const watcherLabel =
        info.watcherPid !== null ? `; watcher PID ${String(info.watcherPid)}` : '; watcher active';
      headline = `GRETTA background service: idle — waiting for Microsoft Word (Node server: off${watcherLabel})`;
    } else {
      headline = 'GRETTA background service: installed (stopped — Node server: off)';
    }

    return [
      headline,
      '  Mode:   word-watch (starts Node server only while Microsoft Word is open)',
      `  Target: ${String(info.target)}`,
      `  Logs:   ${info.logDir}`,
    ].join('\n');
  }

  const alwaysOnState = info.daemonRunning
    ? `running — always-on mode${info.daemonPid !== null ? ` (Node server PID ${String(info.daemonPid)})` : ''}`
    : 'installed (stopped — Node server: off)';
  return [
    `GRETTA background service: ${alwaysOnState}`,
    '  Mode:   always-on (runs continuously for Word on the web; switch to Word-only with `pnpm service:install`)',
    `  Target: ${String(info.target)}`,
    `  Logs:   ${info.logDir}`,
  ].join('\n');
}

export function parseServiceCliArgs(argv = process.argv.slice(2)) {
  const cleaned = argv.filter((token) => token !== '--');
  const positional = [];
  let mode = 'word-watch';

  for (const token of cleaned) {
    if (token === '--always-on') {
      mode = 'always-on';
    } else if (token === '--word-watch') {
      mode = 'word-watch';
    } else if (token.startsWith('-')) {
      throw new Error(`Unknown option "${token}". Supported options: --always-on | --word-watch.`);
    } else {
      positional.push(token);
    }
  }

  const subcommand = positional[0] ?? 'status';
  if (subcommand !== 'install' && subcommand !== 'uninstall' && subcommand !== 'status') {
    throw new Error(
      `Unknown service command "${subcommand}". Expected: install | uninstall | status`,
    );
  }
  return { subcommand, mode };
}

function runCli(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseServiceCliArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  const { subcommand, mode } = parsed;

  // Ensure a fresh production bundle exists before registering the service so
  // GRETTA serves immediately when Word opens.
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
    const res = installService({ mode });
    if (res.mode === 'word-watch') {
      console.log(`✓ Installed GRETTA background Word watcher (${res.target}).`);
      console.log(
        '  Mode: word-watch (zero Node processes running while Microsoft Word is closed)',
      );
      console.log(`  Logs: ${res.logDir}`);
      console.log(
        "  GRETTA's local server now starts automatically when Microsoft Word opens and stops when Word closes.",
      );
      console.log(
        '  (Only using Word on the web without desktop Word? Run `pnpm service:install --always-on`.)',
      );
    } else {
      console.log(`✓ Installed and started GRETTA always-on background service (${res.target}).`);
      console.log('  Mode: always-on (Node server runs continuously at login)');
      console.log(`  Logs: ${res.logDir}`);
    }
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
    console.log(formatServiceStatus(info));
  }
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli();
}
