// node --test tools/test-empty-boards.mjs · disposable hosted instance with real HTTP and WebSockets.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { on, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

const title = 'Untitled board';
const note = { type: 'note', id: 'note', x: 0, y: 0, w: 120, h: 90, text: 'Keep this', color: 'yellow', fs: 14 };

async function fixture(t) {
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-empty-'));
  const sockets = new Set();
  const server = spawn(process.execPath, ['server/main.ts'], {
    cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: host, PORT: String(port), BRAINBOARD_DIR: dir, BRAINBOARD_PUBLIC_URL: origin },
  });
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const request = (cookie, path, method = 'GET', body) => fetch(origin + '/api/' + path, {
    method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  async function api(...args) {
    const res = await request(...args);
    assert.ok(res.ok, (args[2] ?? 'GET') + ' ' + args[1] + ' returned ' + res.status);
    return res.json();
  }
  const browser = async () => (await request('', 'session')).headers.get('set-cookie').split(';')[0];
  async function signup(cookie, expectedClaimed = 0) {
    const res = await request(cookie, 'auth/signup', 'POST', {
      name: 'Sam', email: 'sam@example.test', password: 'temporary-test-password',
    });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).claimed, expectedClaimed);
    return res.headers.getSetCookie().find(value => value.startsWith('bb_session=')).split(';')[0];
  }
  const draft = async owner => (await api(owner, 'boards', 'POST', { name: title, automatic: true })).id;
  async function connect(owner, id) {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws?board=' + id, { origin, headers: { cookie: owner } });
    sockets.add(ws);
    const messages = on(ws, 'message', { close: ['close'], signal: AbortSignal.timeout(10000) });
    const next = async () => JSON.parse(String((await messages.next()).value[0]));
    const welcome = await next();
    assert.equal(welcome.you.role, 'owner');
    let seq = 0;
    return {
      board: welcome.board,
      async edit(...ops) {
        ws.send(JSON.stringify({ t: 'ops', seq: ++seq, ops }));
        while ((await next()).seq !== seq) { /* ignore metadata, presence and credit updates */ }
      },
      putView(view) { ws.send(JSON.stringify({ t: 'view', put: view })); },
      async close() {
        const closed = once(ws, 'close', { signal: AbortSignal.timeout(3000) });
        ws.close();
        await closed;
        sockets.delete(ws);
      },
    };
  }
  async function visibility(owner, id, visible, q = 'untitled') {
    for (const endpoint of ['boards', 'board-search?q=' + encodeURIComponent(q)]) {
      assert.equal((await api(owner, endpoint)).some(b => b.id === id), visible, endpoint + ' ' + id);
    }
  }
  return { api, request, signup, draft, connect, visibility, anon: await browser(), other: await browser() };
}

test('an empty automatic board follows occupancy and permits the owner to reconnect', async t => {
  const { anon, other, draft, api, request, connect, visibility } = await fixture(t);
  const id = await draft(anon);
  await visibility(anon, id, false);
  const first = await connect(anon, id);
  const second = await connect(anon, id);
  await first.close();
  await visibility(anon, id, true);
  await visibility(other, id, false);
  assert.equal((await request(other, 'boards/' + id, 'PATCH', { keep: true })).status, 403);
  await second.close();
  await visibility(anon, id, false);
  assert.deepEqual(await api(anon, 'archives'), []);
  assert.equal((await api(anon, 'me?board=' + id)).role, 'owner');
  const rejoined = await connect(anon, id);
  await visibility(anon, id, true);
  await rejoined.edit({ k: 'put', item: note });
  await rejoined.close();
  // The last acknowledged edit is still waiting for its normal disk write.
  await visibility(anon, id, true);
  const reopened = await connect(anon, id);
  assert.deepEqual(reopened.board.items, [note]);
  await reopened.close();
});

test('clearing an automatic board removes it from a signed-in account only after the last tab leaves', async t => {
  const { signup, anon, draft, api, connect, visibility } = await fixture(t);
  const owner = await signup(anon);
  const id = await draft(owner);
  const tab = await connect(owner, id);
  await tab.edit({ k: 'put', item: note });
  await delay(350);
  assert.deepEqual((await api(owner, 'boards/' + id)).items, [note]);
  await tab.edit({ k: 'del', id: note.id });
  await visibility(owner, id, true);
  await tab.close();
  await visibility(owner, id, false);
  await delay(350);
  await visibility(owner, id, false);
  assert.deepEqual(await api(owner, 'archives'), []);
});

test('explicit saves, regular board creation, renames, views and sharing preserve empty boards', async t => {
  const { anon, signup, draft, api, connect, visibility } = await fixture(t);
  const blank = await draft(anon);
  const saved = await draft(anon);
  await api(anon, 'boards/' + saved, 'PATCH', { keep: true });
  const owner = await signup(anon, 1);
  await visibility(owner, blank, false);
  await visibility(owner, saved, true);
  const tab = await connect(owner, saved);
  await tab.edit({ k: 'put', item: note });
  await tab.edit({ k: 'del', id: note.id });
  await tab.close();
  const explicit = await api(owner, 'boards', 'POST', { name: title });
  const named = await draft(owner);
  await api(owner, 'boards/' + named, 'PATCH', { name: 'Weekly meeting' });
  const viewed = await draft(owner);
  const viewTab = await connect(owner, viewed);
  viewTab.putView({ id: 'view', name: 'Focus', x: 5, y: 15, w: 160, h: 120 });
  await viewTab.edit(); // Wait for the preceding view message to be processed.
  await viewTab.close();
  const shared = await draft(owner);
  await api(owner, 'boards/' + shared + '/invites', 'POST', { role: 'editor' });
  const published = await draft(owner);
  await api(owner, 'boards/' + published + '/visibility', 'PUT', { enabled: true });
  for (const id of [saved, explicit.id, viewed, shared, published]) await visibility(owner, id, true);
  await visibility(owner, named, true, 'weekly');
});

test('restoring a deliberately archived blank board keeps it even after disconnecting', async t => {
  const { anon, draft, api, connect, visibility } = await fixture(t);
  const id = await draft(anon);
  await api(anon, 'boards/' + id, 'DELETE');
  await visibility(anon, id, false);
  assert.equal((await api(anon, 'archives'))[0].id, id);
  await api(anon, 'archives/' + id + '/restore', 'POST');
  await visibility(anon, id, true);
  const tab = await connect(anon, id);
  await tab.close();
  await visibility(anon, id, true);
});

test('cleanup drops only an abandoned automatic blank and its ownership metadata after five minutes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-idle-'));
  const old = process.env.BRAINBOARD_DIR;
  process.env.BRAINBOARD_DIR = dir;
  t.after(async () => {
    if (old === undefined) delete process.env.BRAINBOARD_DIR;
    else process.env.BRAINBOARD_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  const { createBoard, boardExists, writeBoard } = await import('../server/store.ts');
  const { setOwner, getOwner } = await import('../server/sharing.ts');
  const { scheduleDraftCleanup, keepBoard } = await import('../server/realtime.ts');
  const make = () => createBoard(title, [], undefined, true);
  const [idle, active, saved, legacy] = await Promise.all([make(), make(), make(), createBoard(title)]);
  await setOwner(idle.id, 'user:casey');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const board of [idle, active, saved, legacy]) scheduleDraftCleanup(board.id);
  await keepBoard(saved.id);
  active.items.push(note);
  await writeBoard(active);
  t.mock.timers.tick(300000 - 1);
  assert.ok(await boardExists(idle.id));
  t.mock.timers.tick(1);
  t.mock.timers.reset();
  for (let i = 0; i < 100 && await getOwner(idle.id); i++) await delay(10);
  assert.ok(!await boardExists(idle.id));
  assert.equal(await getOwner(idle.id), null);
  for (const board of [active, saved, legacy]) assert.ok(await boardExists(board.id));
});
