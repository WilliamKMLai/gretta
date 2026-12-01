import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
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
import { fileURLToPath } from 'node:url';
import { isSupportedNodeVersion, parseSetupArgs } from './setup.mjs';

const { afterEach, describe, it } = process.env.VITEST
  ? await import('vitest')
  : await import('node:test');

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const installScriptPath = join(repoRoot, 'scripts', 'install-mac.sh');
const commandLauncherPath = join(repoRoot, 'Install GRETTA.command');

function writeExecutable(filePath, lines) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
  chmodSync(filePath, 0o755);
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function runInstaller(args, envOverrides = {}, scriptPath = installScriptPath) {
  return spawnSync('bash', [scriptPath, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    input: '',
    timeout: 5000,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      HOME: envOverrides.HOME ?? tmpdir(),
      PATH: envOverrides.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin',
      TMPDIR: envOverrides.TMPDIR ?? tmpdir(),
      NO_COLOR: '1',
      GRETTA_TEST_UNAME_S: 'Darwin',
      GRETTA_TEST_UNAME_M: 'arm64',
      GRETTA_SYSTEM_BIN_DIRS: '',
      GRETTA_POLL_INTERVAL_SEC: '0.02',
      GRETTA_NO_OPEN_WORD: '1',
      ...envOverrides,
    },
  });
}

/** Creates a minimal fake repo root with package.json, setup.mjs, and service.mjs stubs. */
function createFakeRepo(baseDir) {
  const fakeRepo = join(baseDir, 'repo');
  mkdirSync(join(fakeRepo, 'scripts'), { recursive: true });
  writeFileSync(
    join(fakeRepo, 'package.json'),
    JSON.stringify({ name: 'gretta-test', packageManager: 'pnpm@11.13.1' }, null, 2),
    'utf8',
  );
  writeFileSync(join(fakeRepo, 'scripts', 'setup.mjs'), '// stub setup.mjs\n', 'utf8');
  writeFileSync(join(fakeRepo, 'scripts', 'service.mjs'), '// stub service.mjs\n', 'utf8');
  return fakeRepo;
}

/** Creates a genuine `.tar.gz` containing `node-v22.14.0-darwin-arm64/bin/{node,corepack}`. */
function buildPortableNodeTarball(workDir, logFile) {
  const archiveStage = join(workDir, 'node-archive-stage');
  const rootDir = join(archiveStage, 'node-v22.14.0-darwin-arm64', 'bin');
  mkdirSync(rootDir, { recursive: true });

  writeExecutable(join(rootDir, 'node'), [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'if [ "${1:-}" = "--version" ]; then',
    '  echo "v22.14.0"',
    '  exit 0',
    'fi',
    `printf 'node:%s:%s\\n' "$0" "$*" >> "${logFile}"`,
  ]);

  writeExecutable(join(rootDir, 'corepack'), [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `printf 'corepack:%s\\n' "$*" >> "${logFile}"`,
    'if [ "${1:-}" = "enable" ] && [ "${2:-}" = "--install-directory" ] && [ -n "${3:-}" ]; then',
    '  mkdir -p "$3"',
    '  cat > "$3/pnpm" <<\'EOS\'',
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'if [ "${1:-}" = "--version" ]; then echo "11.13.1"; exit 0; fi',
    `printf 'pnpm:%s\\n' "$*" >> "${logFile}"`,
    'EOS',
    '  chmod +x "$3/pnpm"',
    'fi',
  ]);

  const tarballPath = join(workDir, 'node-v22.14.0-darwin-arm64.tar.gz');
  execFileSync('tar', ['-czf', tarballPath, '-C', archiveStage, 'node-v22.14.0-darwin-arm64']);
  return { tarballPath, sha256: sha256File(tarballPath) };
}

describe('scripts/install-mac.sh & Install GRETTA.command', () => {
  let tempDir;

  afterEach(() => {
    if (tempDir !== undefined) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it('keeps executable permissions, LF line endings, .gitattributes rules, and valid bash syntax', () => {
    const wordWatchScriptPath = join(repoRoot, 'scripts', 'word-watch.sh');
    for (const filePath of [installScriptPath, commandLauncherPath, wordWatchScriptPath]) {
      assert.equal(existsSync(filePath), true, `Expected ${filePath} to exist`);
      const mode = statSync(filePath).mode;
      assert.notEqual(mode & 0o111, 0, `Expected executable bit on ${filePath}`);
      const content = readFileSync(filePath, 'utf8');
      assert.equal(content.includes('\r\n'), false, `Expected LF line endings in ${filePath}`);

      const syntax = spawnSync('bash', ['-n', filePath], { encoding: 'utf8' });
      assert.equal(syntax.status, 0, syntax.stderr);

      if (existsSync('/bin/bash')) {
        const stockSyntax = spawnSync('/bin/bash', ['-n', filePath], { encoding: 'utf8' });
        assert.equal(stockSyntax.status, 0, stockSyntax.stderr);
      }
    }

    const gitattributes = readFileSync(join(repoRoot, '.gitattributes'), 'utf8');
    assert.match(gitattributes, /^\*\.sh\s+text\s+eol=lf$/mu);
    assert.match(gitattributes, /^\*\.command\s+text\s+eol=lf$/mu);

    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    assert.equal(pkg.scripts['install:mac'], 'bash scripts/install-mac.sh');
  });

  it('validates Node >= 22.13 version helper and --certs-only CLI flag in setup.mjs', () => {
    assert.equal(isSupportedNodeVersion('18.20.4'), false);
    assert.equal(isSupportedNodeVersion('v20.17.0'), false);
    assert.equal(isSupportedNodeVersion('22.12.9'), false);
    assert.equal(isSupportedNodeVersion('22.13.0'), true);
    assert.equal(isSupportedNodeVersion('v22.14.0'), true);
    assert.equal(isSupportedNodeVersion('v24.1.0'), true);
    assert.equal(isSupportedNodeVersion('invalid'), false);
    assert.deepEqual(parseSetupArgs([]), { certsOnly: false });
    assert.deepEqual(parseSetupArgs(['--certs-only']), { certsOnly: true });
    assert.throws(() => parseSetupArgs(['--bogus']), /Unknown option/u);
  });

  it('prints usage for --help, rejects unknown flags, and guards against non-Darwin hosts', () => {
    const helpRes = runInstaller(['--help']);
    assert.equal(helpRes.status, 0, helpRes.stderr);
    assert.match(helpRes.stdout, /GRETTA macOS Bootstrapper/u);
    assert.match(helpRes.stdout, /--skip-models/u);
    assert.match(helpRes.stdout, /--no-service/u);
    assert.match(helpRes.stdout, /--dry-run/u);

    const badFlag = runInstaller(['--unknown-option']);
    assert.equal(badFlag.status, 2);
    assert.match(badFlag.stderr, /Unknown option "--unknown-option"/u);

    const linuxRes = runInstaller(['--dry-run'], { GRETTA_TEST_UNAME_S: 'Linux' });
    assert.equal(linuxRes.status, 1);
    assert.match(linuxRes.stderr, /only supports macOS/u);
  });

  it('supports --dry-run on a zero-dependency stock Mac without mutating HOME', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-mac-dry-'));
    const homeDir = join(tempDir, 'home');
    const appsDir = join(tempDir, 'Apps');
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(join(appsDir, 'Microsoft Word.app'), { recursive: true });

    const res = runInstaller(['--dry-run'], {
      HOME: homeDir,
      TMPDIR: tempDir,
      PATH: '/usr/bin:/bin',
      GRETTA_SYSTEM_APPS_DIR: appsDir,
    });

    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Running in --dry-run mode/u);
    assert.match(res.stdout, /SHASUMS256\.txt/u);
    assert.match(res.stdout, /corepack enable --install-directory/u);
    assert.match(res.stdout, /Ollama-darwin\.zip/u);
    assert.match(res.stdout, /service\.mjs install/u);
    assert.match(res.stdout, /Microsoft Word\.app/u);
    assert.equal(existsSync(join(homeDir, '.gretta')), false);
  });

  it('rejects a Node tarball with a mismatched SHA-256 checksum BEFORE extracting', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-mac-sha-'));
    const homeDir = join(tempDir, 'home');
    const mockBin = join(tempDir, 'mock-bin');
    const fakeRepo = createFakeRepo(tempDir);
    const logFile = join(tempDir, 'calls.log');
    mkdirSync(homeDir, { recursive: true });

    const { tarballPath } = buildPortableNodeTarball(tempDir, logFile);
    const expectedHash = 'a'.repeat(64);
    const wrongHash = 'b'.repeat(64);

    writeExecutable(join(mockBin, 'curl'), [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'out=""',
      'url=""',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      '    -o) out="$2"; shift 2 ;;',
      '    http://*|https://*) url="$1"; shift ;;',
      '    *) shift ;;',
      '  esac',
      'done',
      'case "$url" in',
      '  */SHASUMS256.txt)',
      `    printf '%s  node-v22.14.0-darwin-arm64.tar.gz\\n' "${expectedHash}" > "$out"`,
      '    ;;',
      '  */node-v22.14.0-darwin-arm64.tar.gz)',
      `    cp "${tarballPath}" "$out"`,
      '    ;;',
      '  *) exit 22 ;;',
      'esac',
    ]);

    writeExecutable(join(mockBin, 'shasum'), [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `printf '%s  %s\\n' "${wrongHash}" "\${3:-tarball}"`,
    ]);

    const res = runInstaller(['--yes'], {
      HOME: homeDir,
      TMPDIR: tempDir,
      PATH: `${mockBin}:/usr/bin:/bin`,
      GRETTA_REPO_ROOT: fakeRepo,
      GRETTA_SYSTEM_APPS_DIR: join(tempDir, 'EmptyApps'),
    });

    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /SHA-256 checksum verification FAILED/u);
    assert.equal(existsSync(join(homeDir, '.gretta', 'node')), false);
  });

  it('bootstraps portable Node + zero-sudo pnpm + Ollama.app + models + LaunchAgent end-to-end', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-mac-e2e-'));
    const homeDir = join(tempDir, 'home');
    const mockBin = join(tempDir, 'mock-bin');
    const fakeRepo = createFakeRepo(tempDir);
    const nonWritableApps = join(tempDir, 'SystemApps');
    const logFile = join(tempDir, 'calls.log');
    const stateDir = join(tempDir, 'state');

    mkdirSync(homeDir, { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(join(nonWritableApps, 'Microsoft Word.app'), { recursive: true });
    chmodSync(nonWritableApps, 0o555);
    writeFileSync(logFile, '', 'utf8');

    const { tarballPath, sha256 } = buildPortableNodeTarball(tempDir, logFile);

    // Put a too-old system node (v18.20.0) in PATH to prove fallback to portable Node v22.
    writeExecutable(join(mockBin, 'node'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "v18.20.0"; exit 0; fi',
      'exit 1',
    ]);

    writeExecutable(join(mockBin, 'shasum'), [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `printf '%s  %s\\n' "${sha256}" "\${3:-tarball}"`,
    ]);

    const dummyZip = join(tempDir, 'dummy-ollama.zip');
    writeFileSync(dummyZip, 'PK-stub', 'utf8');

    writeExecutable(join(mockBin, 'ditto'), [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'dest="$4"',
      'mkdir -p "$dest/Ollama.app/Contents/Resources"',
      'cat > "$dest/Ollama.app/Contents/Resources/ollama" <<\'EOS\'',
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `printf 'ollama:%s\\n' "$*" >> "${logFile}"`,
      'if [ "${1:-}" = "--version" ]; then echo "ollama version is 0.6.2"; exit 0; fi',
      'if [ "${1:-}" = "list" ]; then printf "NAME\\tID\\tSIZE\\tMODIFIED\\n"; exit 0; fi',
      'exit 0',
      'EOS',
      'chmod +x "$dest/Ollama.app/Contents/Resources/ollama"',
    ]);

    writeExecutable(join(mockBin, 'open'), [
      '#!/usr/bin/env bash',
      `printf 'open:%s\\n' "$*" >> "${logFile}"`,
      'exit 0',
    ]);

    writeExecutable(join(mockBin, 'pgrep'), ['#!/usr/bin/env bash', 'exit 1']);

    writeExecutable(join(mockBin, 'curl'), [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'out=""',
      'url=""',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      '    -o) out="$2"; shift 2 ;;',
      '    --max-time|--proto) shift 2 ;;',
      '    http://*|https://*) url="$1"; shift ;;',
      '    *) shift ;;',
      '  esac',
      'done',
      'case "$url" in',
      '  */SHASUMS256.txt)',
      `    printf '%s  node-v22.14.0-darwin-arm64.tar.gz\\n' "${sha256}" > "$out"`,
      '    ;;',
      '  */node-v22.14.0-darwin-arm64.tar.gz)',
      `    cp "${tarballPath}" "$out"`,
      '    ;;',
      '  */Ollama-darwin.zip)',
      `    cp "${dummyZip}" "$out"`,
      '    ;;',
      '  http://127.0.0.1:11434/api/version)',
      `    if [ ! -f "${stateDir}/ollama-polled" ]; then`,
      `      touch "${stateDir}/ollama-polled"`,
      '      exit 7',
      '    fi',
      '    printf \'{"version":"0.6.2"}\'',
      '    ;;',
      '  https://127.0.0.1:3000/taskpane.html)',
      `    if [ ! -f "${stateDir}/pane-polled" ]; then`,
      `      touch "${stateDir}/pane-polled"`,
      '      exit 7',
      '    fi',
      '    printf "<html></html>"',
      '    ;;',
      '  https://127.0.0.1:11436/health)',
      '    printf \'{"ok":true}\'',
      '    ;;',
      '  *) exit 22 ;;',
      'esac',
    ]);

    try {
      const res = runInstaller(['--yes'], {
        HOME: homeDir,
        TMPDIR: tempDir,
        PATH: `${mockBin}:/usr/bin:/bin`,
        GRETTA_REPO_ROOT: fakeRepo,
        GRETTA_SYSTEM_APPS_DIR: nonWritableApps,
        GRETTA_NO_OPEN_WORD: '0',
      });

      assert.equal(res.status, 0, `STDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);

      const portableNode = join(homeDir, '.gretta', 'node', 'bin', 'node');
      assert.equal(existsSync(portableNode), true);
      assert.equal(existsSync(join(homeDir, '.gretta', 'bin', 'pnpm')), true);
      assert.equal(existsSync(join(homeDir, 'Applications', 'Ollama.app')), true);

      const calls = readFileSync(logFile, 'utf8');
      assert.match(calls, /corepack:enable --install-directory .*\.gretta\/bin/u);
      assert.match(calls, /corepack:prepare pnpm@11\.13\.1 --activate/u);
      assert.match(calls, /pnpm:install/u);
      assert.match(calls, /ollama:pull llama3\.1:8b/u);
      assert.match(calls, /ollama:pull nomic-embed-text/u);
      assert.ok(
        calls.includes(
          `node:${portableNode}:${join(fakeRepo, 'scripts', 'setup.mjs')} --certs-only`,
        ),
        `Expected setup.mjs --certs-only via portable node in:\n${calls}`,
      );
      assert.ok(
        calls.includes(`node:${portableNode}:${join(fakeRepo, 'scripts', 'service.mjs')} install`),
        `Expected service.mjs install via portable node in:\n${calls}`,
      );
      assert.match(calls, /open:-a .*Microsoft Word\.app/u);
    } finally {
      chmodSync(nonWritableApps, 0o755);
    }
  });

  it('reuses existing ~/.gretta/node fallback and honors --skip-models and --no-service', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-mac-flags-'));
    const homeDir = join(tempDir, 'home');
    const mockBin = join(tempDir, 'mock-bin');
    const fakeRepo = createFakeRepo(tempDir);
    const logFile = join(tempDir, 'calls.log');
    writeFileSync(logFile, '', 'utf8');

    // Pre-install portable Node >= 22.13 in ~/.gretta/node/bin/node while PATH has Node v20.10.0.
    const portableNode = join(homeDir, '.gretta', 'node', 'bin', 'node');
    writeExecutable(portableNode, [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "v22.15.0"; exit 0; fi',
      `printf 'portable-node:%s\\n' "$*" >> "${logFile}"`,
    ]);

    writeExecutable(join(mockBin, 'node'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "v20.10.0"; exit 0; fi',
      'exit 1',
    ]);

    writeExecutable(join(mockBin, 'pnpm'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "11.13.1"; exit 0; fi',
      `printf 'pnpm:%s\\n' "$*" >> "${logFile}"`,
    ]);

    writeExecutable(join(mockBin, 'ollama'), [
      '#!/usr/bin/env bash',
      `printf 'ollama:%s\\n' "$*" >> "${logFile}"`,
      'if [ "${1:-}" = "--version" ]; then echo "ollama version is 0.6.2"; exit 0; fi',
    ]);

    writeExecutable(join(mockBin, 'curl'), [
      '#!/usr/bin/env bash',
      `printf 'curl:%s\\n' "$*" >> "${logFile}"`,
      'case "$*" in',
      '  *11434/api/version*) printf \'{"version":"0.6.2"}\'; exit 0 ;;',
      '  *) exit 22 ;;',
      'esac',
    ]);

    const res = runInstaller(['--yes', '--skip-models', '--no-service'], {
      HOME: homeDir,
      TMPDIR: tempDir,
      PATH: `${mockBin}:/usr/bin:/bin`,
      GRETTA_REPO_ROOT: fakeRepo,
      GRETTA_SYSTEM_APPS_DIR: join(tempDir, 'EmptyApps'),
    });

    assert.equal(res.status, 0, `STDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);
    const calls = readFileSync(logFile, 'utf8');
    assert.doesNotMatch(calls, /SHASUMS256\.txt/u);
    assert.doesNotMatch(calls, /ollama:pull/u);
    assert.doesNotMatch(calls, /ollama:list/u);
    assert.doesNotMatch(calls, /service\.mjs/u);
    assert.doesNotMatch(calls, /3000\/taskpane\.html/u);
    assert.match(calls, /portable-node:.*setup\.mjs/u);
  });

  it('triggers xcode-select --install when pnpm install fails without Command Line Tools', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-mac-xcode-'));
    const homeDir = join(tempDir, 'home');
    const mockBin = join(tempDir, 'mock-bin');
    const fakeRepo = createFakeRepo(tempDir);
    const logFile = join(tempDir, 'calls.log');
    mkdirSync(homeDir, { recursive: true });
    writeFileSync(logFile, '', 'utf8');

    writeExecutable(join(mockBin, 'node'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "v22.14.0"; exit 0; fi',
    ]);
    writeExecutable(join(mockBin, 'pnpm'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "11.13.1"; exit 0; fi',
      'if [ "${1:-}" = "install" ]; then exit 1; fi',
    ]);
    writeExecutable(join(mockBin, 'xcode-select'), [
      '#!/usr/bin/env bash',
      `printf 'xcode-select:%s\\n' "$*" >> "${logFile}"`,
      'if [ "${1:-}" = "-p" ]; then exit 2; fi',
      'exit 0',
    ]);

    const res = runInstaller(['--yes'], {
      HOME: homeDir,
      TMPDIR: tempDir,
      PATH: `${mockBin}:/usr/bin:/bin`,
      GRETTA_REPO_ROOT: fakeRepo,
    });

    assert.equal(res.status, 1);
    assert.match(res.stderr, /Apple Command Line Tools/u);
    const calls = readFileSync(logFile, 'utf8');
    assert.match(calls, /xcode-select:-p/u);
    assert.match(calls, /xcode-select:--install/u);
  });

  it('launches cleanly via Install GRETTA.command inside a directory path containing spaces', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-mac-spaces-'));
    const spacedRepo = join(tempDir, 'My Research Folder', 'GRETTA For Word');
    mkdirSync(join(spacedRepo, 'scripts'), { recursive: true });

    copyFileSync(commandLauncherPath, join(spacedRepo, 'Install GRETTA.command'));
    chmodSync(join(spacedRepo, 'Install GRETTA.command'), 0o755);
    copyFileSync(installScriptPath, join(spacedRepo, 'scripts', 'install-mac.sh'));
    chmodSync(join(spacedRepo, 'scripts', 'install-mac.sh'), 0o755);
    copyFileSync(join(repoRoot, 'package.json'), join(spacedRepo, 'package.json'));

    const res = runInstaller(
      ['--dry-run'],
      {
        HOME: join(tempDir, 'User Home With Spaces'),
        TMPDIR: tempDir,
        PATH: '/usr/bin:/bin',
        GRETTA_SYSTEM_APPS_DIR: join(tempDir, 'System Apps'),
      },
      join(spacedRepo, 'Install GRETTA.command'),
    );

    assert.equal(res.status, 0, `STDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);
    assert.match(res.stdout, /Running in --dry-run mode/u);
  });

  it('handles x86_64 arch, Homebrew Ollama install, existing chat+embed models, and running-Word restart notice', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-mac-brew-'));
    const homeDir = join(tempDir, 'home');
    const mockBin = join(tempDir, 'mock-bin');
    const appsDir = join(tempDir, 'Apps');
    const fakeRepo = createFakeRepo(tempDir);
    const logFile = join(tempDir, 'calls.log');
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(join(appsDir, 'Microsoft Word.app'), { recursive: true });
    writeFileSync(logFile, '', 'utf8');

    const x64Dry = runInstaller(['--dry-run'], {
      HOME: homeDir,
      TMPDIR: tempDir,
      PATH: '/usr/bin:/bin',
      GRETTA_TEST_UNAME_M: 'x86_64',
      GRETTA_SYSTEM_APPS_DIR: appsDir,
    });
    assert.equal(x64Dry.status, 0, x64Dry.stderr);
    assert.match(x64Dry.stdout, /darwin-x64/u);

    writeExecutable(join(mockBin, 'node'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "v22.14.0"; exit 0; fi',
      `printf 'node:%s\\n' "$*" >> "${logFile}"`,
    ]);
    writeExecutable(join(mockBin, 'pnpm'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "11.13.1"; exit 0; fi',
      `printf 'pnpm:%s\\n' "$*" >> "${logFile}"`,
    ]);
    writeExecutable(join(mockBin, 'brew'), [
      '#!/usr/bin/env bash',
      `printf 'brew:%s\\n' "$*" >> "${logFile}"`,
      `cat > "${mockBin}/ollama" <<'EOS'`,
      '#!/usr/bin/env bash',
      `printf 'ollama:%s\\n' "$*" >> "${logFile}"`,
      'if [ "${1:-}" = "--version" ]; then echo "ollama version is 0.6.2"; exit 0; fi',
      'if [ "${1:-}" = "list" ]; then',
      '  printf "NAME\\tID\\tSIZE\\tMODIFIED\\nqwen2.5:7b\\tabc\\t4.7 GB\\tnow\\nbge-m3:latest\\tdef\\t1.2 GB\\tnow\\n"',
      '  exit 0',
      'fi',
      'EOS',
      `chmod +x "${mockBin}/ollama"`,
    ]);
    writeExecutable(join(mockBin, 'pgrep'), ['#!/usr/bin/env bash', 'exit 0']);
    writeExecutable(join(mockBin, 'open'), [
      '#!/usr/bin/env bash',
      `printf 'open:%s\\n' "$*" >> "${logFile}"`,
    ]);
    writeExecutable(join(mockBin, 'curl'), ['#!/usr/bin/env bash', 'printf \'{"ok":true}\'']);

    const res = runInstaller(['-y'], {
      HOME: homeDir,
      TMPDIR: tempDir,
      PATH: `${mockBin}:/usr/bin:/bin`,
      GRETTA_REPO_ROOT: fakeRepo,
      GRETTA_SYSTEM_APPS_DIR: appsDir,
      GRETTA_NO_OPEN_WORD: '0',
    });

    assert.equal(res.status, 0, `STDERR:\n${res.stderr}\nSTDOUT:\n${res.stdout}`);
    assert.match(res.stdout, /quit Microsoft Word completely/u);
    const calls = readFileSync(logFile, 'utf8');
    assert.match(calls, /brew:install --cask ollama-app/u);
    assert.doesNotMatch(calls, /ollama:pull/u);
    assert.doesNotMatch(calls, /open:-a .*Microsoft Word\.app/u);
  });

  it('verifies service.mjs status instead of failing :3000 health checks when Word stays closed or is not installed', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'gretta-mac-word-closed-'));
    const homeDir = join(tempDir, 'home');
    const mockBin = join(tempDir, 'mock-bin');
    const appsWithWord = join(tempDir, 'AppsWithWord');
    const emptyApps = join(tempDir, 'EmptyApps');
    const fakeRepo = createFakeRepo(tempDir);
    const logFile = join(tempDir, 'calls.log');

    mkdirSync(homeDir, { recursive: true });
    mkdirSync(join(appsWithWord, 'Microsoft Word.app'), { recursive: true });
    mkdirSync(emptyApps, { recursive: true });
    writeFileSync(logFile, '', 'utf8');

    writeExecutable(join(mockBin, 'node'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "v22.14.0"; exit 0; fi',
      `printf 'node:%s\\n' "$*" >> "${logFile}"`,
    ]);
    writeExecutable(join(mockBin, 'pnpm'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "11.13.1"; exit 0; fi',
      `printf 'pnpm:%s\\n' "$*" >> "${logFile}"`,
    ]);
    writeExecutable(join(mockBin, 'ollama'), [
      '#!/usr/bin/env bash',
      'if [ "${1:-}" = "--version" ]; then echo "ollama version is 0.6.2"; exit 0; fi',
    ]);
    writeExecutable(join(mockBin, 'pgrep'), ['#!/usr/bin/env bash', 'exit 1']);
    writeExecutable(join(mockBin, 'open'), [
      '#!/usr/bin/env bash',
      `printf 'open:%s\\n' "$*" >> "${logFile}"`,
    ]);
    // `:3000` and `:11436` deliberately fail (exit 7 = connection refused) because Word is closed!
    writeExecutable(join(mockBin, 'curl'), [
      '#!/usr/bin/env bash',
      `printf 'curl:%s\\n' "$*" >> "${logFile}"`,
      'case "$*" in',
      '  *11434/api/version*) printf \'{"version":"0.6.2"}\'; exit 0 ;;',
      '  *) exit 7 ;;',
      'esac',
    ]);

    // Case A: Word is installed, but GRETTA_NO_OPEN_WORD=1 keeps Word closed.
    const noOpenRes = runInstaller(['--yes', '--skip-models'], {
      HOME: homeDir,
      TMPDIR: tempDir,
      PATH: `${mockBin}:/usr/bin:/bin`,
      GRETTA_REPO_ROOT: fakeRepo,
      GRETTA_SYSTEM_APPS_DIR: appsWithWord,
      GRETTA_NO_OPEN_WORD: '1',
    });
    assert.equal(noOpenRes.status, 0, `STDERR:\n${noOpenRes.stderr}\nSTDOUT:\n${noOpenRes.stdout}`);
    assert.match(noOpenRes.stdout, /Node server stays off .* until Microsoft Word opens/iu);

    let calls = readFileSync(logFile, 'utf8');
    assert.match(calls, /service\.mjs install/u);
    assert.match(calls, /service\.mjs status/u);
    assert.doesNotMatch(calls, /3000\/taskpane\.html/u);
    assert.doesNotMatch(calls, /open:-a .*Microsoft Word\.app/u);

    // Case B: Microsoft Word.app is not installed yet on the Mac.
    writeFileSync(logFile, '', 'utf8');
    const noWordRes = runInstaller(['--yes', '--skip-models'], {
      HOME: homeDir,
      TMPDIR: tempDir,
      PATH: `${mockBin}:/usr/bin:/bin`,
      GRETTA_REPO_ROOT: fakeRepo,
      GRETTA_SYSTEM_APPS_DIR: emptyApps,
      GRETTA_NO_OPEN_WORD: '0',
    });
    assert.equal(noWordRes.status, 0, `STDERR:\n${noWordRes.stderr}\nSTDOUT:\n${noWordRes.stdout}`);
    assert.match(noWordRes.stdout, /Node server stays off .* until Microsoft Word opens/iu);

    calls = readFileSync(logFile, 'utf8');
    assert.match(calls, /service\.mjs status/u);
    assert.doesNotMatch(calls, /3000\/taskpane\.html/u);
  });
});
