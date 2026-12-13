// node --test tools/test-meow.mjs · an isolated instance of the production server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { CAPACITY, DIRECTORY_URL, SOCKET_PATH } from '../src/meow/room.ts';

async function eventually(read, timeout = 4000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(20);
  } while (Date.now() < end);
  assert.fail('Timed out waiting for ' + read);
}

test('Kittens MAXX live room', { timeout: 45_000 }, async t => {
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const socketUrl = 'ws://' + host + ':' + port + SOCKET_PATH;
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-meow-'));
  const child = spawn(process.execPath, ['server/main.ts'], {
    cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: host, PORT: String(port), BRAINBOARD_PUBLIC_URL: origin, BRAINBOARD_DIR: dir },
  });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.ws.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) });

  async function list() {
    const res = await fetch(origin + DIRECTORY_URL);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('set-cookie'), null);
    return res.json();
  }
  function connect() {
    const ws = new WebSocket(socketUrl, { origin });
    const events = [];
    const client = {
      ws, events, send(msg) { ws.send(JSON.stringify(msg)); },
      wait: (test, timeout) => eventually(() => events.find(test), timeout),
      closed: once(ws, 'close').then(([code]) => code),
    };
    ws.on('message', data => events.push(JSON.parse(String(data))));
    clients.push(client);
    return client;
  }
  const hello = c => c.wait(e => e.t === 'hello');
  const board = async (c, match, timeout) => (await c.wait(e => e.t === 'board' && match(e.data), timeout)).data;
  const welcome = c => board(c, data => data.t === 'welcome');
  const edit = (c, data) => c.send({ t: 'board', data });
  assert.deepEqual(await list(), { count: 0, capacity: 25, bots: 2 });
  const invalid = new WebSocket(socketUrl, { origin: 'https://outside.invalid' });
  assert.match((await once(invalid, 'error'))[0].message, /403/);

  const a = connect();
  const { game, you: first, now } = await hello(a);
  assert.ok(game.match.ends - now > 17000 && game.match.ends - now <= 18000);
  assert.equal(game.bots.length, 2);
  assert.equal(game.players.length, 1);
  assert.equal(game.music.dj, null);
  assert.equal(game.music.track, 0);
  const b = connect();
  const { you: second } = await hello(b);
  assert.notEqual(first, second);
  assert.equal((await list()).count, 2);

  const start = await welcome(a), other = await welcome(b);
  assert.equal(a.events[1].data.t, 'welcome');
  assert.equal(start.you.id, first);
  assert.equal(start.you.role, 'editor');
  assert.equal(start.board.name, 'Kittens MAXX');
  assert.equal(start.board.id, other.board.id);
  assert.equal(start.peers.filter(p => p.name.endsWith('(bot)')).length, 2);
  assert.equal(other.peers.find(p => p.id === first).name, start.you.name);
  assert.ok(!('marks' in game));
  // Only the native channel carries edits. Never accept profile information or private blob references.
  edit(a, { t: 'profile', name: 'Private account', picture: 'fox', color: '#001122' });
  edit(a, { t: 'presence', p: { cursor: { x: -20, y: 1 }, name: 'Private account' }, id: second });
  const presence = await board(b, data => data.t === 'presence' && data.id === first);
  assert.deepEqual(presence.p, { cursor: { x: -20, y: 1 } });
  const ink = { id: 'my-pen', color: 'blue', size: 4, add: [-20, 1, 80, 6] };
  edit(a, { t: 'ink', ink });
  assert.deepEqual(await board(b, d => d.t === 'ink'), { t: 'ink', ink, from: first });
  const sticker = { type: 'image', id: 'my-sticker', x: 153, y: 144, w: 72, h: 72, blob: 'kitten-5' };
  const stroke = { type: 'stroke', id: ink.id, color: ink.color, size: ink.size, points: [0, 0, 100, 0], x: -20, y: 1, w: 100, h: 0 };
  const text = { type: 'text', id: 'caption', x: 40, y: 150, w: 0, h: 0, color: 'purple', fs: 20, text: 'Meow', runs: [{ at: 1, bold: true }] };
  const shape = { ...text, type: 'shape', shape: 'ellipse', id: 'bubble', w: 100, h: 80 };
  const edge = { type: 'edge', id: 'link', from: text.id, to: shape.id, label: '', color: 'ink', fs: 14, sw: 2 };
  const ops = [stroke, sticker, text, shape, edge].map(item => ({ k: 'put', item }));
  ops.push({ k: 'order', ids: [...start.board.items.map(i => i.id), ...ops.map(o => o.item.id)] });
  edit(a, { t: 'ops', seq: 1, ops });
  await board(a, d => d.t === 'ack' && d.seq === 1);
  assert.deepEqual((await board(b, d => d.t === 'ops' && d.from === first)).ops, ops);
  edit(b, { t: 'ops', seq: 2, ops: [{ k: 'del', id: stroke.id }, { k: 'put', item: { ...sticker, blob: 'private-image' } }] });
  await board(b, d => d.t === 'error');
  assert.ok(!b.events.some(e => e.data?.t === 'ack' && e.data.seq === 2));
  assert.ok(!a.events.some(e => e.data?.t === 'ops' && e.data.from === second));
  edit(a, { t: 'ops', seq: 3, ops: [{ k: 'del', id: edge.id }] });
  await board(a, d => d.t === 'ack' && d.seq === 3);

  a.send({ t: 'vote', round: 99, side: 1 });
  a.send({ t: 'vote', round: 1, side: 0 });
  a.send({ t: 'vote', round: 1, side: 1 });
  assert.equal((await b.wait(e => e.t === 'match' && e.voter === first)).side, 0);
  a.send({ t: 'catch', id: game.yarn.id });
  const caught = await b.wait(e => e.t === 'yarn' && e.winner);
  assert.equal(caught.winner, first);
  assert.equal(caught.score, 1);
  b.send({ t: 'catch', id: game.yarn.id });

  a.send({ t: 'dj' });
  const dj = await b.wait(e => e.t === 'music' && e.music.dj);
  assert.equal(dj.music.dj, first);
  assert.ok(dj.music.until >= now + 120000);
  b.send({ t: 'dj' });
  b.send({ t: 'track', track: 2 });
  b.send({ t: 'video', video: '12345678901' });
  b.send({ t: 'leave-dj' });
  await b.wait(e => e.t === 'error');
  a.send({ t: 'track', track: 9 });
  a.send({ t: 'track', track: 1 });
  a.send({ t: 'video', video: 'https://outside.invalid/' });
  await a.wait(e => e.t === 'error');
  const video = 'abCD_e-f123';
  a.send({ t: 'video', video });
  assert.equal((await b.wait(e => e.t === 'music' && e.music.video === video)).music.track, 1);
  assert.deepEqual(b.events.filter(e => e.t === 'music').map(e => e.music.track), [0, 1, 1]);

  // Late joins see current art, votes, scores and music. A burst of simultaneous joins stops at 25.
  const crowd = Array.from({ length: CAPACITY - 2 }, connect);
  const joined = await Promise.all(crowd.map(hello));
  const latest = joined.find(e => e.game.players.length === CAPACITY).game;
  assert.equal(new Set(latest.players.map(p => p.name)).size, CAPACITY);
  const snapshot = await welcome(crowd[0]);
  assert.deepEqual(snapshot.board.items.find(item => item.id === stroke.id), stroke);
  assert.deepEqual(snapshot.board.items.find(item => item.id === sticker.id), sticker);
  assert.ok(!snapshot.board.items.some(item => item.id === edge.id));
  assert.ok(!JSON.stringify(snapshot).includes('Private account'));
  assert.deepEqual(latest.match.votes, [1, 0]);
  assert.equal(latest.players.find(p => p.id === first).score, 1);
  assert.equal(latest.players.find(p => p.id === second).score, 0);
  assert.equal(latest.music.video, video);
  assert.equal(await connect().closed, 4425);
  assert.deepEqual(await list(), { count: 25, capacity: 25, bots: 2 });
  for (const c of crowd) c.ws.close();
  await eventually(async () => (await list()).count === 2);
  const replacement = connect();
  await hello(replacement);
  assert.equal((await list()).count, 3);

  // Observe actual timer-driven play rather than changing the client's clock.
  const bot = await board(b, d => d.t === 'presence' && d.id.startsWith('bot-'), 5000);
  assert.ok(Math.abs(bot.p.cursor.x) >= 370 && Math.abs(bot.p.cursor.x) <= 490 && Math.abs(bot.p.cursor.y) <= 210);
  const stamp = await board(b, d => d.t === 'ops' && d.from.startsWith('bot-'), 9000);
  const emoji = stamp.ops.find(o => o.k === 'put').item;
  assert.equal(emoji.type, 'text');
  edit(b, { t: 'ops', seq: 3, ops: [{ k: 'put', item: { ...emoji, text: 'Edited' } }] });
  await board(b, d => d.t === 'ack' && d.seq === 3);
  await b.wait(e => e.t === 'yarn' && !e.winner, 7000);
  const result = await b.wait(e => e.t === 'match' && e.match.result, 20000);
  assert.equal(result.match.result, 'left');
  assert.equal(result.wins[game.match.cats[0]], 1);
  const next = await a.wait(e => e.t === 'match' && e.match.round === 2, 5500);
  assert.deepEqual(next.match.votes, [0, 0]);
  assert.notDeepEqual(next.match.cats, game.match.cats);

  a.ws.close();
  const released = await b.wait(e => e.t === 'music' && e.music.dj === null);
  assert.equal(released.music.video, null);
  b.send({ t: 'dj' });
  await replacement.wait(e => e.t === 'music' && e.music.dj === second);
  b.ws.close();
  replacement.ws.close();
  await eventually(async () => (await list()).count === 0);
  const newPlayer = connect();
  const fresh = (await hello(newPlayer)).game;
  assert.equal(fresh.match.round, 1);
  const reset = await welcome(newPlayer);
  assert.notEqual(reset.board.id, start.board.id);
  assert.ok(!reset.board.items.some(item => [sticker.id, stroke.id, emoji.id].includes(item.id)));
  assert.ok(fresh.wins.every(n => n === 0));
  assert.equal(fresh.music.dj, null);
  assert.equal(fresh.music.track, 0);
});
