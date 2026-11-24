import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const { afterEach, describe, it } = process.env.VITEST
  ? await import('vitest')
  : await import('node:test');

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const watchShPath = join(repoRoot, 'scripts', 'word-watch.sh');
const watchPs1Path = join(repoRoot, 'scripts', 'word-watch.ps1');

function writeExecutable(filePath, lines) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
  chmodSync(filePath, 0o755);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate, { timeoutMs = 3000, intervalMs = 20, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(intervalMs);
  }
  throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for ${label}`);
}

describe('scripts/word-watch.sh & scripts/word-watch.ps1 — Word process lifecycle watcher', () => {
  let tempDir;
  const activeChildren = [];

  afterEach(async () => {
    while (activeChildren.length > 0) {
      const child = activeChildren.pop();
      if (child && child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore already-exited child.
        }
        await Promise.race([
          new Promise((resolveExit) => child.once('exit', resolveExit)),
          delay(500),
        ]);
        if (child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore.
          }
        }
      }
    }
    if (tempDir !== undefined) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it('keeps executable mode, LF endings, .gitattributes coverage, valid Bash 3.2 syntax, and clean PowerShell watcher structure', () => {
    assert.equal(existsSync(watchShPath), true);
    const shMode = statSync(watchShPath).mode;
    assert.notEqual(shMode & 0o111, 0, 'Expected executable permission on scripts/word-watch.sh');

    const shContent = readFileSync(watchShPath, 'utf8');
    assert.equal(shContent.includes('\r\n'), false, 'Expected LF line endings in word-watch.sh');

    const bashCheck = spawnSync('bash', ['-n', watchShPath], { encoding: 'utf8' });
    assert.equal(bashCheck.status, 0, bashCheck.stderr);
    if (existsSync('/bin/bash')) {
      const stockBashCheck = spawnSync('/bin/bash', ['-n', watchShPath], { encoding: 'utf8' });
      assert.equal(stockBashCheck.status, 0, stockBashCheck.stderr);
    }

    assert.equal(existsSync(watchPs1Path), true);
    const ps1Bytes = readFileSync(watchPs1Path);
    assert.equal(
      ps1Bytes[0] === 0xef && ps1Bytes[1] === 0xbb && ps1Bytes[2] === 0xbf,
      false,
      'Expected no UTF-8 BOM in scripts/word-watch.ps1',
    );
    const ps1Content = ps1Bytes.toString('utf8');
    assert.match(
      ps1Content,
      /Get-Process\s+-Name\s+\$WordProcessName\s+-ErrorAction\s+SilentlyContinue/u,
    );
    assert.match(ps1Content, /'WINWORD'/u);
    assert.match(ps1Content, /taskkill\.exe\s+\/PID/u);
    assert.match(ps1Content, /-WindowStyle\s+Hidden/u);
    assert.match(ps1Content, /watcher\.pid/u);

    const gitattributes = readFileSync(join(repoRoot, '.gitattributes'), 'utf8');
    assert.match(gitattributes, /^\*\.sh\s+text\s+eol=lf$/mu);
  });

  it('manages full Word lifecycle: closed (0 spawns) -> open -> brief <0.2s flicker -> close past grace -> reopen -> watcher SIGTERM', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-word-watch-'));
    const mockBin = join(tempDir, 'mock-bin');
    const stateDir = join(tempDir, 'state');
    const wordOpenFlag = join(tempDir, 'word-is-open');
    const eventsLog = join(tempDir, 'events.log');
    const pgrepLog = join(tempDir, 'pgrep.log');
    const fakeServeScript = join(tempDir, 'serve-local.mjs');

    mkdirSync(stateDir, { recursive: true });
    writeFileSync(eventsLog, '', 'utf8');
    writeFileSync(pgrepLog, '', 'utf8');
    writeFileSync(fakeServeScript, '// stub serve-local.mjs\n', 'utf8');

    // Stub `pgrep`: enforces `-x "Microsoft Word"` and checks `wordOpenFlag`.
    writeExecutable(join(mockBin, 'pgrep'), [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'if [ "${1:-}" != "-x" ] || [ "${2:-}" != "Microsoft Word" ]; then',
      `  printf 'BAD_PGREP:%s\\n' "$*" >> "${pgrepLog}"`,
      '  exit 2',
      'fi',
      `if [ -f "${wordOpenFlag}" ]; then`,
      `  printf 'OPEN\\n' >> "${pgrepLog}"`,
      '  echo "55555"',
      '  exit 0',
      'fi',
      `printf 'CLOSED\\n' >> "${pgrepLog}"`,
      'exit 1',
    ]);

    // Stub `node`: records spawn, writes daemon.pid, and cleans up cleanly on SIGTERM.
    const mockNode = join(mockBin, 'node');
    writeExecutable(mockNode, [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `printf 'SPAWN:%s:%s\\n' "$$" "$*" >> "${eventsLog}"`,
      'printf \'%s\\n\' "$$" > "${GRETTA_STATE_DIR}/daemon.pid"',
      'on_term() {',
      `  printf 'SIGTERM:%s\\n' "$$" >> "${eventsLog}"`,
      '  rm -f "${GRETTA_STATE_DIR}/daemon.pid"',
      '  exit 0',
      '}',
      'trap on_term TERM INT HUP',
      'while true; do',
      '  sleep 0.05 &',
      '  wait $! 2>/dev/null || true',
      'done',
    ]);

    const watcher = spawn('/bin/bash', [watchShPath, mockNode, fakeServeScript], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        HOME: tempDir,
        PATH: `${mockBin}:/usr/bin:/bin`,
        GRETTA_STATE_DIR: stateDir,
        GRETTA_WATCH_POLL_SEC: '0.1',
        GRETTA_WATCH_STOP_GRACE_SEC: '0.2',
      },
    });
    activeChildren.push(watcher);

    let watcherLogs = '';
    watcher.stdout.on('data', (chunk) => {
      watcherLogs += chunk.toString();
    });
    watcher.stderr.on('data', (chunk) => {
      watcherLogs += chunk.toString();
    });

    const watcherPidFile = join(stateDir, 'watcher.pid');
    const daemonPidFile = join(stateDir, 'daemon.pid');

    const readEvents = () =>
      readFileSync(eventsLog, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0);
    const readPgrepPolls = () =>
      readFileSync(pgrepLog, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0);

    // (1) Word closed -> watcher records watcher.pid and performs 0 Node spawns across multiple polls.
    await waitFor(
      () =>
        existsSync(watcherPidFile) && readPgrepPolls().filter((l) => l === 'CLOSED').length >= 3,
      { label: 'initial closed polls' },
    );
    assert.equal(readFileSync(watcherPidFile, 'utf8').trim(), String(watcher.pid));
    assert.equal(existsSync(daemonPidFile), false);
    assert.deepEqual(readEvents(), []);
    assert.equal(
      readPgrepPolls().some((l) => l.startsWith('BAD_PGREP:')),
      false,
      'Expected pgrep to be called strictly with -x "Microsoft Word"',
    );

    // (2) Word opens -> Node server starts automatically.
    writeFileSync(wordOpenFlag, '1', 'utf8');
    const firstDaemonPid = await waitFor(
      () => {
        if (!existsSync(daemonPidFile)) return 0;
        const pid = Number(readFileSync(daemonPidFile, 'utf8').trim());
        return isPidAlive(pid) ? pid : 0;
      },
      { label: 'first daemon spawn on Word open' },
    );

    assert.equal(readEvents().filter((e) => e.startsWith('SPAWN:')).length, 1);
    assert.ok(readEvents()[0]?.startsWith(`SPAWN:${String(firstDaemonPid)}:`));

    // (3) Brief <0.2s Word flicker within grace window -> server stays up without restart.
    const closedCountBeforeFlicker = readPgrepPolls().filter((l) => l === 'CLOSED').length;
    rmSync(wordOpenFlag, { force: true });
    // Wait until watcher observes 1 closed poll (well under the 0.2s grace window), then reopen immediately.
    await waitFor(
      () => readPgrepPolls().filter((l) => l === 'CLOSED').length > closedCountBeforeFlicker,
      { timeoutMs: 150, intervalMs: 10, label: 'flicker closed poll observation' },
    );
    writeFileSync(wordOpenFlag, '1', 'utf8');

    const openCountAfterFlicker = readPgrepPolls().filter((l) => l === 'OPEN').length;
    await waitFor(
      () => readPgrepPolls().filter((l) => l === 'OPEN').length >= openCountAfterFlicker + 3,
      { label: 'polls after brief Word flicker' },
    );
    assert.equal(
      isPidAlive(firstDaemonPid),
      true,
      'Expected first daemon PID to stay alive across brief flicker',
    );
    assert.equal(readFileSync(daemonPidFile, 'utf8').trim(), String(firstDaemonPid));
    assert.equal(readEvents().filter((e) => e.startsWith('SPAWN:')).length, 1);
    assert.equal(readEvents().filter((e) => e.startsWith('SIGTERM:')).length, 0);

    // (4) Word closes past grace window (>= 0.2s) -> Node server receives SIGTERM and stops cleanly.
    rmSync(wordOpenFlag, { force: true });
    await waitFor(
      () =>
        readEvents().includes(`SIGTERM:${String(firstDaemonPid)}`) &&
        !existsSync(daemonPidFile) &&
        !isPidAlive(firstDaemonPid),
      { label: 'daemon SIGTERM shutdown after Word closes past grace window' },
    );
    assert.equal(
      isPidAlive(watcher.pid),
      true,
      'Watcher itself must stay running when Word closes',
    );
    assert.equal(existsSync(watcherPidFile), true);

    // (5) Word reopens -> Node server starts again with a fresh PID.
    writeFileSync(wordOpenFlag, '1', 'utf8');
    const secondDaemonPid = await waitFor(
      () => {
        if (!existsSync(daemonPidFile)) return 0;
        const pid = Number(readFileSync(daemonPidFile, 'utf8').trim());
        return pid !== firstDaemonPid && isPidAlive(pid) ? pid : 0;
      },
      { label: 'second daemon spawn on Word reopen' },
    );

    assert.notEqual(secondDaemonPid, firstDaemonPid);
    assert.equal(readEvents().filter((e) => e.startsWith('SPAWN:')).length, 2);

    // (6) Watcher SIGTERM stops active child cleanly and removes both PID files.
    const exitPromise = new Promise((resolveExit) => {
      watcher.once('exit', (code, signal) => resolveExit({ code, signal }));
    });
    watcher.kill('SIGTERM');
    const exitResult = await exitPromise;

    assert.equal(exitResult.code, 0, `Watcher logs:\n${watcherLogs}`);
    assert.ok(readEvents().includes(`SIGTERM:${String(secondDaemonPid)}`));
    assert.equal(isPidAlive(secondDaemonPid), false);
    assert.equal(existsSync(daemonPidFile), false);
    assert.equal(existsSync(watcherPidFile), false);
    assert.match(watcherLogs, /starting GRETTA local server/u);
    assert.match(watcherLogs, /stopping GRETTA local server/u);
  });

  it('escalates to SIGKILL and cleans up leftover daemon.pid when a hung child ignores SIGTERM', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-word-watch-kill-'));
    const mockBin = join(tempDir, 'mock-bin');
    const stateDir = join(tempDir, 'state');
    const wordOpenFlag = join(tempDir, 'word-is-open');
    const fakeServeScript = join(tempDir, 'serve-local.mjs');

    mkdirSync(stateDir, { recursive: true });
    writeFileSync(wordOpenFlag, '1', 'utf8');
    writeFileSync(fakeServeScript, '// stub\n', 'utf8');

    writeExecutable(join(mockBin, 'pgrep'), [
      '#!/usr/bin/env bash',
      `[ -f "${wordOpenFlag}" ] && { echo 55555; exit 0; } || exit 1`,
    ]);

    const mockNode = join(mockBin, 'node');
    writeExecutable(mockNode, [
      '#!/usr/bin/env bash',
      'printf \'%s\\n\' "$$" > "${GRETTA_STATE_DIR}/daemon.pid"',
      'trap "" TERM',
      'while true; do sleep 0.2; done',
    ]);

    const watcher = spawn('/bin/bash', [watchShPath, mockNode, fakeServeScript], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        HOME: tempDir,
        PATH: `${mockBin}:/usr/bin:/bin`,
        GRETTA_STATE_DIR: stateDir,
        GRETTA_WATCH_POLL_SEC: '0.08',
        GRETTA_WATCH_STOP_GRACE_SEC: '0.08',
        GRETTA_WATCH_KILL_TIMEOUT_SEC: '0.2',
      },
    });
    activeChildren.push(watcher);

    const daemonPidFile = join(stateDir, 'daemon.pid');
    const hungPid = await waitFor(
      () => {
        if (!existsSync(daemonPidFile)) return 0;
        const pid = Number(readFileSync(daemonPidFile, 'utf8').trim());
        return isPidAlive(pid) ? pid : 0;
      },
      { label: 'hung daemon startup' },
    );

    rmSync(wordOpenFlag, { force: true });
    await waitFor(() => !isPidAlive(hungPid) && !existsSync(daemonPidFile), {
      timeoutMs: 3000,
      label: 'SIGKILL escalation and daemon.pid removal',
    });

    watcher.kill('SIGTERM');
    await new Promise((resolveExit) => watcher.once('exit', resolveExit));
  });
});
