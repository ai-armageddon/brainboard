// node --test tools/test-tictactoe.mjs · production socket/API, isolated storage and credentials.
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
import { LISTING, SOCKET } from '../src/tictactoe/room.ts';

async function until(check) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(10);
  }
  assert.fail('Timed out waiting for ' + check);
}

test('public and private Tic-Tac-Toe tables', { timeout: 30_000 }, async t => {
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const url = 'ws://' + host + ':' + port + SOCKET;
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-ttt-'));
  // Advance only the child server clock for multi-minute inactivity tests.
  const bootstrap = `
    const now = Date.now;
    let offset = 0;
    Date.now = () => now() + offset;
    process.on('message', ms => { offset += ms; process.send('ok'); });
    await import('./server/main.ts');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', bootstrap], {
    cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    env: { ...process.env, HOST: host, PORT: String(port), BRAINBOARD_PUBLIC_URL: origin, BRAINBOARD_DIR: dir },
  });
  const advance = async ms => { child.send(ms); await once(child, 'message'); };
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) });

  async function list() {
    const res = await fetch(origin + LISTING);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('set-cookie'), null);
    return res.json();
  }
  async function connect(mode, options = {}) {
    const ws = new WebSocket(url, { origin });
    sockets.push(ws);
    const c = { ws, events: [], errors: [], send: msg => ws.send(JSON.stringify(msg)) };
    ws.on('message', data => {
      const event = JSON.parse(String(data));
      c.events.push(event);
      if (event.game) c.game = event.game;
      if (event.me) c.me = event.me;
      if (event.t === 'error') c.errors.push(event.message);
    });
    ws.on('close', code => { c.closed = code; });
    await once(ws, 'open');
    c.send({ t: 'join', mode, ...options });
    await until(() => c.me || c.closed);
    return c;
  }
  async function denied(c, msg) {
    const before = c.errors.length;
    c.send(msg);
    await until(() => c.errors.length > before);
  }
  async function move(c, cell, sticker = false) {
    const round = c.game.round;
    c.send({ t: 'move', cell, round, sticker });
    await until(() => c.game.cells[cell] === c.me.seat);
  }

  const outside = new WebSocket(url, { origin: 'https://outside.invalid' });
  assert.match((await once(outside, 'error'))[0].message, /403/);
  assert.equal((await connect('private', { key: 'unknown' })).closed, 4404);
  assert.equal((await connect('create', { t: 'move' })).closed, 4400);

  const a = await connect('play', { name: 'Private account' });
  const viewer = await connect('watch', { resume: a.me.resume, seat: 'O' });
  assert.equal(a.me.seat, 'X');
  assert.notEqual(a.me.name, 'Private account');
  assert.deepEqual(viewer.me.canSit, []);
  await denied(viewer, { t: 'sit', seat: 'O' });
  await denied(a, { t: 'move', cell: 0, round: 1 });
  const b = await connect('play');
  const spare = await connect('play');
  assert.equal(b.me.seat, 'O');
  assert.equal(spare.me.seat, null);
  assert.deepEqual(spare.me.canSit, ['X', 'O']);
  assert.deepEqual(await list(), { players: 2, spectators: 2, reserved: 0 });
  for (let i = 0; i < 5; i++) viewer.send({ t: 'react', sticker: 7, name: 'fake', seat: 'X' });
  await denied(viewer, { t: 'move', cell: 5, round: 1 });
  const reactions = viewer.events.filter(e => e.t === 'react');
  assert.deepEqual(reactions, [{ t: 'react', name: viewer.me.name, seat: null, sticker: 7 }]);
  await denied(b, { t: 'move', cell: 5, round: 1 });
  await denied(a, { t: 'move', cell: -1, round: 1 });
  await move(a, 0, true);
  await denied(b, { t: 'move', cell: 0, round: 1 });
  for (const [c, i] of [[b, 3], [a, 1], [b, 4], [a, 2]]) await move(c, i);
  await until(() => viewer.game.result === 'X');
  assert.deepEqual(viewer.game.line, [0, 1, 2]);
  assert.deepEqual(viewer.game.stickers, [0]);
  assert.equal(viewer.game.score.X, 1);
  assert.ok(!JSON.stringify(viewer.events).includes(a.me.resume));
  await denied(a, { t: 'move', cell: 8, round: 1 });
  a.send({ t: 'rematch' });
  a.send({ t: 'rematch' });
  await until(() => b.game.rematch.length === 1);
  assert.equal(b.game.round, 1);
  b.send({ t: 'rematch' });
  await until(() => b.game.round === 2);
  assert.equal(b.game.turn, 'O');
  assert.deepEqual(b.game.stickers, []);
  await denied(b, { t: 'move', cell: 2, round: 1 });
  for (const [i, cell] of [0, 1, 2, 4, 3, 5, 7, 6, 8].entries()) await move(i % 2 ? a : b, cell);
  assert.equal(b.game.result, 'draw');
  assert.deepEqual(b.game.score, { X: 1, O: 0, draws: 1 });

  a.ws.close();
  await until(() => b.game.seats.X?.awayUntil);
  assert.deepEqual(await list(), { players: 1, spectators: 2, reserved: 1 });
  await denied(spare, { t: 'sit', seat: 'X' });
  const back = await connect('play', { resume: a.me.resume });
  assert.equal(back.me.name, a.me.name);
  assert.equal(back.game.result, 'draw');
  back.send({ t: 'stand' });
  await until(() => back.me.seat === null);
  assert.deepEqual(back.me.canSit, ['X', 'O']);
  spare.send({ t: 'sit', seat: 'X' });
  await until(() => spare.me.seat === 'X' && spare.game.seats.X?.name === spare.me.name);
  assert.deepEqual(spare.game.score, { X: 0, O: 0, draws: 0 });
  assert.equal(spare.game.round, 3);
  b.ws.close();
  await until(() => spare.game.seats.O?.awayUntil);
  await denied(spare, { t: 'move', round: 3, cell: 0 });
  await advance(13_000);
  await until(() => spare.game.seats.O === null);
  back.send({ t: 'sit', seat: 'O' });
  await until(() => back.me.seat === 'O');
  await advance(181_000);
  await until(() => spare.me.seat === null);
  assert.equal(back.me.seat, 'O');

  const publicStats = await list();
  const owner = await connect('create');
  const { privateKey, opponentKey, watchKey } = owner.me;
  assert.equal(new Set([privateKey, opponentKey, watchKey]).size, 3);
  const rival = await connect('private', { key: opponentKey });
  const fan = await connect('private', { key: watchKey });
  const duplicate = await connect('private', { key: privateKey });
  assert.equal(rival.me.seat, 'O');
  assert.equal(fan.me.seat, null);
  assert.deepEqual(duplicate.me.canSit, []);
  assert.equal(fan.me.watchKey, watchKey);
  for (const c of [fan, duplicate]) {
    assert.ok(!JSON.stringify(c.events).includes(privateKey));
    assert.ok(!JSON.stringify(c.events).includes(opponentKey));
  }
  for (const key of [privateKey, opponentKey, watchKey]) assert.ok(!JSON.stringify(owner.game).includes(key));
  assert.deepEqual(await list(), publicStats);
  owner.send({ t: 'stand' });
  await until(() => owner.me.seat === null);
  assert.equal(owner.me.opponentKey, opponentKey);
  await denied(duplicate, { t: 'sit', seat: 'X' });
  await denied(fan, { t: 'sit', seat: 'X' });
  owner.send({ t: 'sit', seat: 'X' });
  await until(() => owner.me.seat === 'X' && owner.game.seats.X);
  await move(owner, 5, true);
  owner.ws.close();
  await until(() => rival.game.seats.X?.awayUntil);
  const returned = await connect('private', { key: privateKey });
  assert.equal(returned.me.name, owner.me.name);
  assert.equal(returned.game.cells[5], 'X');
  assert.equal(returned.game.turn, 'O');
  for (const c of [returned, rival, fan, duplicate]) c.send({ t: 'leave' });
  await until(() => [returned, rival, fan, duplicate].every(c => c.closed === 1000));
  const fresh = await connect('private', { key: privateKey });
  assert.ok(fresh.game.cells.every(v => v === null));
  assert.equal(fresh.game.seats.O, null);
  fresh.send({ t: 'leave' });
  await until(() => fresh.closed === 1000);
  await advance(31 * 60_000);
  assert.equal((await connect('private', { key: watchKey })).closed, 4404);
});
