// node --test tools/test-public-boards.mjs · real HTTP and WebSockets with disposable board data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

test('public directory is opt-in, viewer-only and counts people rather than tabs', { timeout: 30000 }, async t => {
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-public-'));
  const server = spawn(process.execPath, ['server/main.ts'], {
    cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: host, PORT: String(port), BRAINBOARD_DIR: dir, BRAINBOARD_PUBLIC_URL: origin },
  });
  const sockets = [];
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
    assert.ok(res.ok, (args[2] ?? 'GET') + ' ' + args[1].split('?')[0] + ' returned ' + res.status);
    return res.json();
  }

  const signup = await request('', 'auth/signup', 'POST', {
    name: 'Board owner', email: 'owner@example.test', password: 'only-for-this-temporary-test',
  });
  assert.ok(signup.ok);
  const owner = signup.headers.getSetCookie().find(c => c.startsWith('bb_session=')).split(';')[0];
  const guest = (await request('', 'session')).headers.get('set-cookie').split(';')[0];
  const name = 'Public sketchbook';
  await api(owner, 'boards', 'POST', { name: 'Private plans' });
  const profile = await api(owner, 'boards', 'POST', { name: 'Only on my profile' });
  await api(owner, 'boards/' + profile.id + '/visibility', 'PUT', { enabled: true });
  const { id } = await api(owner, 'boards', 'POST', { name });
  const board = 'boards/' + id;
  const share = () => api(owner, board + '/share');
  const visibility = body => api(owner, board + '/visibility', 'PUT', body);
  const { token: editor } = await api(owner, board + '/invites', 'POST', {
    role: 'editor', label: 'Private invite', email: 'recipient@example.test',
  });
  const { publicToken: token } = await visibility({ enabled: true });
  assert.ok(token && token !== editor);
  const lookup = 'me?board=' + id + '&invite=' + token;
  assert.equal((await api(guest, lookup)).role, 'viewer');
  const publish = { enabled: true, listed: true };
  assert.equal((await request(guest, board + '/visibility?invite=' + editor, 'PUT', publish)).status, 403);
  assert.equal((await share()).listed, false);
  assert.deepEqual(await api(guest, 'public-boards'), []);
  assert.equal((await visibility(publish)).publicToken, token);
  assert.equal((await share()).listed, true);

  // Exact shape deliberately excludes names of visitors, account IDs, emails and editor credentials.
  async function check(live, cookie = guest) {
    let rows;
    for (let i = 0; i < 30; i++) {
      rows = await api(cookie, 'public-boards');
      if (rows[0]?.live === live) break;
      await delay(25);
    }
    assert.deepEqual(rows, [{ id, name, token, live, mine: cookie === owner }]);
  }
  async function connect(cookie, nickname, invite = '') {
    const params = new URLSearchParams({ board: id, name: nickname, invite });
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws?' + params, { origin, headers: { cookie } });
    sockets.push(ws);
    const welcome = JSON.parse(String((await once(ws, 'message'))[0]));
    assert.equal(welcome.you.role, cookie === owner ? 'owner' : 'viewer');
    assert.ok(!welcome.board.items.some(item => item.id === 'unauthorized'));
    return ws;
  }
  await check(0, '');
  const hostTab = await connect(owner, 'Same name');
  const hostCopy = await connect(owner, 'Different name');
  await check(1, owner);
  const watch = await connect(guest, 'Same name', token);
  const denied = once(watch, 'message');
  const item = { type: 'text', id: 'unauthorized', text: 'Test', x: 0, y: 0, w: 64, h: 32, fs: 16, color: 'ink' };
  watch.send(JSON.stringify({ t: 'ops', seq: 1, ops: [{ k: 'put', item }] }));
  assert.deepEqual(JSON.parse(String((await denied)[0])), { t: 'role', role: 'viewer' });
  const secondTab = await connect(guest, 'Second tab', token);
  await check(2);
  const closed = Promise.all([hostCopy, secondTab].map(ws => once(ws, 'close')));
  hostCopy.close();
  secondTab.close();
  await closed;
  await check(2);
  hostTab.close();
  await check(1);

  assert.equal((await visibility({ enabled: true, listed: false })).publicToken, token);
  assert.deepEqual(await api(guest, 'public-boards'), []);
  assert.equal((await api(guest, lookup)).role, 'viewer');
  assert.equal(watch.readyState, WebSocket.OPEN);
  await visibility(publish);
  await check(1);
  const revoked = once(watch, 'close');
  await visibility({ enabled: false });
  assert.equal((await revoked)[0], 4403);
  assert.equal((await request(guest, lookup)).status, 403);
  assert.deepEqual(await api(guest, 'public-boards'), []);

  const { publicToken } = await visibility(publish);
  assert.ok(publicToken && publicToken !== token);
  assert.deepEqual(await api(guest, 'public-boards'), [{ id, name, token: publicToken, live: 0, mine: false }]);
  const visitor = await connect(guest, 'Reader', publicToken);
  const archived = once(visitor, 'close');
  await api(owner, board, 'DELETE');
  assert.equal((await archived)[0], 4410);
  assert.deepEqual(await api(owner, 'public-boards'), []);
  assert.equal((await request(guest, 'me?board=' + id + '&invite=' + publicToken)).status, 403);
});
