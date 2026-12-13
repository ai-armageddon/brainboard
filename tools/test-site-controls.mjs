// node --test tools/test-site-controls.mjs — uses a fresh local server and private test data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

async function fixture(t, monitor = false) {
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-controls-'));
  const operations = join(dir, 'operations');
  if (monitor) await mkdir(operations);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, ['server/main.ts'], {
    cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), BRAINBOARD_DIR: dir, BRAINBOARD_PUBLIC_URL: origin },
  });
  t.after(async () => {
    if (server.exitCode === null) {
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
    assert.ok(res.ok, `${args[2] ?? 'GET'} ${args[1]} returned ${res.status}`);
    return res.json();
  }
  const anon = (await request('', 'session')).headers.get('set-cookie').split(';')[0];
  return { origin, operations, api, request, anon };
}

test('controls gate new actions while preserving existing users, links, and revocation', async t => {
  const { operations, api, request, anon } = await fixture(t);
  const controls = join(operations, 'controls.json');
  const owner = { name: 'River', email: 'river@example.test', password: 'local-test-owner' };
  const signup = await request(anon, 'auth/signup', 'POST', owner);
  assert.equal(signup.status, 201);
  const signed = signup.headers.getSetCookie().find(c => c.startsWith('bb_session=')).split(';')[0];
  const board = 'boards/' + (await api(signed, 'boards', 'POST', { name: 'Sketch' })).id;
  const invite = board + '/invites', visibility = board + '/visibility';
  const link = token => 'me?board=' + board.split('/')[1] + '&invite=' + token;
  const { token } = await api(signed, invite, 'POST', { role: 'editor' });
  const { publicToken } = await api(signed, visibility, 'PUT', { enabled: true });
  await assert.rejects(access(operations), { code: 'ENOENT' });
  await mkdir(operations);
  const options = 'auth/passkey/register/options';
  const { flow } = await api(anon, options, 'POST', { name: 'New person' });
  const next = { ...owner, email: 'new@example.test' };
  const set = flags => writeFile(controls, JSON.stringify({
    version: 1, signups: false, invites: false, publishing: false, updatedAt: null, ...flags,
  }));
  await set({});
  assert.equal((await request(anon, 'auth/signup', 'POST', next)).status, 403);
  assert.equal((await request(anon, options, 'POST', { name: 'New person' })).status, 403);
  // A signup flow begun before the switch must be blocked even for a signed-in caller.
  assert.equal((await request(signed, 'auth/passkey/register/verify', 'POST', { flow })).status, 403);
  assert.ok((await api(signed, options, 'POST', {})).flow);
  assert.equal((await api(signed, 'session')).user.name, owner.name);
  assert.equal((await api(anon, 'auth/login', 'POST', owner)).user.name, owner.name);
  assert.equal((await request(signed, invite, 'POST', {})).status, 403);
  assert.equal((await api(anon, link(token))).role, 'editor');
  assert.equal((await api(anon, link(publicToken))).role, 'viewer');
  assert.equal((await api(signed, visibility, 'PUT', { enabled: true })).publicToken, publicToken);
  assert.equal((await request(signed, visibility, 'PUT', { enabled: true, listed: true })).status, 403);
  assert.deepEqual(await api(anon, 'public-boards'), []);
  await api(signed, invite + '/' + token, 'DELETE');
  await api(signed, visibility, 'PUT', { enabled: false });
  assert.equal((await request(anon, link(token))).status, 403);
  assert.equal((await request(anon, link(publicToken))).status, 403);
  assert.equal((await request(signed, visibility, 'PUT', { enabled: true })).status, 403);
  await set({ invites: true, updatedAt: new Date().toISOString() });
  assert.ok((await api(signed, invite, 'POST', {})).token);
  assert.equal((await request(anon, 'auth/signup', 'POST', next)).status, 403);
  await writeFile(controls, '{broken json');
  assert.equal((await request(signed, invite, 'POST', {})).status, 503);
  assert.equal((await request(anon, 'auth/signup', 'POST', next)).status, 503);
  assert.equal((await api(signed, 'session')).user.name, owner.name);
  await set({ publishing: 'yes' });
  assert.equal((await request(signed, visibility, 'PUT', { enabled: true })).status, 503);
  await rm(controls);
  assert.ok((await api(signed, visibility, 'PUT', { enabled: true })).publicToken);
  assert.equal((await request(anon, 'auth/signup', 'POST', next)).status, 201);
});

test('local snapshots count connections, occupied boards and voice without personal data', { timeout: 25000 }, async t => {
  const { operations, origin, api, anon } = await fixture(t, true);
  async function snapshot(connections, boards, voice) {
    for (let i = 0; i < 80; i++) {
      const text = await readFile(join(operations, 'live.json'), 'utf8').catch(err => {
        if (err.code !== 'ENOENT') throw err;
      });
      const data = text && JSON.parse(text);
      if (data?.connections === connections) {
        assert.equal(new Date(data.asOf).toISOString(), data.asOf);
        assert.deepEqual(data, { asOf: data.asOf, site: origin, connections, boards, voice });
        return;
      }
      await delay(100);
    }
    assert.fail('No snapshot with ' + connections + ' connections');
  }
  await snapshot(0, 0, 0);
  const a = await api(anon, 'boards', 'POST', { name: 'Sketch' });
  const b = await api(anon, 'boards', 'POST', { name: 'Notes' });
  const sockets = [];
  t.after(() => sockets.forEach(ws => ws.terminate()));
  for (const { id } of [a, a, b]) {
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws?board=' + id + '&name=Private', { headers: { cookie: anon } });
    sockets.push(ws);
    const [welcome] = await once(ws, 'message', { signal: AbortSignal.timeout(5000) });
    assert.equal(JSON.parse(welcome).t, 'welcome');
  }
  sockets[2].send(JSON.stringify({ t: 'voice', on: true, muted: true }));
  await snapshot(3, 2, 1);
  sockets[2].close();
  await snapshot(2, 1, 0);
});
