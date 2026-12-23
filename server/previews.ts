// A single, short-lived child handles both previews and image resizing. No board or image
// payloads sit in the queue. Child jobs only receive validated IDs and rendering options.
import { execFile, fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ExportOpts } from './export.ts';
import { IMAGES_DIR, PREVIEWS_DIR, imageCopyPath, isValidId, readBoard, writeAtomic, type Board } from './store.ts';

export type Job = { id: string; options?: undefined } |
  { id: string; rev: number; updated: string; options: ExportOpts };
export type Result = { png?: Buffer | null; incomplete?: boolean; failed?: boolean; retire?: boolean };
export class PreviewBusy extends Error {}
const pending = new Map<string, Promise<Result>>();
let tail = Promise.resolve();
let child: ChildProcess | undefined;
let idle: NodeJS.Timeout | undefined;
let stopping = false;

// V8's heap limit alone cannot see pixels allocated by native code. Sample from
// outside the child so the guard still runs in the middle of a synchronous draw.
function checkMemory(proc: ChildProcess) {
  if (!proc.pid || proc.exitCode !== null) return;
  const check = (kb: number) => {
    if (kb > 512 * 1024 && child === proc) proc.kill('SIGKILL');
  };
  if (process.platform === 'linux') {
    void fs.readFile('/proc/' + proc.pid + '/status', 'utf8')
      .then(s => check(Number(s.match(/VmRSS:\s+(\d+)/)?.[1]))).catch(() => {});
  } else if (process.platform === 'darwin') {
    execFile('/bin/ps', ['-o', 'rss=', '-p', String(proc.pid)], (_, out) => check(Number(out)));
  }
}

export function stopPreviews() {
  stopping = true;
  clearTimeout(idle);
  child?.kill('SIGKILL');
}

function run(job: Job) {
  if (stopping) throw new PreviewBusy();
  clearTimeout(idle);
  if (!child?.connected) child = undefined;
  const proc = child ??= fork(new URL('./preview-worker.ts', import.meta.url), {
    execArgv: ['--max-old-space-size=192'], serialization: 'advanced', silent: false,
  });
  return new Promise<Result>((resolve, reject) => {
    const guard = setInterval(() => checkMemory(proc), 100);
    const timeout = setTimeout(() => proc.kill('SIGKILL'), 30_000);
    const fail = () => finish({ failed: true });
    const finish = (result: Result) => {
      clearInterval(guard);
      clearTimeout(timeout);
      proc.off('error', fail).off('exit', fail).off('message', finish);
      if (result.failed || result.retire || stopping) {
        child = undefined;
        proc.kill();
      } else {
        idle = setTimeout(() => { child = undefined; proc.kill(); }, 3000);
      }
      if (result.failed) reject(new PreviewBusy());
      else resolve(result);
    };
    proc.once('error', fail).once('exit', fail).once('message', finish);
    proc.send(job);
  });
}

function enqueue(key: string, task: () => Promise<Result>) {
  const hit = pending.get(key);
  if (hit) return hit;
  if (stopping || pending.size >= 64) throw new PreviewBusy();
  const deadline = Date.now() + 10_000;
  const work = tail.then(() => {
    if (stopping || Date.now() > deadline) throw new PreviewBusy();
    return task();
  }).finally(() => pending.delete(key));
  pending.set(key, work);
  tail = work.then(() => {}, () => {});
  return work;
}

async function readCached(file: string) {
  try { return await fs.readFile(file); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; return null; }
}

export async function prepareImage(id: string) {
  await enqueue('image:' + id, () => run({ id }));
}

export async function imageCopy(id: string, size: 256 | 1024) {
  const file = imageCopyPath(id, size);
  const hit = await readCached(file);
  if (hit) return hit;
  await prepareImage(id);
  return readCached(file);
}

// Never queue the image library at startup. Foreground jobs take priority.
export async function backfillImages() {
  for await (const entry of await fs.opendir(IMAGES_DIR)) {
    if (stopping) return;
    const id = path.parse(entry.name).name;
    if (!entry.isFile() || !isValidId(id)) continue;
    try {
      await fs.access(imageCopyPath(id, 256));
      await fs.access(imageCopyPath(id, 1024));
      continue;
    } catch { /* at least one copy is missing */ }
    do { await delay(500, undefined, { ref: false }); } while (!stopping && pending.size);
    if (!stopping) await prepareImage(id).catch(() => {});
  }
}

export function previewKey(b: Board, opts: ExportOpts) {
  // Scale has no effect with max. The server, never the client's rev hint, selects the snapshot.
  const { theme, max, background, previewPage, onePage, ids } = opts;
  const key = [1, b.id, b.rev, b.updated, theme, max, background, previewPage, onePage, ids];
  if (opts.showIds) key.push('showIds');
  return b.rev + '-' + createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

async function prune(dir: string, rev: number) {
  const files = (await fs.readdir(dir)).filter(f => f.endsWith('.png'));
  const current = files.filter(f => f.startsWith(rev + '-'));
  const old = files.filter(f => Number(f.split('-')[0]) < rev);
  // Keep a bounded set even when previewing many selections on an unchanged board.
  if (current.length > 32) {
    const ages = await Promise.all(current.map(async f => ({ f, t: (await fs.stat(path.join(dir, f))).mtimeMs })));
    old.push(...ages.sort((a, b) => b.t - a.t).slice(32).map(x => x.f));
  }
  await Promise.all(old.map(f => fs.unlink(path.join(dir, f))));
}

export async function boardPreview(b: Board, opts: ExportOpts) {
  const { id, rev, updated } = b;
  if (!isValidId(id) || !Number.isSafeInteger(rev)) throw new PreviewBusy();
  const key = previewKey(b, opts);
  const dir = path.join(PREVIEWS_DIR, id);
  const file = path.join(dir, key + '.png');
  const hit = await readCached(file);
  if (hit) return { png: hit };
  return enqueue(key, async () => {
    const saved = await readCached(file);
    if (saved) return { png: saved };
    const result = await run({ id, rev, updated, options: opts });
    if (result.png && !result.incomplete) {
      const current = await readBoard(id);
      if (!current || previewKey(current, opts) !== key) throw new PreviewBusy();
      await fs.mkdir(dir, { recursive: true });
      await writeAtomic(file, result.png);
      await prune(dir, rev).catch(() => {});
    }
    return result;
  });
}
