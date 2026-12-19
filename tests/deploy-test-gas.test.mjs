import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

const cli = new URL('../scripts/deploy-test-gas.mjs', import.meta.url);
const scriptId = 'fake_test_script_00000';
const code = 'function inspectScriptProperties() {}\n';

const fakeClasp = `
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
assert.deepEqual(args.slice(0, 6), [
  '--yes', '--package=@google/clasp@3.4.1', '--', 'clasp', '--user', 'gmail-notifier-test',
]);
const [, , , , , , command, ...options] = args;
const { FAKE_GAS, FAKE_MODE, FAKE_ID } = process.env;
const head = join(FAKE_GAS, 'head.json');
appendFileSync(join(FAKE_GAS, 'commands'), command + '\\n');
if (command === 'clone-script') {
  assert.deepEqual(options, [FAKE_ID, '--rootDir', 'src']);
  const files = existsSync(head)
    ? JSON.parse(readFileSync(head, 'utf8'))
    : { 'Code.js': '// ' + (FAKE_MODE === 'wrong_target' ? 'gmail-notifier-prod' : 'gmail-notifier-test') +
        ' | commit 123abcd\\n', 'appsscript.json': '{}' };
  if (existsSync(head) && FAKE_MODE === 'mismatch') files['Message.js'] += 'unexpected';
  mkdirSync('src');
  for (const [name, value] of Object.entries(files)) writeFileSync(join('src', name), value);
  const scriptId = FAKE_MODE === 'incorrect_settings' ? 'another_script' : FAKE_ID;
  writeFileSync('.clasp.json', JSON.stringify({ scriptId, rootDir: 'src' }));
} else {
  assert.equal(command, 'push');
  assert.deepEqual(options, ['--force']);
  if (FAKE_MODE === 'push_failed') {
    console.error('RAW_PRIVATE_RESPONSE');
    process.exit(3);
  }
  const files = Object.fromEntries(readdirSync('src').map(name =>
    [name.replace(/\\.gs$/, '.js'), readFileSync(join('src', name), 'utf8')]));
  writeFileSync(head, JSON.stringify(files));
}
`;

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'gmail-notifier-test-gas-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const name of ['bin', 'src', 'scripts', 'remote']) mkdirSync(join(directory, name));
  const command = join(directory, 'scripts', 'deploy-test-gas.mjs');
  copyFileSync(cli, command);
  writeFileSync(join(directory, 'bin', 'npx'), '#!/bin/sh\nexec "$FAKE_NODE" "$FAKE_CLASP" "$@"\n', { mode: 0o700 });
  const helper = join(directory, 'fake-clasp.mjs');
  writeFileSync(helper, fakeClasp);
  const remote = join(directory, 'remote');
  writeFileSync(join(remote, 'commands'), '');
  writeFileSync(join(directory, 'src', 'Code.gs'), code);
  writeFileSync(join(directory, 'src', 'Message.gs'), 'const MESSAGE = 1;\n');
  writeFileSync(join(directory, 'src', 'appsscript.json'), '{"runtimeVersion":"V8"}\n');
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q');
  git('add', 'src');
  git('-c', 'user.name=Local Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'fixture');
  const revision = git('rev-parse', '--short=7', 'HEAD').trim();
  writeFileSync(join(directory, 'src', 'Code.gs'), 'uncommitted content\n');

  return {
    revision,
    run: (mode, commit = revision) => spawnSync(process.execPath, [command, commit, scriptId], {
      encoding: 'utf8',
      env: {
        ...process.env, PATH: join(directory, 'bin') + delimiter + process.env.PATH,
        FAKE_CLASP: helper, FAKE_NODE: process.execPath, FAKE_GAS: remote, FAKE_ID: scriptId, FAKE_MODE: mode,
      },
    }),
    calls: () => readFileSync(join(remote, 'commands'), 'utf8').trim().split('\n').filter(Boolean),
    head: () => JSON.parse(readFileSync(join(remote, 'head.json'), 'utf8')),
  };
}

test('deploy the committed files via the test profile and verify the downloaded source', t => {
  const local = fixture(t);
  const result = local.run('success');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(local.calls(), ['clone-script', 'push', 'clone-script']);
  assert.equal(local.head()['Code.js'], `// gmail-notifier-test | commit ${local.revision}\n${code}`);
  const { status, project, revision, previousRevision, fileCount } = JSON.parse(result.stdout);
  assert.deepEqual({ status, project, revision, previousRevision, fileCount }, {
    status: 'verified', project: 'gmail-notifier-test', revision: local.revision,
    previousRevision: '123abcd', fileCount: 3,
  });
});

for (const { mode, commit, phase, code: errorCode, commandExitCode, calls } of [
  { mode: 'invalid_git', commit: '0000000', phase: 'prepare', code: 'GIT_SOURCE_FAILED', calls: [] },
  { mode: 'incorrect_settings', phase: 'preflight', code: 'SCRIPT_TARGET_MISMATCH', calls: ['clone-script'] },
  { mode: 'wrong_target', phase: 'preflight', code: 'TEST_PROJECT_MARKER_MISSING', calls: ['clone-script'] },
  { mode: 'push_failed', phase: 'push', code: 'CLASP_PUSH_FAILED', commandExitCode: 3, calls: ['clone-script', 'push'] },
  { mode: 'mismatch', phase: 'verify', code: 'DEPLOYED_SOURCE_MISMATCH', calls: ['clone-script', 'push', 'clone-script'] },
]) {
  test(`stop safely at ${phase} for ${mode}`, t => {
    const local = fixture(t);
    const result = local.run(mode, commit);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /RAW_PRIVATE_RESPONSE/);
    const report = JSON.parse(result.stderr);
    assert.equal(report.phase, phase);
    assert.equal(report.code, errorCode);
    if (commandExitCode !== undefined) assert.equal(report.commandExitCode, commandExitCode);
    assert.deepEqual(local.calls(), calls);
  });
}
