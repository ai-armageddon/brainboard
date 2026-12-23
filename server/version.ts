// The first-parent chain advances once per commit on main, including merges.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import metadata from '../package.json' with { type: 'json' };

const root = resolve(import.meta.dirname, '..');
const release = '629e303c6a66de4fbb96b14f13a0c447cd0c1274'; // v0.6.1
const interval = 5;

export function versionAfter(commits: number) {
  // Patch and minor are decimal digits. The major component can keep growing.
  const value = 61 + Math.floor(commits / interval);
  return [Math.floor(value / 100), Math.floor(value / 10) % 10, value % 10].join('.');
}

export function commitsSinceRelease(): number | undefined {
  if (!existsSync(resolve(root, '.git'))) return;
  const history = spawnSync('git', ['rev-list', '--first-parent', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (history.status !== 0) return;
  const count = history.stdout.split('\n').indexOf(release);
  if (count >= 0) return count;
}

// A build may come from a fast-forward or a checkout where no local hooks ran.
// Archives and shallow clones without the baseline retain the packaged version.
export function currentVersion() {
  const count = commitsSinceRelease();
  return count === undefined ? metadata.version : versionAfter(count);
}
