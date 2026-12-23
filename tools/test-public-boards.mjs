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

async function sharingServer(t) {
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
  async function joinBoard(board, cookie, name, invite = '') {
    const params = new URLSearchParams({ board, name, invite });
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws?' + params, { origin, headers: { cookie } });
    sockets.push(ws);
    const welcome = JSON.parse(String((await once(ws, 'message'))[0]));
    assert.equal(welcome.t, 'welcome');
    return { ws, welcome };
  }
  return { api, request, owner, guest, joinBoard };
}

test('public directory is opt-in, viewer-only and counts people rather than tabs', { timeout: 30000 }, async t => {
  const { api, request, owner, guest, joinBoard } = await sharingServer(t);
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
    const { ws, welcome } = await joinBoard(id, cookie, nickname, invite);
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

test('a forwarded link grants its role without supplying a visitor identity', { timeout: 30000 }, async t => {
  const { api, request, owner, guest, joinBoard } = await sharingServer(t);
  const other = (await request('', 'session')).headers.get('set-cookie').split(';')[0];
  const { id } = await api(owner, 'boards', 'POST', { name: 'Design review' });
  const board = 'boards/' + id;
  const invite = board + '/invites';
  const email = 'private-recipient@example.test';
  const { token } = await api(owner, invite, 'POST', { role: 'editor', label: 'Private label', email });
  const emailOnly = await api(owner, invite, 'POST', { role: 'viewer', email });
  const me = token => 'me?board=' + id + '&invite=' + token;
  const link = async () => (await api(owner, board + '/share')).invites.find(i => i.token === token);
  for (const [access, role] of [[token, 'editor'], [emailOnly.token, 'viewer']]) {
    const details = await api(guest, me(access));
    assert.ok(details.ownerId);
    assert.deepEqual(details, { board: 'Design review', from: 'Board owner', ownerId: details.ownerId, role });
  }
  assert.equal((await api(owner, me(token))).role, 'owner');
  assert.equal((await request(guest, board + '/share?invite=' + token)).status, 403);
  assert.deepEqual((await api(owner, 'boards'))[0].sharedWith, []);

  async function join(cookie, name) {
    const { ws, welcome } = await joinBoard(id, cookie, name, token);
    assert.equal(welcome.you.name, name);
    assert.equal(welcome.you.role, 'editor');
    assert.doesNotMatch(JSON.stringify(welcome), /Private label|private-recipient|anon:|user:/);
    return ws;
  }
  const first = await join(guest, 'Sam');
  const duplicate = await join(guest, 'Sam');
  const second = await join(other, 'Sam');
  const active = await link();
  assert.equal(active.label, 'Private label');
  assert.equal(active.joined, 2);
  assert.equal(active.online.length, 2, 'two people, even with the same name and three tabs');
  assert.deepEqual(active.recent, []);
  assert.doesNotMatch(JSON.stringify(active), /anon:|user:|"members"|"userId"/);
  for (const cookie of [guest, other]) {
    const shared = await api(cookie, 'shared');
    assert.deepEqual(shared.map(b => b.id), [id]);
    assert.doesNotMatch(JSON.stringify(shared), /Private label|private-recipient/);
  }

  first.send(JSON.stringify({ t: 'profile', name: 'Jordan' }));
  await t.waitFor(async () => assert.ok((await link()).online.some(p => p.name === 'Jordan')));
  first.close();
  await once(first, 'close');
  duplicate.close();
  await once(duplicate, 'close');
  await t.waitFor(async () => {
    const { online, recent } = await link();
    assert.deepEqual(online.map(p => p.name), ['Sam']);
    assert.deepEqual(recent.map(p => p.name), ['Jordan']);
    assert.ok(recent[0].at);
  });
  assert.deepEqual((await api(owner, 'boards'))[0].sharedWith.sort(), ['Jordan', 'Sam']);
  const returning = await join(guest, 'Jordan');
  assert.deepEqual((await link()).recent, []);
  const changed = await api(owner, invite + '/' + token, 'PATCH', { label: 'New label', role: 'viewer' });
  assert.doesNotMatch(JSON.stringify(changed), /anon:|user:|"members"|"userId"/);
  const details = await api(other, me(token));
  assert.equal(details.role, 'viewer');
  assert.doesNotMatch(JSON.stringify(details), /New label|private-recipient|Jordan|Sam/);
  const revoked = Promise.all([second, returning].map(ws => once(ws, 'close')));
  await api(owner, invite + '/' + token, 'DELETE');
  assert.deepEqual((await revoked).map(([code]) => code), [4403, 4403]);
  assert.equal((await request(other, me(token))).status, 403);
  assert.deepEqual(await api(guest, 'shared'), []);
  assert.deepEqual(await api(other, 'shared'), []);
});

test('an addressed invite stays separate from the account or browser that opens it', { timeout: 30000 }, async t => {
  const { api, request, owner, guest, joinBoard } = await sharingServer(t);
  const credentials = { name: 'Intended recipient', email: 'invited@example.test', password: 'temporary-invite-test' };
  const signup = await request('', 'auth/signup', 'POST', credentials);
  assert.ok(signup.ok);
  const account = signup.headers.getSetCookie().find(c => c.startsWith('bb_session=')).split(';')[0];
  const { id } = await api(owner, 'boards', 'POST', { name: 'Sprint' });
  const board = 'boards/' + id;
  const { token, forAccount } = await api(owner, board + '/invites', 'POST', { role: 'viewer', email: credentials.email });
  assert.equal(forAccount, true);
  assert.deepEqual((await api(account, 'shared')).map(b => b.id), [id]);
  assert.deepEqual(await api(guest, 'shared'), []);
  const details = await api(guest, 'me?board=' + id + '&invite=' + token);
  assert.equal(details.role, 'viewer');
  assert.doesNotMatch(JSON.stringify(details), /Intended recipient|invited@example.test/);
  const original = await joinBoard(id, account, credentials.name, token);
  const forwarded = await joinBoard(id, guest, 'New visitor', token);
  assert.equal((await api(guest, 'session')).user, null);
  assert.equal(forwarded.welcome.you.name, 'New visitor');
  assert.notEqual(forwarded.welcome.you.id, original.welcome.you.id);
  const link = async () => (await api(owner, board + '/share')).invites[0];
  assert.equal((await link()).joined, 2);

  // A guest who signs in should keep the board, even if the old anonymous tab closes later.
  const login = await request(guest, 'auth/login', 'POST', credentials);
  assert.ok(login.ok);
  const closed = once(forwarded.ws, 'close');
  forwarded.ws.close();
  await closed;
  await t.waitFor(async () => assert.equal((await link()).online.length, 1));
  assert.equal((await link()).joined, 1);
  assert.deepEqual(await api(guest, 'shared'), []);
  assert.deepEqual((await api(account, 'shared')).map(b => b.id), [id]);
});
