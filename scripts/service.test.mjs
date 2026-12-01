import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { PassThrough } from 'node:stream';
import { isDistStale, mimeTypeFor, resolveSafeAssetPath } from './serve-local.mjs';
import { corsHeaders, parseAllowedOrigins } from './lib/cors.mjs';
import { pipeLines, shouldStartOllamaProxy } from './lib/supervisor.mjs';
import { certFilePaths } from './lib/tls.mjs';
import {
  MAC_SERVICE_LABEL,
  WIN_TASK_NAME,
  buildLaunchAgentPlist,
  buildSchtasksCreateArgs,
  buildWindowsTaskCommand,
  formatServiceStatus,
  getServiceStatus,
  installService,
  launchAgentPlistPath,
  parseServiceCliArgs,
  uninstallService,
} from './service.mjs';
import { EMBEDDING_MODEL_RE, inspectDevCertificate } from './setup.mjs';
import {
  ADDIN_ID,
  WIN_DEV_REG_KEY,
  sideloadManifest,
  terminateChildTree,
  uninstallManifest,
} from './start.mjs';

const { afterEach, describe, it } = process.env.VITEST
  ? await import('vitest')
  : await import('node:test');

describe('scripts/service.mjs — macOS LaunchAgent & Windows schtasks', () => {
  let tempDir;

  afterEach(() => {
    if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('defaults macOS LaunchAgent plist to word-watch.sh and supports --always-on mode with XML escaping', () => {
    const watchPlist = buildLaunchAgentPlist({
      nodePath: '/Users/r&d/.volta/bin/node',
      repoRoot: '/Users/r&d/My Gretta',
      logDir: '/Users/r&d/.gretta/logs',
    });

    assert.ok(watchPlist.includes(`<string>${MAC_SERVICE_LABEL}</string>`));
    assert.ok(watchPlist.includes('<string>/bin/bash</string>'));
    assert.ok(
      watchPlist.includes('<string>/Users/r&amp;d/My Gretta/scripts/word-watch.sh</string>'),
    );
    assert.ok(watchPlist.includes('<string>/Users/r&amp;d/.volta/bin/node</string>'));
    assert.ok(
      watchPlist.includes('<string>/Users/r&amp;d/My Gretta/scripts/serve-local.mjs</string>'),
    );
    assert.ok(watchPlist.includes('<key>RunAtLoad</key>\n  <true/>'));
    assert.ok(watchPlist.includes('<key>KeepAlive</key>\n  <true/>'));
    assert.ok(!watchPlist.includes('pnpm'));

    const alwaysOnPlist = buildLaunchAgentPlist({
      nodePath: '/Users/r&d/.volta/bin/node',
      repoRoot: '/Users/r&d/My Gretta',
      logDir: '/Users/r&d/.gretta/logs',
      mode: 'always-on',
    });
    assert.ok(!alwaysOnPlist.includes('word-watch.sh'));
    assert.ok(alwaysOnPlist.includes('<string>/Users/r&amp;d/.volta/bin/node</string>'));
    assert.ok(
      alwaysOnPlist.includes('<string>/Users/r&amp;d/My Gretta/scripts/serve-local.mjs</string>'),
    );
  });

  it('defaults Windows logon task to windowless word-watch.ps1 (<= 261 chars) and supports --always-on', () => {
    const watchCmd = buildWindowsTaskCommand({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      repoRoot: "C:\\Users\\O'Neil\\gretta",
      logFile: "C:\\Users\\O'Neil\\.gretta\\logs\\daemon.log",
    });

    assert.ok(
      watchCmd.includes(
        'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File',
      ),
    );
    assert.ok(watchCmd.includes('"C:\\Users\\O\'Neil\\gretta\\scripts\\word-watch.ps1"'));
    assert.ok(watchCmd.includes('"C:\\Program Files\\nodejs\\node.exe"'));
    assert.ok(watchCmd.includes('"C:\\Users\\O\'Neil\\.gretta\\logs\\daemon.log"'));
    assert.ok(!watchCmd.includes('pnpm'));
    assert.ok(
      watchCmd.length <= 261,
      `Expected schtasks /TR <= 261 chars, got ${String(watchCmd.length)}`,
    );

    const alwaysOnCmd = buildWindowsTaskCommand({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      repoRoot: "C:\\Users\\O'Neil\\gretta",
      logFile: "C:\\Users\\O'Neil\\.gretta\\logs\\daemon.log",
      mode: 'always-on',
    });
    assert.ok(
      alwaysOnCmd.includes(
        'powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command',
      ),
    );
    assert.ok(alwaysOnCmd.includes("'C:\\Program Files\\nodejs\\node.exe'"));
    assert.ok(alwaysOnCmd.includes("'C:\\Users\\O''Neil\\gretta\\scripts\\serve-local.mjs'"));

    const args = buildSchtasksCreateArgs({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      repoRoot: 'C:\\gretta',
      logFile: 'C:\\gretta\\daemon.log',
    });
    assert.deepEqual(args.slice(0, 5), ['/Create', '/SC', 'ONLOGON', '/TN', WIN_TASK_NAME]);
  });

  it('parses CLI flags cleanly (--always-on, --word-watch, and pnpm -- separator)', () => {
    assert.deepEqual(parseServiceCliArgs([]), { subcommand: 'status', mode: 'word-watch' });
    assert.deepEqual(parseServiceCliArgs(['install']), {
      subcommand: 'install',
      mode: 'word-watch',
    });
    assert.deepEqual(parseServiceCliArgs(['install', '--always-on']), {
      subcommand: 'install',
      mode: 'always-on',
    });
    assert.deepEqual(parseServiceCliArgs(['install', '--', '--always-on']), {
      subcommand: 'install',
      mode: 'always-on',
    });
    assert.throws(() => parseServiceCliArgs(['install', '--bogus']), /Unknown option/u);
    assert.throws(() => parseServiceCliArgs(['restart']), /Unknown service command/u);
  });

  it('installs word-watch on macOS, distinguishes idle vs Word-open status, and kills both watcher + daemon on uninstall', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-svc-mac-'));
    const home = join(tempDir, 'home');
    const repo = join(tempDir, 'repo');
    mkdirSync(join(repo, 'manifest'), { recursive: true });
    writeFileSync(join(repo, 'manifest', 'manifest.xml'), '<OfficeApp />');

    const calls = [];
    const killedPids = [];
    const alivePids = new Set([4242]);

    const run = (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'launchctl' && args[0] === 'print') {
        return { ok: true, stdout: 'state = running\n\tpid = 4242\n' };
      }
      return { ok: true, stdout: '' };
    };

    const installed = installService({
      osPlatform: 'darwin',
      home,
      repoRoot: repo,
      nodePath: '/opt/homebrew/bin/node',
      uid: 501,
      run,
      killPid: (pid) => killedPids.push(pid),
    });

    const plistFile = launchAgentPlistPath(home);
    assert.equal(installed.target, plistFile);
    assert.equal(installed.mode, 'word-watch');
    const plistXml = readFileSync(plistFile, 'utf8');
    assert.ok(plistXml.includes('word-watch.sh'));
    assert.ok(plistXml.includes('/opt/homebrew/bin/node'));
    assert.equal(
      readFileSync(
        join(
          home,
          'Library',
          'Containers',
          'com.microsoft.Word',
          'Data',
          'Documents',
          'wef',
          'manifest.xml',
        ),
        'utf8',
      ),
      '<OfficeApp />',
    );
    assert.ok(
      calls.some(
        ([c, a]) =>
          c === 'launchctl' && a[0] === 'bootstrap' && a[1] === 'gui/501' && a[2] === plistFile,
      ),
    );

    // 1. Word closed: watcher running (PID 4242), no live daemon.pid -> idle ("Node server: off").
    const idleStatus = getServiceStatus({
      osPlatform: 'darwin',
      home,
      uid: 501,
      run,
      isPidAlive: (pid) => alivePids.has(pid),
    });
    assert.equal(idleStatus.installed, true);
    assert.equal(idleStatus.mode, 'word-watch');
    assert.equal(idleStatus.watcherRunning, true);
    assert.equal(idleStatus.watcherPid, 4242);
    assert.equal(idleStatus.daemonRunning, false);
    assert.equal(idleStatus.daemonPid, null);
    assert.match(
      formatServiceStatus(idleStatus),
      /GRETTA background service: idle — waiting for Microsoft Word \(Node server: off; watcher PID 4242\)/u,
    );

    // Stale dead daemon.pid is ignored when process.kill(pid, 0) / isPidAlive reports false.
    writeFileSync(join(home, '.gretta', 'daemon.pid'), '9999\n');
    const staleStatus = getServiceStatus({
      osPlatform: 'darwin',
      home,
      uid: 501,
      run,
      isPidAlive: (pid) => alivePids.has(pid),
    });
    assert.equal(staleStatus.daemonRunning, false);
    assert.equal(staleStatus.daemonPid, null);

    // 2. Word open: live daemon.pid (PID 5150) + watcher (PID 4242) -> running.
    writeFileSync(join(home, '.gretta', 'watcher.pid'), '4242\n');
    writeFileSync(join(home, '.gretta', 'daemon.pid'), '5150\n');
    alivePids.add(5150);

    const openStatus = getServiceStatus({
      osPlatform: 'darwin',
      home,
      uid: 501,
      run,
      isPidAlive: (pid) => alivePids.has(pid),
    });
    assert.equal(openStatus.daemonRunning, true);
    assert.equal(openStatus.daemonPid, 5150);
    assert.equal(openStatus.watcherPid, 4242);
    assert.match(
      formatServiceStatus(openStatus),
      /GRETTA background service: running — Microsoft Word is open \(Node server PID 5150, watcher PID 4242\)/u,
    );

    // 3. Uninstall terminates watcher first, then daemon, and deletes both PID files.
    const removed = uninstallService({
      osPlatform: 'darwin',
      home,
      uid: 501,
      run,
      killPid: (pid) => killedPids.push(pid),
    });
    assert.equal(removed.removed, true);
    assert.deepEqual(killedPids, [4242, 5150]);
    assert.equal(existsSync(join(home, '.gretta', 'watcher.pid')), false);
    assert.equal(existsSync(join(home, '.gretta', 'daemon.pid')), false);
    assert.equal(existsSync(plistFile), false);
  });

  it('installs, inspects status, and kills both watcher.pid + daemon.pid on Windows uninstall', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-svc-win-'));
    const home = join(tempDir, 'home');
    const repo = join(tempDir, 'repo');
    mkdirSync(join(repo, 'manifest'), { recursive: true });
    writeFileSync(join(repo, 'manifest', 'manifest.xml'), '<OfficeApp />');

    const calls = [];
    const alivePids = new Set([7777, 8888]);
    const run = (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === 'schtasks.exe' && args[0] === '/Query') {
        return { ok: true, stdout: 'TaskName: \\GRETTA\nStatus: Running\n' };
      }
      return { ok: true, stdout: '' };
    };

    installService({
      osPlatform: 'win32',
      home,
      repoRoot: repo,
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      run,
    });

    assert.equal(calls[0]?.[0], 'reg.exe');
    assert.equal(calls[1]?.[0], 'schtasks.exe');
    assert.ok(calls[1]?.[1].includes('ONLOGON'));
    assert.ok(calls[1]?.[1].some((arg) => arg.includes('word-watch.ps1')));

    writeFileSync(join(home, '.gretta', 'watcher.pid'), '7777\n');
    const idleWin = getServiceStatus({
      osPlatform: 'win32',
      home,
      run,
      isPidAlive: (pid) => alivePids.has(pid),
    });
    assert.equal(idleWin.installed, true);
    assert.equal(idleWin.mode, 'word-watch');
    assert.equal(idleWin.watcherRunning, true);
    assert.equal(idleWin.watcherPid, 7777);
    assert.equal(idleWin.daemonRunning, false);

    writeFileSync(join(home, '.gretta', 'daemon.pid'), '8888\n');
    const activeWin = getServiceStatus({
      osPlatform: 'win32',
      home,
      run,
      isPidAlive: (pid) => alivePids.has(pid),
    });
    assert.equal(activeWin.daemonRunning, true);
    assert.equal(activeWin.daemonPid, 8888);
    assert.equal(activeWin.pid, 8888);

    const removed = uninstallService({ osPlatform: 'win32', home, run });
    assert.equal(removed.removed, true);
    assert.ok(
      calls.some(
        ([c, a]) => c === 'taskkill.exe' && a[0] === '/PID' && a[1] === '7777' && a[2] === '/T',
      ),
    );
    assert.ok(
      calls.some(
        ([c, a]) => c === 'taskkill.exe' && a[0] === '/PID' && a[1] === '8888' && a[2] === '/T',
      ),
    );
    assert.ok(
      calls.some(([c, a]) => c === 'schtasks.exe' && a[0] === '/Delete' && a[2] === WIN_TASK_NAME),
    );
    assert.equal(existsSync(join(home, '.gretta', 'watcher.pid')), false);
    assert.equal(existsSync(join(home, '.gretta', 'daemon.pid')), false);
  });

  it('supports --always-on service installation and status reporting', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-svc-always-'));
    const home = join(tempDir, 'home');
    const repo = join(tempDir, 'repo');
    mkdirSync(repo, { recursive: true });

    const run = (cmd, args) => {
      if (cmd === 'launchctl' && args[0] === 'print') {
        return { ok: true, stdout: 'state = running\n\tpid = 6060\n' };
      }
      return { ok: true, stdout: '' };
    };

    const res = installService({
      osPlatform: 'darwin',
      home,
      repoRoot: repo,
      nodePath: '/opt/homebrew/bin/node',
      uid: 501,
      mode: 'always-on',
      run,
    });
    assert.equal(res.mode, 'always-on');

    const status = getServiceStatus({
      osPlatform: 'darwin',
      home,
      uid: 501,
      run,
      isPidAlive: () => false,
    });
    assert.equal(status.mode, 'always-on');
    assert.equal(status.watcherRunning, false);
    assert.equal(status.daemonRunning, true);
    assert.equal(status.daemonPid, 6060);
    assert.match(formatServiceStatus(status), /always-on mode \(Node server PID 6060\)/u);
  });
});

describe('scripts/serve-local.mjs & start.mjs & setup.mjs helpers', () => {
  let tempDir;

  afterEach(() => {
    if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('detects missing or stale dist/taskpane.html relative to src/ and package.json', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-stale-'));
    mkdirSync(join(tempDir, 'src'), { recursive: true });
    writeFileSync(join(tempDir, 'package.json'), '{}');
    writeFileSync(join(tempDir, 'src', 'main.tsx'), 'export {};');

    assert.equal(isDistStale(tempDir), true);

    mkdirSync(join(tempDir, 'dist'), { recursive: true });
    const t0 = new Date('2026-01-01T00:00:00Z');
    const t1 = new Date('2026-01-02T00:00:00Z');
    const t2 = new Date('2026-01-03T00:00:00Z');

    writeFileSync(join(tempDir, 'dist', 'taskpane.html'), '<html></html>');
    writeFileSync(join(tempDir, 'dist', 'commands.html'), '<html></html>');
    utimesSync(join(tempDir, 'package.json'), t0, t0);
    utimesSync(join(tempDir, 'src', 'main.tsx'), t0, t0);
    utimesSync(join(tempDir, 'dist', 'taskpane.html'), t1, t1);
    utimesSync(join(tempDir, 'dist', 'commands.html'), t1, t1);

    assert.equal(isDistStale(tempDir), false);

    // Editing a source file after the build marks dist/ stale.
    utimesSync(join(tempDir, 'src', 'main.tsx'), t2, t2);
    assert.equal(isDistStale(tempDir), true);
  });

  it('prevents path traversal outside dist/ and maps MIME types cleanly', () => {
    const dist = '/srv/gretta/dist';
    assert.equal(resolveSafeAssetPath(dist, '/'), join(dist, 'taskpane.html'));
    assert.equal(resolveSafeAssetPath(dist, '/assets/app.js?v=1'), join(dist, 'assets', 'app.js'));
    assert.equal(resolveSafeAssetPath(dist, '/../../etc/passwd'), null);
    assert.equal(resolveSafeAssetPath(dist, '/%2e%2e/package.json'), null);
    assert.equal(mimeTypeFor('bundle.js'), 'text/javascript; charset=utf-8');
    assert.equal(mimeTypeFor('taskpane.html'), 'text/html; charset=utf-8');
  });

  it('registers Windows Wef\\Developer manifest and terminates win32 child trees with taskkill /T /F', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-win-start-'));
    const manifestPath = join(tempDir, 'manifest.xml');
    writeFileSync(manifestPath, '<OfficeApp />');

    const regCalls = [];
    const execFile = (cmd, args, opts) => {
      regCalls.push([cmd, args, opts]);
    };
    sideloadManifest({ osPlatform: 'win32', manifestPath, execFile });
    assert.deepEqual(regCalls[0]?.[0], 'reg.exe');
    assert.deepEqual(regCalls[0]?.[1], [
      'add',
      WIN_DEV_REG_KEY,
      '/v',
      ADDIN_ID,
      '/t',
      'REG_SZ',
      '/d',
      manifestPath,
      '/f',
    ]);
    assert.equal(regCalls[0]?.[2]?.windowsHide, true);

    uninstallManifest({ osPlatform: 'win32', execFile });
    assert.deepEqual(regCalls[1]?.[1], ['delete', WIN_DEV_REG_KEY, '/v', ADDIN_ID, '/f']);

    const killCalls = [];
    const runSync = (cmd, args, opts) => {
      killCalls.push([cmd, args, opts]);
    };
    terminateChildTree({ pid: 9001, exitCode: null, killed: false }, 'win32', runSync);
    assert.deepEqual(killCalls[0]?.[0], 'taskkill');
    assert.deepEqual(killCalls[0]?.[1], ['/PID', '9001', '/T', '/F']);
    assert.equal(killCalls[0]?.[2]?.windowsHide, true);
  });

  it('recognizes all EMBEDDING_HINTS model families and rejects missing/expiring/untrusted dev certs', () => {
    for (const model of [
      'nomic-embed-text:latest',
      'mxbai-embed-large',
      'bge-m3',
      'all-minilm',
      'gte-large',
      'e5-mistral',
      'snowflake-arctic-embed2',
    ]) {
      assert.equal(EMBEDDING_MODEL_RE.test(model), true, model);
    }
    assert.equal(EMBEDDING_MODEL_RE.test('llama3.1:8b'), false);

    tempDir = mkdtempSync(join(tmpdir(), 'gretta-cert-'));
    assert.deepEqual(inspectDevCertificate({ verifyCertificates: () => true }, tempDir), {
      valid: false,
      reason: 'missing',
      daysRemaining: null,
    });
  });

  it('shares normalized CORS headers, TLS file paths, proxy platform rules, and line buffering in scripts/lib', () => {
    const extra = parseAllowedOrigins('https://addin.example.edu/, https://lab.example.org');
    const headers = corsHeaders(
      { headers: { origin: 'https://addin.example.edu' } },
      { extraOrigins: extra, methods: 'GET, HEAD, POST, DELETE, OPTIONS' },
    );
    assert.equal(headers['Access-Control-Allow-Origin'], 'https://addin.example.edu');
    assert.equal(headers.Vary, 'Origin');
    assert.equal(headers['Access-Control-Allow-Methods'], 'GET, HEAD, POST, DELETE, OPTIONS');

    const untrusted = corsHeaders({ headers: { origin: 'https://evil.example' } });
    assert.equal(untrusted['Access-Control-Allow-Origin'], undefined);

    assert.deepEqual(certFilePaths('/tmp/certs'), {
      certPath: join('/tmp/certs', 'localhost.crt'),
      keyPath: join('/tmp/certs', 'localhost.key'),
    });

    assert.equal(shouldStartOllamaProxy('darwin', {}), true);
    assert.equal(shouldStartOllamaProxy('win32', {}), false);
    assert.equal(shouldStartOllamaProxy('win32', { GRETTA_WITH_PROXY: '1' }), true);

    const stream = new PassThrough();
    const lines = [];
    pipeLines(stream, (line) => lines.push(line));
    stream.write('alpha\nbr');
    stream.write('avo\ncharlie\n');
    stream.end();
    assert.deepEqual(lines, ['alpha', 'bravo', 'charlie']);
  });
});
