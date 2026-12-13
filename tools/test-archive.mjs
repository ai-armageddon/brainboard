// Exercise the production board API and realtime persistence against a temporary store.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { on, once } from 'node:events';
import { access, mkdtemp, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

const day = 86_400_000;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-archive-'));
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  let server;
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const stopped = once(server, 'exit');
    server.kill();
    await stopped;
  }
  async function restart() {
    await stop();
    server = spawn(process.execPath, ['server/main.ts'], {
      cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), BRAINBOARD_DIR: dir, BRAINBOARD_PUBLIC_URL: origin },
    });
    await Promise.race([
      once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
      once(server, 'exit').then(([code]) => { throw Error('Archive test server exited with ' + code); }),
    ]);
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  await restart();
  const request = (cookie, path, method = 'GET', body) => fetch(origin + '/api/' + path, {
    method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  const api = async (...args) => {
    const response = await request(...args);
    assert.ok(response.ok, `${args[2] || 'GET'} ${args[1]} returned ${response.status}`);
    return response.json();
  };
  const identity = async () => (await request('', 'session')).headers.get('set-cookie').split(';')[0];
  return { origin, dir, restart, request, api, owner: await identity(), guest: await identity() };
}

test('archiving preserves the last live edit, hides the board and restores access only on request', async t => {
  const { api, request, origin, owner, guest } = await fixture(t);
  const { id } = await api(owner, 'boards', 'POST', { name: 'Field notes' });
  const board = 'boards/' + id;
  const archive = 'archives/' + id;
  const { token } = await api(owner, board + '/invites', 'POST', { role: 'editor' });
  const invite = 'me?board=' + id + '&invite=' + token;
  const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws?board=' + id + '&invite=' + token + '&name=Maya', {
    headers: { cookie: guest },
  });
  t.after(() => ws.terminate());
  const messages = on(ws, 'message', { signal: AbortSignal.timeout(5000), close: ['close'] });
  const message = async () => JSON.parse((await messages.next()).value[0]);
  assert.equal((await message()).you.role, 'editor');
  const note = { type: 'note', id: 'bird', x: 0, y: 0, w: 120, h: 90, text: 'Heron', color: 'yellow', fs: 14 };
  const view = { id: 'path', name: 'Path', x: 5, y: 15, w: 160, h: 120 };
  async function edit(item, seq) {
    ws.send(JSON.stringify({ t: 'ops', seq, ops: [{ k: 'put', item }] }));
    while ((await message()).seq !== seq) { /* skip credit and metadata updates */ }
  }
  // Each action must include edits acknowledged before the delayed disk write.
  ws.send(JSON.stringify({ t: 'view', put: view }));
  await edit(note, 1);
  await api(owner, board, 'PATCH', { name: 'Field notes revised' });
  const updated = { ...note, text: 'Two herons' };
  await edit(updated, 2);
  const closed = once(ws, 'close', { signal: AbortSignal.timeout(5000) });
  await api(owner, board, 'DELETE');
  assert.equal((await closed)[0], 4410);
  const [entry] = await api(owner, 'archives');
  assert.equal(entry.id, id);
  assert.equal(entry.name, 'Field notes revised');
  assert.equal(entry.itemCount, 1);
  assert.equal(Date.parse(entry.expiresAt) - Date.parse(entry.archivedAt), 30 * day);
  assert.deepEqual(await api(guest, 'archives'), []);
  assert.deepEqual(await api(guest, 'shared'), []);
  assert.deepEqual(await api(owner, 'board-search?q=Field'), []);
  assert.ok(!(await request(guest, invite)).ok);
  assert.ok(!(await request(guest, board + '/export?format=json&invite=' + token)).ok);
  assert.equal((await request(guest, archive + '/restore', 'POST')).status, 404);
  assert.equal((await request(guest, archive, 'DELETE')).status, 404);
  await delay(350); // A stale persist timer must not resurrect the archived board.
  assert.deepEqual(await api(owner, 'boards'), []);
  const restore = () => request(owner, archive + '/restore', 'POST');
  const responses = await Promise.all([restore(), restore()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 404]);
  assert.equal((await responses.find(r => r.ok).json()).id, id);
  const restored = await api(owner, board);
  assert.deepEqual(restored.items, [updated]);
  assert.deepEqual(restored.views, [view]);
  assert.equal((await api(guest, invite)).role, 'editor');
  assert.equal((await api(guest, 'shared'))[0].id, id);
  assert.deepEqual(await api(owner, 'archives'), []);
  assert.equal((await request(owner, archive, 'DELETE')).status, 404);
  assert.equal((await api(owner, board)).name, 'Field notes revised');
  await api(owner, board, 'DELETE');
  const stale = '?archivedAt=' + encodeURIComponent(entry.archivedAt);
  assert.equal((await request(owner, archive + stale, 'DELETE')).status, 404);
  assert.equal((await request(owner, archive + '/restore' + stale, 'POST')).status, 404);
  assert.equal((await api(owner, 'archives'))[0].id, id);
});

test('archived boards follow account creation and permanent deletion survives a restart', async t => {
  const { dir, owner, guest, api, request, restart } = await fixture(t);
  const { id } = await api(owner, 'boards', 'POST', { name: 'Report' });
  await api(owner, 'boards/' + id, 'DELETE');
  const signup = await request(owner, 'auth/signup', 'POST', {
    name: 'Sam', email: 'sam@example.test', password: 'temporary-archive-test',
  });
  assert.equal(signup.status, 201);
  const signed = signup.headers.getSetCookie().find(c => c.startsWith('bb_session=')).split(';')[0];
  await restart();
  assert.deepEqual(await api(owner, 'archives'), []);
  assert.deepEqual(await api(guest, 'archives'), []);
  assert.equal((await api(signed, 'archives'))[0].id, id);
  await api(signed, 'archives/' + id, 'DELETE');
  await restart();
  assert.deepEqual(await api(signed, 'archives'), []);
  assert.equal((await request(signed, 'archives/' + id + '/restore', 'POST')).status, 404);
  assert.deepEqual(await api(signed, 'boards'), []);
  assert.deepEqual(await readdir(join(dir, 'archives')), []);
  await assert.rejects(access(join(dir, 'sharing', id + '.json')), { code: 'ENOENT' });
});

test('expiry removes old archives and image cleanup preserves photos in recoverable boards', async t => {
  const { dir, owner, api, request, restart } = await fixture(t);
  const picture = { id: 'pic', type: 'image', blob: 'heron', x: 0, y: 0, w: 30, h: 40 };
  const keep = await api(owner, 'boards', 'POST', { name: 'Keep', items: [picture] });
  const remove = await api(owner, 'boards', 'POST', { name: 'Expire' });
  await api(owner, 'boards/' + keep.id, 'DELETE');
  await api(owner, 'boards/' + remove.id, 'DELETE');
  const folder = join(dir, 'archives');
  const file = (await readdir(folder)).find(f => f.startsWith(remove.id + '-'));
  const expired = join(folder, remove.id + '-' + (Date.now() - 31 * day) + '.json');
  await rename(join(folder, file), expired);
  const legacy = join(dir, 'trash', 'legacy-' + (Date.now() - 60 * day) + '.json');
  await writeFile(legacy, JSON.stringify({ id: 'legacy', name: 'Old backup', items: [] }));
  const image = join(dir, 'images', picture.blob + '.png');
  const old = new Date(Date.now() - 2 * day);
  const orphan = join(dir, 'images', 'orphan.png');
  for (const path of [image, orphan]) {
    await writeFile(path, 'test image');
    await utimes(path, old, old);
  }
  await restart();
  // Cleanup runs asynchronously after the server starts listening.
  for (let i = 0; i < 80 && await access(orphan).then(() => true, () => false); i++) await delay(25);
  await assert.rejects(access(orphan), { code: 'ENOENT' });
  assert.deepEqual((await api(owner, 'archives')).map(a => a.id), [keep.id]);
  assert.equal((await request(owner, 'archives/' + remove.id + '/restore', 'POST')).status, 404);
  await assert.rejects(access(expired), { code: 'ENOENT' });
  await access(legacy);
  await api(owner, 'archives/' + keep.id + '/restore', 'POST');
  await access(image);
});
