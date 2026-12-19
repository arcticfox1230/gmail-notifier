import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const repo = fileURLToPath(new URL('../', import.meta.url));
const project = 'gmail-notifier-test';
const claspArgs = ['--yes', '--package=@google/clasp@3.4.1', '--', 'clasp', '--user', project];
const codeName = 'Code.js';
const manifestName = 'appsscript.json';

class DeploymentError extends Error {
  constructor(code, commandExitCode = null) {
    super(code);
    this.commandExitCode = commandExitCode;
  }
}

function git(args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) throw new DeploymentError('GIT_SOURCE_FAILED', result.status);
  return result.stdout;
}

function clasp(directory, args, failureCode) {
  const result = spawnSync('npx', [...claspArgs, ...args], {
    cwd: directory,
    stdio: 'ignore',
    timeout: 180_000,
  });
  if (result.error?.code === 'ETIMEDOUT') throw new DeploymentError('CLASP_TIMEOUT');
  if (result.status !== 0) throw new DeploymentError(failureCode, result.status);
}

function sourceFromCommit(commit) {
  const files = new Map();
  const entries = git(['ls-tree', '-z', `${commit}:src`]).split('\0').filter(Boolean);
  for (const entry of entries) {
    const file = entry.match(/^100(?:644|755) blob [a-f0-9]+\t(appsscript\.json|[A-Za-z][A-Za-z0-9_]*\.gs)$/);
    if (!file) throw new DeploymentError('UNSUPPORTED_SOURCE_FILE');
    const name = file[1];
    files.set(normalizedName(name), git(['show', `${commit}:src/${name}`]));
  }
  if (!files.has(codeName) || !files.has(manifestName)) throw new DeploymentError('SOURCE_FILES_MISSING');
  JSON.parse(files.get(manifestName));
  return files;
}

function normalizedName(name) {
  return name.replace(/\.gs$/, '.js');
}

function cloneHead(directory, scriptId, failureCode) {
  mkdirSync(directory);
  clasp(directory, ['clone-script', scriptId, '--rootDir', 'src'], failureCode);
  const settings = JSON.parse(readFileSync(join(directory, '.clasp.json'), 'utf8'));
  if (settings.scriptId !== scriptId || settings.rootDir !== 'src') {
    throw new DeploymentError('SCRIPT_TARGET_MISMATCH');
  }
}

function readHead(directory) {
  const source = join(directory, 'src');
  const files = new Map();
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const name = normalizedName(entry.name);
    if (!entry.isFile() || files.has(name)) throw new DeploymentError('UNEXPECTED_REMOTE_FILE');
    files.set(name, readFileSync(join(source, entry.name), 'utf8'));
  }
  return files;
}

function normalizedSource(content) {
  return content.replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

function matchesHead(expected, actual) {
  if (expected.size !== actual.size) return false;
  for (const [name, content] of expected) {
    if (!actual.has(name)) return false;
    const downloaded = actual.get(name);
    const matches = name === manifestName
      ? isDeepStrictEqual(JSON.parse(content), JSON.parse(downloaded))
      : normalizedSource(content) === normalizedSource(downloaded);
    if (!matches) return false;
  }
  return true;
}

function deploy([requestedCommit, scriptId, ...extra]) {
  if (extra.length || !/^[a-f0-9]{7,40}$/.test(requestedCommit ?? '') ||
      !/^[A-Za-z0-9_-]{20,}$/.test(scriptId ?? '') || scriptId.startsWith('-')) {
    console.error('Usage: node scripts/deploy-test-gas.mjs <git-commit-id> <test-gas-script-id>');
    return 2;
  }

  let directory;
  let phase = 'prepare';
  let revision;
  let previousRevision;
  const started = Date.now();
  try {
    const commit = git(['rev-parse', '--verify', `${requestedCommit}^{commit}`]).trim();
    revision = git(['rev-parse', '--short=7', commit]).trim();
    const expected = sourceFromCommit(commit);
    expected.set(codeName, `// ${project} | commit ${revision}\n${expected.get(codeName)}`);
    directory = mkdtempSync(join(tmpdir(), 'gmail-notifier-deploy-'));

    phase = 'preflight';
    const upload = join(directory, 'upload');
    cloneHead(upload, scriptId, 'CLASP_PREFLIGHT_FAILED');
    const before = readHead(upload).get(codeName)?.split(/\r?\n/, 1)[0];
    previousRevision = before?.match(/^\/\/ gmail-notifier-test \| commit ([a-f0-9]{7,40})$/)?.[1];
    if (!previousRevision) throw new DeploymentError('TEST_PROJECT_MARKER_MISSING');

    const uploadSource = join(upload, 'src');
    rmSync(uploadSource, { recursive: true });
    mkdirSync(uploadSource);
    for (const [name, content] of expected) {
      const localName = name.replace(/\.js$/, '.gs');
      writeFileSync(join(uploadSource, localName), content);
    }

    phase = 'push';
    clasp(upload, ['push', '--force'], 'CLASP_PUSH_FAILED');
    phase = 'verify';
    const readback = join(directory, 'readback');
    cloneHead(readback, scriptId, 'CLASP_READBACK_FAILED');
    if (!matchesHead(expected, readHead(readback))) throw new DeploymentError('DEPLOYED_SOURCE_MISMATCH');
    console.log(JSON.stringify({
      status: 'verified', project, revision, previousRevision,
      fileCount: expected.size, verifiedAt: new Date().toISOString(), elapsedMs: Date.now() - started,
    }));
    return 0;
  } catch (error) {
    const expectedError = error instanceof DeploymentError;
    console.error(JSON.stringify({
      status: 'failed', project, revision, previousRevision, phase,
      code: expectedError ? error.message : 'DEPLOYMENT_CHECK_FAILED',
      commandExitCode: expectedError ? error.commandExitCode : null,
      elapsedMs: Date.now() - started,
    }));
    return 1;
  } finally {
    if (directory) rmSync(directory, { recursive: true, force: true });
  }
}

process.exitCode = deploy(process.argv.slice(2));
