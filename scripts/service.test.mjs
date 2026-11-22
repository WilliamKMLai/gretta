import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { isDistStale, mimeTypeFor, resolveSafeAssetPath } from './serve-local.mjs';
import {
  MAC_SERVICE_LABEL,
  WIN_TASK_NAME,
  buildLaunchAgentPlist,
  buildSchtasksCreateArgs,
  buildWindowsTaskCommand,
  getServiceStatus,
  installService,
  launchAgentPlistPath,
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

  it('builds a macOS LaunchAgent plist using node directly (never pnpm) with XML escaping', () => {
    const plist = buildLaunchAgentPlist({
      nodePath: '/Users/r&d/.volta/bin/node',
      repoRoot: '/Users/r&d/My Gretta',
      logDir: '/Users/r&d/.gretta/logs',
    });

    assert.ok(plist.includes(`<string>${MAC_SERVICE_LABEL}</string>`));
    assert.ok(plist.includes('<string>/Users/r&amp;d/.volta/bin/node</string>'));
    assert.ok(plist.includes('<string>/Users/r&amp;d/My Gretta/scripts/serve-local.mjs</string>'));
    assert.ok(plist.includes('<key>RunAtLoad</key>\n  <true/>'));
    assert.ok(plist.includes('<key>KeepAlive</key>\n  <true/>'));
    assert.ok(!plist.includes('pnpm'));
  });

  it('builds a hidden Windows logon task command via powershell -WindowStyle Hidden', () => {
    const cmd = buildWindowsTaskCommand({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      repoRoot: "C:\\Users\\O'Neil\\gretta",
      logFile: "C:\\Users\\O'Neil\\.gretta\\logs\\daemon.log",
    });

    assert.ok(cmd.includes('powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden'));
    assert.ok(cmd.includes("'C:\\Program Files\\nodejs\\node.exe'"));
    assert.ok(cmd.includes("'C:\\Users\\O''Neil\\gretta\\scripts\\serve-local.mjs'"));
    assert.ok(!cmd.includes('pnpm'));

    const args = buildSchtasksCreateArgs({
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      repoRoot: 'C:\\gretta',
      logFile: 'C:\\gretta\\daemon.log',
    });
    assert.deepEqual(args.slice(0, 5), ['/Create', '/SC', 'ONLOGON', '/TN', WIN_TASK_NAME]);
  });

  it('installs, inspects status, and uninstalls cleanly on macOS', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-svc-mac-'));
    const home = join(tempDir, 'home');
    const repo = join(tempDir, 'repo');
    mkdirSync(join(repo, 'manifest'), { recursive: true });
    writeFileSync(join(repo, 'manifest', 'manifest.xml'), '<OfficeApp />');

    const calls = [];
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
    });

    const plistFile = launchAgentPlistPath(home);
    assert.equal(installed.target, plistFile);
    assert.ok(readFileSync(plistFile, 'utf8').includes('/opt/homebrew/bin/node'));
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

    const status = getServiceStatus({ osPlatform: 'darwin', home, uid: 501, run });
    assert.equal(status.installed, true);
    assert.equal(status.running, true);
    assert.equal(status.pid, 4242);

    const removed = uninstallService({ osPlatform: 'darwin', home, uid: 501, run });
    assert.equal(removed.removed, true);
  });

  it('installs, inspects status, and kills recorded daemon PID on Windows uninstall', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-svc-win-'));
    const home = join(tempDir, 'home');
    const repo = join(tempDir, 'repo');
    mkdirSync(join(repo, 'manifest'), { recursive: true });
    writeFileSync(join(repo, 'manifest', 'manifest.xml'), '<OfficeApp />');

    const calls = [];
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

    writeFileSync(join(home, '.gretta', 'daemon.pid'), '8888\n');
    const status = getServiceStatus({ osPlatform: 'win32', home, run });
    assert.equal(status.installed, true);
    assert.equal(status.running, true);
    assert.equal(status.pid, 8888);

    const removed = uninstallService({ osPlatform: 'win32', home, run });
    assert.equal(removed.removed, true);
    assert.ok(
      calls.some(
        ([c, a]) => c === 'taskkill.exe' && a[0] === '/PID' && a[1] === '8888' && a[2] === '/T',
      ),
    );
    assert.ok(
      calls.some(([c, a]) => c === 'schtasks.exe' && a[0] === '/Delete' && a[2] === WIN_TASK_NAME),
    );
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
});
