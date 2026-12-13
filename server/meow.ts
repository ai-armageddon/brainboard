// One ephemeral public play room. It never opens a board, authenticates a user or writes to disk.
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import {
  CAPACITY, H, INK, KITTENS, STAMPS, W,
  type Action, type Game, type Listing, type Mark, type Match, type Outgoing, type Player, type Point, type Yarn,
} from '../src/meow/room.ts';

const aliases = [
  'Mochi', 'Churro', 'Waffles', 'Mittens', 'Pebble', 'Nugget', 'Pickles', 'Wiggles', 'Gizmo', 'Clawdia',
  'Squeak', 'Jellybean', 'Boba', 'Pounce', 'Socks', 'Crumpet', 'Truffle', 'Taco', 'Whiskers', 'Coco',
  'Bagel', 'Dumpling', 'Nimbus', 'Zippy', 'Tater', 'Marbles', 'Mouse', 'Squish', 'Bubbles', 'Sushi',
];
const random = (n: number) => Math.floor(Math.random() * n);
const index = (n: number, count: number) => Number.isInteger(n) && n >= 0 && n < count;
const coordinate = (n: number, max: number) => Number.isFinite(n) && n >= 0 && n <= max;
const inBounds = (p: Point) => coordinate(p.x, W) && coordinate(p.y, H);
const edge = (right: boolean) => ({ x: (right ? 975 : 65) + random(161), y: 100 + random(521) });

function nextYarn(id: number, right: boolean): Yarn {
  return { id, ...edge(right), expires: Date.now() + 6000 };
}

// Each kitten gets a turn in every block of three matches. All 15 pairs appear once per cycle.
const pairs: Match['cats'][] = [
  [0, 1], [2, 3], [4, 5], [0, 2], [1, 4], [3, 5], [0, 4], [1, 3],
  [2, 5], [0, 3], [1, 5], [2, 4], [0, 5], [1, 2], [3, 4],
];
function nextMatch(round: number): Match {
  return { round, cats: pairs[(round - 1) % pairs.length], votes: [0, 0], ends: Date.now() + 18_000, result: null };
}

interface Peer {
  player: Player;
  alive: boolean;
  vote?: 0 | 1;
  cursorAt: number;
  resetAt: number;
  packets: number;
  edits: number;
}

const MAX_MARKS = 120;
const BOT_COUNT = 2;
let active: ReturnType<typeof startGame> | undefined;

export function playListing(): Listing {
  return { count: active?.size() ?? 0, capacity: CAPACITY, bots: BOT_COUNT };
}

export function joinPlay(ws: WebSocket) {
  ws.on('error', () => ws.terminate());
  // No await between checking capacity and adding the player, even for simultaneous joins.
  active ??= startGame();
  if (active.size() >= CAPACITY) return ws.close(4425, 'Room full');
  active.add(ws);
}

function startGame() {
  const peers = new Map<WebSocket, Peer>();
  const game: Game = {
    players: [],
    bots: [
      { id: 'bot-miso', name: 'Miso', color: 2, cat: 3, ...edge(false) },
      { id: 'bot-pixel', name: 'Pixel', color: 1, cat: 4, ...edge(true) },
    ],
    marks: [], match: nextMatch(1), wins: KITTENS.map(() => 0), yarn: nextYarn(1, true),
    music: { dj: null, until: 0, track: 0, start: Date.now(), video: null, videoStart: 0 },
  };

  function send(ws: WebSocket, data: string) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1024 * 1024) return ws.terminate();
    ws.send(data);
  }
  function broadcast(event: Outgoing, except?: WebSocket) {
    const data = JSON.stringify(event);
    for (const ws of peers.keys()) if (ws !== except) send(ws, data);
  }

  function place(mark: Mark) {
    const marks = game.marks;
    let evict = -1;
    if (mark.owner.startsWith('bot-')) {
      // Bot decorations rotate in their own slots and never erase a person's drawing.
      const botMarks = marks.filter(m => m.owner.startsWith('bot-'));
      if (botMarks.length >= 8 || marks.length >= MAX_MARKS) {
        if (!botMarks.length) return;
        evict = marks.indexOf(botMarks[0]);
      }
    } else if (marks.length >= MAX_MARKS) evict = 0;
    const removed = evict < 0 ? undefined : marks.splice(evict, 1)[0].id;
    marks.push(mark);
    broadcast({ t: 'mark', mark, removed });
  }

  function stamp(owner: string, p: Point, stamp: number) {
    place({ id: randomUUID(), owner, kind: 'stamp', stamp, x: Math.round(p.x), y: Math.round(p.y), angle: random(31) - 15 });
  }

  function moveYarn(winner?: Player) {
    game.yarn = nextYarn(game.yarn.id + 1, game.yarn.x < W / 2);
    broadcast({ t: 'yarn', yarn: game.yarn, winner: winner?.id, score: winner?.score });
  }
  function releaseDJ() {
    Object.assign(game.music, { dj: null, until: 0, video: null, videoStart: 0 });
    broadcast({ t: 'music', music: game.music });
  }
  function advance(now: number) {
    const { match, music } = game;
    if (now >= match.ends) {
      if (match.result) {
        game.match = nextMatch(match.round + 1);
        for (const peer of peers.values()) delete peer.vote;
      } else {
        const [a, b] = match.votes;
        match.result = a === b ? 'tie' : a > b ? 'left' : 'right';
        if (a !== b) game.wins[match.cats[a > b ? 0 : 1]]++;
        match.ends = now + 4000;
      }
      broadcast({ t: 'match', match: game.match, wins: game.wins });
    }
    if (now >= game.yarn.expires) moveYarn();
    if (music.dj && now >= music.until) releaseDJ();
  }

  let step = 0;
  const clock = setInterval(() => {
    advance(Date.now());
    step++;
    if (step % 10 === 0) {
      for (const [i, bot] of game.bots.entries()) {
        Object.assign(bot, edge(i === 1));
        broadcast({ t: 'cursor', id: bot.id, x: bot.x, y: bot.y });
      }
    }
    if (step % 30 === 16) {
      const bot = game.bots[Math.floor(step / 30) % game.bots.length];
      stamp(bot.id, bot, KITTENS.length + random(STAMPS.length));
    }
    if (step % 120 === 0) {
      for (const [ws, peer] of peers) {
        if (!peer.alive) { ws.terminate(); continue; }
        peer.alive = false;
        ws.ping();
      }
    }
  }, 250).unref();

  function act(ws: WebSocket, peer: Peer, msg: Action, now: number) {
    const { id } = peer.player;
    const error = (message: string) => send(ws, JSON.stringify({ t: 'error', message }));
    // Never rebroadcast a raw packet. Coordinates and identity are always normalized server-side.
    if (msg.t === 'cursor') {
      if (inBounds(msg) && now - peer.cursorAt >= 40) {
        peer.cursorAt = now;
        const pen = msg.pen !== undefined && index(msg.pen, INK.length) ? msg.pen : undefined;
        broadcast({ t: 'cursor', id, x: Math.round(msg.x), y: Math.round(msg.y), pen }, ws);
      }
      return;
    }
    advance(now);
    const { match, music } = game;
    if (msg.t === 'vote') {
      if (msg.round !== match.round || match.result || peer.vote !== undefined || !index(msg.side, 2)) return;
      peer.vote = msg.side;
      match.votes[msg.side]++;
      return broadcast({ t: 'match', match, wins: game.wins, voter: id, side: msg.side });
    }
    if (msg.t === 'catch') {
      if (msg.id !== game.yarn.id) return;
      peer.player.score++;
      return moveYarn(peer.player);
    }
    if (++peer.edits > 10) return;
    switch (msg.t) {
      case 'stamp':
        if (inBounds(msg) && index(msg.stamp, KITTENS.length + STAMPS.length)) stamp(id, msg, msg.stamp);
        return;
      case 'ink': {
        const points = msg.points;
        if (!index(msg.color, INK.length) || !Array.isArray(points) || points.length < 4 || points.length > 512 ||
            points.length % 2 || !points.every((v, i) => coordinate(v, i % 2 ? H : W))) return;
        return place({ kind: 'ink', owner: id, id: randomUUID(), points: points.map(Math.round), color: msg.color });
      }
      case 'undo': {
        const at = game.marks.findLastIndex(m => m.owner === id);
        if (at >= 0) broadcast({ t: 'remove', id: game.marks.splice(at, 1)[0].id });
        return;
      }
      case 'dj':
        if (music.dj) return error('Someone is already DJing.');
        music.dj = id;
        music.until = now + 120_000;
        break;
      case 'leave-dj':
        if (music.dj === id) releaseDJ();
        return;
      case 'track':
        if (music.dj !== id) return error('Take the DJ spot first.');
        if (!index(msg.track, 3)) return;
        music.track = msg.track;
        music.start = now;
        music.video = null;
        music.videoStart = 0;
        break;
      case 'video':
        if (music.dj !== id) return error('Take the DJ spot first.');
        if (msg.video !== null && !(typeof msg.video === 'string' && /^[\w-]{11}$/.test(msg.video))) return error('Use a valid YouTube video.');
        music.video = msg.video;
        music.videoStart = msg.video ? now : 0;
        break;
      default: return;
    }
    broadcast({ t: 'music', music });
  }

  function add(ws: WebSocket) {
    const available = aliases.filter(name => !game.players.some(p => p.name === name));
    const player: Player = {
      id: randomUUID(), name: available[random(available.length)],
      color: random(INK.length), cat: random(KITTENS.length), score: 0,
    };
    const now = Date.now();
    advance(now);
    const peer = { player, alive: true, cursorAt: 0, resetAt: now + 1000, packets: 0, edits: 0 } as Peer;
    peers.set(ws, peer);
    game.players.push(player);
    send(ws, JSON.stringify({ t: 'hello', now, you: player.id, game } satisfies Outgoing));
    broadcast({ t: 'players', players: game.players }, ws);
    ws.on('pong', () => { peer.alive = true; });
    ws.on('message', (raw, binary) => {
      const time = Date.now();
      if (time >= peer.resetAt) { peer.resetAt = time + 1000; peer.packets = peer.edits = 0; }
      if (++peer.packets > 100 || binary) { ws.close(1008, 'Invalid traffic'); return; }
      let msg: Action;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg && typeof msg.t === 'string') act(ws, peer, msg, time);
    });
    ws.on('close', () => {
      peers.delete(ws);
      if (peers.size === 0) {
        clearInterval(clock);
        active = undefined;
        return;
      }
      game.players = game.players.filter(p => p !== player);
      if (game.music.dj === player.id) releaseDJ();
      if (peer.vote !== undefined && !game.match.result) {
        game.match.votes[peer.vote]--;
        broadcast({ t: 'match', match: game.match, wins: game.wins });
      }
      broadcast({ t: 'players', players: game.players });
    });
  }
  return { add, size: () => peers.size };
}
