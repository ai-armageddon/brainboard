// Real commits in disposable repositories. Never change the developer's refs, index or hooks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { versionAfter } from '../server/version.ts';

test('every fifth commit advances one digit and carries through minor and major', () => {
  for (const [count, expected] of [
    [0, '0.6.1'], [4, '0.6.1'], [5, '0.6.2'], [26, '0.6.6'], [29, '0.6.6'], [30, '0.6.7'],
    [44, '0.6.9'], [45, '0.7.0'], [194, '0.9.9'], [195, '1.0.0'], [200, '1.0.1'], [4695, '10.0.0'],
  ]) assert.equal(versionAfter(count), expected);
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'brainboard-version-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' };
  const run = (file, ...args) => execFileSync(file, args, { cwd, encoding: 'utf8', env }).trim();
  const git = (...args) => run('git', ...args);
  const cli = cmd => run(process.execPath, 'scripts/version.ts', cmd);
  const write = (name, text) => writeFileSync(join(cwd, name), text);
  const read = name => readFileSync(join(cwd, name), 'utf8');
  const json = obj => JSON.stringify(obj, null, 2) + '\n';
  const pkg = { name: 'brainboard', version: '0.6.1', type: 'module' };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Version test');
  git('config', 'user.email', 'version@example.invalid');
  write('package.json', json(pkg));
  write('package-lock.json', json({ ...pkg, packages: { '': pkg, dependency: { version: '1.2.3' } } }));
  git('add', '.');
  git('commit', '-qm', 'Baseline');
  for (const dir of ['server', 'scripts']) mkdirSync(join(cwd, dir));
  // Substitute this repository's baseline commit in the disposable copy only.
  const source = readFileSync(new URL('../server/version.ts', import.meta.url), 'utf8');
  write('server/version.ts', source.replace('629e303c6a66de4fbb96b14f13a0c447cd0c1274', git('rev-parse', 'HEAD')));
  copyFileSync(new URL('../scripts/version.ts', import.meta.url), join(cwd, 'scripts/version.ts'));
  const version = () => run(process.execPath, '--input-type=module', '-e',
    "import { currentVersion } from './server/version.ts'; console.log(currentVersion())");
  const commit = () => git('commit', '--allow-empty', '-qm', 'Change');
  return { cwd, git, write, read, cli, version, commit };
}

test('the fifth commit includes both manifests and preserves partially staged edits', t => {
  const { git, read, write, cli, commit, version } = fixture(t);
  cli('install');
  for (let i = 0; i < 4; i++) commit();
  assert.equal(version(), '0.6.1');
  write('package.json', read('package.json').replace('brainboard', 'staged'));
  git('add', 'package.json');
  write('package.json', read('package.json').replace('staged', 'unstaged'));
  commit();
  assert.equal(git('rev-list', '--count', 'HEAD'), '6');
  const pkg = JSON.parse(git('show', 'HEAD:package.json'));
  const lock = JSON.parse(git('show', 'HEAD:package-lock.json'));
  assert.equal(pkg.name, 'staged');
  assert.equal(JSON.parse(read('package.json')).name, 'unstaged');
  assert.equal(lock.packages.dependency.version, '1.2.3');
  for (const v of [version(), pkg.version, lock.version, lock.packages[''].version]) assert.equal(v, '0.6.2');
  assert.equal(git('diff', '--cached', '--name-only'), '');
});

test('a merge counts once, with no bump commits or edits on side branches', t => {
  const { git, read, cli, commit, version } = fixture(t);
  cli('install');
  for (let i = 0; i < 4; i++) commit();
  git('switch', '-qc', 'feature');
  for (let i = 0; i < 6; i++) commit();
  assert.equal(JSON.parse(read('package.json')).version, '0.6.1');
  git('switch', '-q', 'main');
  git('merge', '--no-ff', '-qm', 'Integrate', 'feature');
  assert.equal(git('rev-list', '--first-parent', '--count', 'HEAD'), '6');
  assert.equal(version(), '0.6.2');
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
  commit();
  assert.equal(JSON.parse(git('show', 'HEAD:package.json')).version, '0.6.2');
  assert.equal(version(), '0.6.2');
});

test('builds recover missed bumps, keep existing hooks and support source archives', t => {
  const { cwd, git, read, write, cli, commit, version } = fixture(t);
  write('.git/hooks/pre-commit', '# preserved');
  cli('install');
  assert.equal(read('.git/hooks/pre-commit'), '# preserved');
  git('config', 'core.hooksPath', 'elsewhere');
  for (let i = 0; i < 10; i++) commit();
  assert.equal(version(), '0.6.3');
  assert.equal(JSON.parse(read('package.json')).version, '0.6.1');
  cli('sync');
  assert.equal(JSON.parse(read('package-lock.json')).packages[''].version, '0.6.3');
  renameSync(join(cwd, '.git'), join(cwd, 'history'));
  assert.equal(version(), '0.6.3');
});
