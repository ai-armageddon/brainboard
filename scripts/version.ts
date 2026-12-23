// Run from the repository root. Install only in this checkout's default Git hooks directory.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitsSinceRelease, versionAfter } from '../server/version.ts';

const hook = `#!/bin/sh
# Brainboard versioning. Other branches and older worktrees may lack the script.
if test -f scripts/version.ts && test "$(git symbolic-ref --quiet --short HEAD)" = main; then
  exec node scripts/version.ts commit
fi
`;

function install() {
  if (!existsSync('.git')) return;
  if (spawnSync('git', ['config', '--get', 'core.hooksPath']).status !== 1) return;
  const dir = git('rev-parse', '--git-path', 'hooks').trim();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'pre-commit');
  if (!existsSync(file)) writeFileSync(file, hook, { mode: 0o755, flag: 'wx' });
}

function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

// Only change the package and lockfile root versions. Leave all dependency versions alone.
function stamp(file: string, text: string, version: string) {
  const data = JSON.parse(text);
  const locked = file === 'package-lock.json' ? data.packages[''] : data;
  if (data.version === version && locked.version === version) return text;
  data.version = locked.version = version;
  return JSON.stringify(data, null, 2) + '\n';
}

function sync(commit: boolean) {
  // A path-limited commit has a temporary index. Touching other paths would
  // leave a staged rollback in the real index after Git replaces it.
  if (commit && /next-index-\d+\.lock$/.test(process.env.GIT_INDEX_FILE ?? '')) return;
  const count = commitsSinceRelease();
  if (count === undefined) {
    if (!commit) console.log('Release history unavailable. Keeping the packaged version.');
    return;
  }
  const version = versionAfter(count + (commit ? 1 : 0));
  const files = ['package.json', 'package-lock.json'];
  // Read the index separately so partially staged changes never enter the commit.
  const updates = files.map(file => {
    const staged = commit ? git('show', ':' + file) : readFileSync(file, 'utf8');
    const index = stamp(file, staged, version);
    if (index === staged) return;
    const original = commit ? readFileSync(file, 'utf8') : staged;
    return { file, original, next: stamp(file, original, version), index };
  });
  for (const update of updates) {
    if (!update) continue;
    const { file, original, next, index } = update;
    if (commit) {
      const mode = git('ls-files', '--stage', '--', file).split(' ')[0];
      const hash = execFileSync('git', ['hash-object', '-w', '--stdin'], { input: index, encoding: 'utf8' }).trim();
      git('update-index', '--cacheinfo', mode, hash, file);
    }
    if (next !== original) writeFileSync(file, next);
  }
  if (!commit || updates.some(Boolean)) console.log('Brainboard v' + version);
}

switch (process.argv[2]) {
  case 'install': install(); break;
  case 'commit': sync(true); break;
  case 'sync': sync(false); break;
  default: throw new Error('Expected install, commit or sync');
}
