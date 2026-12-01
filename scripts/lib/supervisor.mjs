import { spawn, spawnSync } from 'node:child_process';
import { platform } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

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

/** Buffers `stream` chunks and invokes `onLine` for each newline-delimited line. */
export function pipeLines(stream, onLine) {
  if (!stream) return;
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) onLine(line);
  });
}

export function shouldStartOllamaProxy(osPlatform = platform(), env = process.env) {
  return osPlatform === 'darwin' || env.GRETTA_WITH_PROXY === '1';
}

/**
 * Creates a child-process supervisor with line-buffered log forwarding,
 * unexpected-exit / spawn-error escalation, and SIGINT/SIGTERM/SIGHUP teardown.
 */
export function createProcessSupervisor({
  cwd,
  osPlatform = platform(),
  env = process.env,
  exitDelayMs = 350,
  onShutdown,
  onChildError,
  onUnexpectedExit,
}) {
  const isWindows = osPlatform === 'win32';
  const children = [];
  let shuttingDown = false;

  const terminateAll = () => {
    for (const child of children) {
      terminateChildTree(child, osPlatform);
    }
  };

  const shutdown = (code) => {
    if (shuttingDown) return;
    shuttingDown = true;
    onShutdown?.(code);
    terminateAll();
    setTimeout(() => {
      process.exit(code);
    }, exitDelayMs);
  };

  const registerSignals = () => {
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
  };

  const launch = ({
    label,
    displayName = label,
    command = process.execPath,
    args,
    onStdoutLine,
    onStderrLine,
  }) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWindows,
      windowsHide: true,
    });
    children.push(child);

    if (onStdoutLine) pipeLines(child.stdout, onStdoutLine);
    if (onStderrLine) pipeLines(child.stderr, onStderrLine);

    child.on('error', (error) => {
      if (shuttingDown) return;
      if (onChildError) {
        onChildError(label, displayName, error);
      } else {
        shutdown(1);
      }
    });

    child.on('exit', (code) => {
      if (shuttingDown) return;
      onUnexpectedExit?.(label, displayName, code);
      shutdown(1);
    });

    return child;
  };

  const launchCompanions = ({
    repoRoot = cwd,
    watchKb = false,
    proxyDisplayName = 'proxy',
    kbDisplayName = 'kb',
    logHandlersFor,
  }) => {
    if (shouldStartOllamaProxy(osPlatform, env)) {
      launch({
        label: 'proxy',
        displayName: proxyDisplayName,
        args: [join(repoRoot, 'scripts', 'ollama-https-proxy.mjs')],
        ...logHandlersFor('proxy'),
      });
    }
    launch({
      label: 'kb',
      displayName: kbDisplayName,
      args: [
        ...(watchKb ? ['--watch'] : []),
        '--experimental-strip-types',
        join(repoRoot, 'scripts', 'kb', 'server.mts'),
      ],
      ...logHandlersFor('kb'),
    });
  };

  return {
    get isShuttingDown() {
      return shuttingDown;
    },
    launch,
    launchCompanions,
    registerSignals,
    shutdown,
    terminateAll,
  };
}
