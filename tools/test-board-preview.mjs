// node --test tools/test-board-preview.mjs. Everything, including the two page images, is synthetic.
import assert from 'node:assert/strict';
import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, stat, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';

async function png(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^image\/png\b/);
  return Buffer.from(await response.arrayBuffer());
}

async function center(bytes) {
  const image = await loadImage(bytes);
  const ctx = createCanvas(1, 1).getContext('2d');
  ctx.drawImage(image, -Math.floor(image.width / 2), -Math.floor(image.height / 2));
  return [...ctx.getImageData(0, 0, 1, 1).data];
}

test('saved board previews and scaled images', { timeout: 45000 }, async t => {
  const root = join(import.meta.dirname, '..');
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const dir = await mkdtemp(join(root, '.board-preview-'));
  const server = spawn(process.execPath, ['server/main.ts'], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: host, PORT: String(port), BRAINBOARD_DIR: dir, BRAINBOARD_PUBLIC_URL: origin },
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const identity = async () => (await fetch(origin + '/api/session')).headers.get('set-cookie').split(';')[0];
  const owner = await identity(), guest = await identity();
  const request = (path, { cookie = owner, method = 'GET', body, headers } = {}) => fetch(origin + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { cookie, 'content-type': Buffer.isBuffer(body) ? 'image/png' : 'application/json', ...headers },
    body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const items = [], originals = [];
  for (const color of ['red', 'blue']) {
    const canvas = createCanvas(1536, 768);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const body = canvas.toBuffer('image/png');
    const { id: blob } = await (await request('/api/images', { method: 'POST', body })).json();
    originals.push(body);
    items.push({ type: 'image', id: color, blob, x: 0, y: 432 * items.length, w: 768, h: 384, pdfPage: { width: 768 } });
  }
  const { id, rev } = await (await request('/api/boards', { method: 'POST', body: { items } })).json();
  const board = '/api/boards/' + id;
  const preview = (options = {}) => board + '/export?' + new URLSearchParams({
    format: 'png', max: 360, theme: 'light', bg: 0, rev, ...options,
  });

  const hits = await Promise.all(Array.from({ length: 4 }, () => request(preview())));
  const etag = hits[0].headers.get('etag');
  assert.ok(etag);
  const bytes = await png(hits[0]);
  for (const hit of hits.slice(1)) {
    assert.equal(hit.headers.get('etag'), etag);
    assert.ok((await png(hit)).equals(bytes));
  }

  await t.test('authorization precedes cache hits and conditional responses', async () => {
    const headers = { 'if-none-match': etag };
    const check = await request(preview(), { headers });
    assert.equal(check.status, 304);
    assert.equal(check.headers.get('etag'), etag);
    for (const res of [hits[0], check]) {
      assert.match(res.headers.get('cache-control'), /private/);
      assert.match(res.headers.get('cache-control'), /no-cache|must-revalidate/);
    }
    const { token } = await (await request(board + '/invites', { method: 'POST', body: { role: 'viewer' } })).json();
    const link = preview({ invite: token });
    assert.equal((await request(link, { cookie: guest, headers })).status, 304);
    assert.ok((await request(board + '/invites/' + token, { method: 'DELETE' })).ok);
    assert.equal((await request(link, { cookie: guest, headers })).status, 403);
    assert.equal((await request(link, { cookie: guest })).status, 403);
  });

  await t.test('theme, background, size, page and selection stay distinct', async () => {
    const tags = new Set([etag]);
    for (const options of [{ bg: 1 }, { bg: 1, theme: 'dark' }, { max: 900 }, { pdfPage: 1 }, { pdfPage: 2 }]) {
      const res = await request(preview(options));
      const data = await png(res);
      const tag = res.headers.get('etag');
      assert.ok(tag && !tags.has(tag));
      tags.add(tag);
      if (options.max) assert.ok(Math.abs(data.readUInt32BE(20) - options.max) <= 1);
      if (options.pdfPage) assert.deepEqual(await center(data), options.pdfPage === 1 ? [255, 0, 0, 255] : [0, 0, 255, 255]);
    }
    assert.deepEqual(await center(await png(await request(preview({ ids: 'red' })))), [255, 0, 0, 255]);
    assert.deepEqual(await center(await png(await request(preview({ ids: 'blue' })))), [0, 0, 255, 255]);
  });

  await t.test('invalid sizes and page numbers never fall through to a full render', async () => {
    for (const max of [-1, 0, 1025, Infinity, 'bad']) assert.equal((await request(preview({ max }))).status, 400);
    assert.equal((await request(preview({ pdfPage: 0 }))).status, 400);
    assert.equal((await request(preview({ pdfPage: 3 }))).status, 422);
  });

  await t.test('variants preserve aspect ratio and leave originals and full exports intact', async () => {
    const image = '/api/images/' + items[0].blob;
    for (const size of [256, 1024]) {
      const data = await png(await request(image + '?size=' + size));
      assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [size, size / 2]);
    }
    assert.ok((await png(await request(image))).equals(originals[0]));
    const svg = await (await request(board + '/export?format=svg')).text();
    for (const source of originals) assert.ok(svg.includes(source.toString('base64')));
  });

  await t.test('a new saved revision invalidates the previous validator', async () => {
    const next = await (await request(board, { method: 'PATCH', body: { name: 'Renamed' } })).json();
    assert.ok(next.rev > rev);
    const fresh = await request(preview({ rev: next.rev }), { headers: { 'if-none-match': etag } });
    await png(fresh);
    assert.ok(fresh.headers.get('etag'));
    assert.notEqual(fresh.headers.get('etag'), etag);
    const files = await readdir(join(dir, 'previews', id));
    assert.equal(files.length, 1);
    assert.ok(files[0].startsWith(next.rev + '-'));
    assert.equal((await request(preview({ rev: 99999 }))).headers.get('etag'), fresh.headers.get('etag'));
    assert.equal((await request(board, { method: 'DELETE' })).status, 200);
    assert.equal((await request(preview(), { headers: { 'if-none-match': etag } })).status, 404);
    await assert.rejects(readdir(join(dir, 'previews', id)), { code: 'ENOENT' });
  });
});

test('backfill, coalesced rendering, disk hits and child failure recovery', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(import.meta.dirname, '../.copy-test-'));
  process.env.BRAINBOARD_DIR = dir;
  const { createBoard, putImage, imageCopyPath } = await import('../server/store.ts');
  const { backfillImages, boardPreview, stopPreviews, PreviewBusy } = await import('../server/previews.ts');
  t.after(async () => { stopPreviews(); await rm(dir, { recursive: true, force: true }); });
  const blob = await putImage(createCanvas(800, 800).toBuffer('image/png'), 'image/png');
  const item = { type: 'image', blob, id: 'i', x: 0, y: 0, w: 600, h: 600 };
  const board = await createBoard('Test', [item]);
  // Keep the test runner alive during backfill's deliberately unref'ed timer.
  const spawned = t.mock.method(ChildProcess.prototype, 'spawn');
  const alive = setInterval(() => {}, 1000);
  try { await backfillImages(); } finally { clearInterval(alive); }
  const small = imageCopyPath(blob, 256);
  const stamp = (await stat(small)).mtimeMs;
  await stat(imageCopyPath(blob, 1024));
  const worker = spawned.mock.calls.find(c => c.this.send).this;
  const send = t.mock.method(worker, 'send');
  const request = (max = 360) => boardPreview(board, { max, background: false });
  const batch = await Promise.all(Array.from({ length: 8 }, () => request()));
  assert.equal(send.mock.callCount(), 1);
  assert(batch.every(r => r.png.equals(batch[0].png)));
  assert.ok((await request()).png.equals(batch[0].png));
  assert.equal(send.mock.callCount(), 1);
  assert.equal((await stat(small)).mtimeMs, stamp);
  assert.ok(worker.spawnargs.includes('--max-old-space-size=192'));
  const exited = once(worker, 'exit');
  worker.kill('SIGKILL');
  await exited;
  assert.ok((await request(900)).png, 'the next job starts a healthy child');
  await unlink(small);
  await unlink(join(dir, 'images', blob + '.png'));
  const missing = await request(200);
  assert.ok(missing.incomplete);
  assert.equal((await readdir(join(dir, 'previews', board.id))).length, 2);
  await assert.rejects(boardPreview({ ...board, rev: 2 }, { max: 360 }), PreviewBusy);
  assert.ok((await request()).png, 'an obsolete job cannot replace the current result');
});
