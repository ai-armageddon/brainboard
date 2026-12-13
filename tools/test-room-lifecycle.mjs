// Run with node --test tools/test-room-lifecycle.mjs. Only local, synthetic boards.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { on, once } from 'node:events';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { WebSocket } from 'ws';

const root = join(import.meta.dirname, '..');
const dir = await fs.mkdtemp(join(root, '.room-test-'));
after(() => fs.rm(dir, { recursive: true, force: true }));
process.env.BRAINBOARD_DIR = dir;
process.env.BRAINBOARD_PUBLIC_URL = '';
const { archiveBoardFile } = await import('../server/archives.ts');
const { createBoard, readBoard, renameBoard } = await import('../server/store.ts');
const { attachRealtime, flushBoard, liveBoard, liveBoardPresence } = await import('../server/realtime.ts');
const host = '127.0.0.1';

async function joinRoom(port, id) {
  const ws = new WebSocket('ws://' + host + ':' + port + '/ws?board=' + id);
  const [msg] = await once(ws, 'message');
  assert.equal(JSON.parse(msg).t, 'welcome');
  return ws;
}

async function edit(ws, seq) {
  const item = { type: 'note', id: 'n', x: seq, y: 0, w: 100, h: 100, text: '', fs: 12, color: 'ink' };
  ws.send(JSON.stringify({ t: 'ops', seq, ops: [{ k: 'put', item }] }));
  for await (const [msg] of on(ws, 'message')) {
    const reply = JSON.parse(msg);
    if (reply.t === 'ack') return assert.equal(reply.seq, seq);
  }
}

test('a slow write cannot overwrite a newer save or evict a reconnected room', { timeout: 10000 }, async t => {
  const { id } = await createBoard('Room');
  const server = createServer().listen(0, host);
  await once(server, 'listening');
  const stop = attachRealtime(server);
  const port = server.address().port;
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  t.after(async () => {
    resume.resolve();
    t.mock.timers.reset();
    await stop();
    server.close();
  });
  const first = await joinRoom(port, id);
  const board = await liveBoard(id);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rename = fs.rename;
  let writes = 0;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to === join(dir, 'boards', id + '.json') && ++writes === 1) {
      started.resolve();
      await resume.promise;
    }
    return rename(from, to);
  });
  async function leave(ws) {
    ws.close();
    await once(ws, 'close');
    await t.waitFor(async () => assert.ok(!(await liveBoardPresence()).has(id)));
  }

  await edit(first, 1);
  const save = flushBoard(id);
  await started.promise;
  await edit(first, 2);
  const next = flushBoard(id);
  await leave(first);
  t.mock.timers.tick(20_000);
  assert.equal(writes, 1);
  assert.equal(await liveBoard(id), board, 'kept while saving');
  const second = await joinRoom(port, id);
  resume.resolve();
  await Promise.all([save, next]);
  assert.equal(writes, 2);
  assert.equal((await readBoard(id)).items[0].x, 2);
  t.mock.timers.tick(20_000);
  assert.equal(await liveBoard(id), board, 'kept after reconnect');
  await edit(second, 3);
  const log = t.mock.method(console, 'error', () => {});
  t.mock.method(fs, 'writeFile', async () => { throw new Error('disk temporarily unavailable'); }, { times: 1 });
  await assert.rejects(flushBoard(id), /Unsaved board/);
  assert.equal(log.mock.callCount(), 1);
  await leave(second);
  t.mock.timers.tick(20_000);
  assert.equal(await liveBoard(id), board, 'kept during retry');
  await flushBoard(id);
  assert.equal((await readBoard(id)).items[0].x, 3);
  t.mock.timers.tick(20_000);
  assert.equal(await liveBoard(id), null);
});

test('forced saves see a rename or deletion before the file watcher runs', { timeout: 10000 }, async t => {
  const renamed = await createBoard('Before'), removed = await createBoard('Temporary');
  const server = createServer().listen(0, host);
  await once(server, 'listening');
  const stop = attachRealtime(server);
  const port = server.address().port;
  t.after(async () => { t.mock.timers.reset(); if (server.listening) { await stop(); server.close(); } });
  const first = await joinRoom(port, renamed.id), second = await joinRoom(port, removed.id);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  first.send(JSON.stringify({ t: 'view', put: { id: 'v', name: 'Page', x: 0, y: 0, w: 5, h: 5 } }));
  await edit(first, 1);
  await renameBoard(renamed.id, 'After');
  await flushBoard(renamed.id);
  const saved = await readBoard(renamed.id);
  assert.equal(saved.name, 'After');
  assert.equal(saved.items[0].x, 1);
  assert.equal(saved.views?.[0]?.id, 'v');
  assert.equal(saved.rev, 3);
  await edit(second, 2);
  await archiveBoardFile(removed.id);
  assert.equal(await stop(), true);
  server.close();
  assert.equal(await readBoard(removed.id), null);
  assert.equal(await liveBoard(removed.id), null);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(signal + ' saves edits even inside the 250 ms debounce', { timeout: 15000 }, async t => {
    const { id } = await createBoard('Signal');
    const probe = createServer().listen(0, host);
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const server = spawn(process.execPath, ['server/main.ts'], {
      cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, HOST: host, PORT: String(port), BRAINBOARD_SHARE: '' },
    });
    const exited = once(server, 'exit');
    t.after(async () => {
      if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
      await exited;
    });
    await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
    const ws = await joinRoom(port, id);
    await edit(ws, 42);
    assert.equal((await readBoard(id)).items.length, 0);
    server.kill(signal);
    assert.deepEqual(await exited, [0, null]);
    assert.equal((await readBoard(id)).items[0].x, 42);
  });
}
