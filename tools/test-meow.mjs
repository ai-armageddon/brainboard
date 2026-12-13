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

  // The server owns identities and rejects malformed artwork and coordinates.
  a.send({ t: 'cursor', x: -20, y: 1 });
  a.send({ t: 'cursor', x: 150, y: 140, id: second, name: 'fake' });
  assert.deepEqual(await b.wait(e => e.t === 'cursor' && e.id === first), { t: 'cursor', id: first, x: 150, y: 140 });
  await delay(60);
  a.send({ t: 'cursor', x: 153, y: 144, pen: 2 });
  assert.equal((await b.wait(e => e.t === 'cursor' && e.id === first && e.x === 153)).pen, 2);
  a.send({ t: 'stamp', stamp: 42, x: 0, y: 0 });
  a.send({ t: 'ink', color: 0, points: [100, 200, 300] });
  a.send({ t: 'ink', color: 0, points: Array(514).fill(20) });
  a.send({ t: 'ink', color: 2, points: [100, 110, 120, 130], owner: second });
  const { mark } = await b.wait(e => e.t === 'mark' && e.mark.owner === first);
  assert.equal(mark.kind, 'ink');
  assert.deepEqual(mark.points, [100, 110, 120, 130]);
  b.send({ t: 'stamp', stamp: 13, x: 250, y: 500 });
  const sticker = await a.wait(e => e.t === 'mark' && e.mark.owner === second);
  a.send({ t: 'undo' });
  assert.equal((await b.wait(e => e.t === 'remove')).id, mark.id);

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
  assert.equal(latest.marks.filter(m => !m.owner.startsWith('bot-')).length, 1);
  assert.deepEqual(latest.marks.find(m => m.owner === second), sticker.mark);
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
  await b.wait(e => e.t === 'cursor' && e.id.startsWith('bot-'), 5000);
  await b.wait(e => e.t === 'mark' && e.mark.owner.startsWith('bot-'), 9000);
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
  const fresh = (await hello(connect())).game;
  assert.equal(fresh.match.round, 1);
  assert.equal(fresh.marks.length, 0);
  assert.ok(fresh.wins.every(n => n === 0));
  assert.equal(fresh.music.dj, null);
  assert.equal(fresh.music.track, 0);
});
