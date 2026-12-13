// The public table and private invitations live in memory, separate from board access and accounts.
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { PlayCanvas } from './play-canvas.ts';
import { REACTIONS, type Action, type Event, type Game, type Identity, type Listing, type Mark } from '../src/tictactoe/room.ts';

const marks: Mark[] = ['X', 'O'];
const lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const GRACE = 12_000, PLAY_BY = 180_000, PRIVATE_IDLE = 30 * 60_000;
const MAX_TABLES = 128, MAX_PENDING = 64, MAX_SOCKETS = 512;
const secret = () => randomBytes(24).toString('base64url');
const opposite = (mark: Mark) => mark === 'X' ? 'O' : 'X';

interface Peer {
  ws: WebSocket;
  name: string;
  right: 'play' | Mark | null;
  seat: Mark | null;
  alive: boolean;
  reactAt: number;
}

interface Table {
  game: Game;
  canvas: PlayCanvas;
  peers: Set<Peer>;
  keys?: Record<Mark | 'watch', string>;
  resumes: Partial<Record<Mark, string>>;
  starter: Mark;
  playBy: number;
  expires: number;
  pingAt: number;
  reactions: number;
  resetAt: number;
}

const tables = new Set<Table>();
const invites = new Map<string, { table: Table; right: Mark | null }>();
let publicTable: Table | undefined;
let clock: NodeJS.Timeout | undefined;
let pending = 0, sockets = 0;

function counts(table: Table): Listing {
  let players = 0, reserved = 0;
  for (const player of Object.values(table.game.seats)) {
    if (player) player.awayUntil ? reserved++ : players++;
  }
  return { players, reserved, spectators: table.peers.size - players };
}

export function ticTacToeListing(): Listing {
  return publicTable ? counts(publicTable) : { players: 0, reserved: 0, spectators: 0 };
}

export function ticTacToeTotals() {
  let connections = 0, boards = 0;
  for (const table of tables) {
    if (table.peers.size) boards++;
    connections += table.peers.size;
  }
  return { connections, boards };
}

function openTable(isPrivate: boolean): Table {
  const table: Table = {
    canvas: new PlayCanvas('Tic-Tac-Toe'),
    peers: new Set(), resumes: {}, starter: 'X',
    playBy: Date.now() + PLAY_BY, expires: 0, pingAt: Date.now() + 15_000,
    reactions: 0, resetAt: 0,
    game: {
      seats: { X: null, O: null }, spectators: 0, score: { X: 0, O: 0, draws: 0 },
      round: 1, turn: 'X', cells: Array(9).fill(null), stickers: [], last: null, result: null, line: [], rematch: [],
    },
  };
  if (isPrivate) {
    table.keys = { X: secret(), O: secret(), watch: secret() };
    for (const mark of marks) invites.set(table.keys[mark], { table, right: mark });
    invites.set(table.keys.watch, { table, right: null });
  } else publicTable = table;
  tables.add(table);
  clock ??= setInterval(() => {
    const now = Date.now();
    for (const table of tables) maintain(table, now);
    if (!tables.size) { clearInterval(clock); clock = undefined; }
  }, 500).unref();
  return table;
}

function send(peer: Peer, event: Event) {
  if (peer.ws.readyState !== WebSocket.OPEN) return;
  if (peer.ws.bufferedAmount > 2 * 1024 * 1024) return peer.ws.terminate();
  peer.ws.send(JSON.stringify(event));
}
function broadcast(table: Table, event: Event, except?: Peer) {
  for (const peer of table.peers) if (peer !== except) send(peer, event);
}
function state(table: Table, except?: Peer) {
  table.game.spectators = counts(table).spectators;
  broadcast(table, { t: 'state', game: table.game }, except);
}

// Only the individual handshake and seat updates carry capabilities. Never put keys on Game.
function identity(table: Table, peer: Peer, created = false): Identity {
  const { seat, name, right } = peer;
  const me: Identity = { seat, name, canSit: seat || !right ? [] : right === 'play' ? marks : [right] };
  if (table.keys) {
    me.watchKey = table.keys.watch;
    if (right === 'X') me.opponentKey = table.keys.O;
    if (created) me.privateKey = table.keys.X;
  } else if (seat) me.resume = table.resumes[seat];
  return me;
}

function resetRound(table: Table, rematch: boolean) {
  const game = table.game;
  if (!rematch) game.score = { X: 0, O: 0, draws: 0 };
  table.starter = rematch ? opposite(table.starter) : 'X';
  game.turn = table.starter;
  game.round++;
  game.cells.fill(null);
  game.stickers = [];
  game.last = game.result = null;
  game.line = [];
  game.rematch = [];
  table.playBy = Date.now() + PLAY_BY;
}

function freeSeat(table: Table, seat: Mark) {
  // Invalidate queued moves as soon as a pairing ends, even before someone takes its place.
  if (table.game.seats[opposite(seat)]) resetRound(table, false);
  table.game.seats[seat] = null;
  delete table.resumes[seat];
}
function stand(table: Table, peer: Peer) {
  if (!peer.seat) return;
  freeSeat(table, peer.seat);
  peer.seat = null;
  send(peer, { t: 'me', me: identity(table, peer) });
  table.canvas.setEditor(peer.ws, false);
}
function sit(table: Table, peer: Peer, seat: Mark) {
  peer.seat = seat;
  table.game.seats[seat] = { name: peer.name, awayUntil: 0 };
  if (!table.keys) table.resumes[seat] = secret();
  table.playBy = Date.now() + PLAY_BY;
}

// Check on departure and arrival as well as on the maintenance tick. The next
// group must never inherit the previous group's public drawing in that gap.
function retireIfEmpty(table: Table, now: number) {
  if (table.peers.size) return false;
  if (table.keys) {
    if (now < table.expires) return false;
    for (const key of Object.values(table.keys)) invites.delete(key);
  } else {
    if (marks.some(mark => (table.game.seats[mark]?.awayUntil ?? 0) > now)) return false;
    publicTable = undefined;
  }
  tables.delete(table);
  return true;
}

function maintain(table: Table, now: number) {
  if (retireIfEmpty(table, now)) return;
  const { game } = table;
  const overdue = now >= table.playBy;
  let changed = false;
  for (const mark of marks) {
    const until = game.seats[mark]?.awayUntil;
    if (until && now >= until) { freeSeat(table, mark); changed = true; }
  }
  if (!table.keys && overdue && !changed && !counts(table).reserved) {
    // Spectator activity and reactions must not extend an idle player's turn.
    const waiting = [...table.peers].filter(({ seat }) => seat && (!game.seats[opposite(seat)] ||
      (game.result ? !game.rematch.includes(seat) : game.turn === seat)));
    for (const peer of waiting) {
      stand(table, peer);
      send(peer, { t: 'error', message: 'Your seat opened up after three minutes of inactivity.' });
      changed = true;
    }
    table.playBy = now + PLAY_BY;
  }
  if (changed) state(table);
  if (now >= table.pingAt) {
    table.pingAt = now + 15_000;
    for (const peer of table.peers) {
      if (!peer.alive) { peer.ws.terminate(); continue; }
      peer.alive = false;
      peer.ws.ping();
    }
  }
}

function add(ws: WebSocket, join: Extract<Action, { t: 'join' }>) {
  const now = Date.now();
  let table: Table, right: Peer['right'];
  if (join.mode === 'create') {
    if (invites.size >= MAX_TABLES * 3) return ws.close(4429, 'Private tables busy');
    table = openTable(true);
    right = 'X';
  } else if (join.mode === 'private') {
    const invite = join.key && invites.get(join.key);
    if (!invite || (invite.table.expires && now >= invite.table.expires)) return ws.close(4404, 'Invalid or expired table link');
    ({ table, right } = invite);
  } else if (join.mode === 'play' || join.mode === 'watch') {
    if (publicTable) retireIfEmpty(publicTable, now);
    table = publicTable ?? openTable(false);
    right = join.mode === 'play' ? 'play' : null;
  } else return ws.close(4400, 'Invalid join mode');

  // Resolve expired reservations synchronously even between maintenance ticks.
  for (const mark of marks) {
    const until = table.game.seats[mark]?.awayUntil;
    if (until && now >= until) freeSeat(table, mark);
  }
  const aliases = ['Comet', 'Sunbeam', 'Nova', 'Biscuit', 'Sprout', 'Soda', 'Toffee', 'Otter', 'Peach', 'Panda'];
  const { seats } = table.game;
  const used = new Set([...table.peers].map(peer => peer.name));
  for (const player of Object.values(seats)) if (player) used.add(player.name);
  const available = aliases.filter(alias => !used.has(alias));
  const name = available[Math.floor(Math.random() * available.length)] ?? 'Fan ' + randomBytes(3).toString('hex').toUpperCase();
  const peer: Peer = { ws, name, right, seat: null, alive: true, reactAt: 0 };
  const resume = right === 'play' && join.resume ? marks.find(m => table.resumes[m] === join.resume) : undefined;
  const seat = right === 'play' ? resume ?? marks.find(m => !seats[m]) : right;
  if (seat) {
    const current = seats[seat];
    if (!current) sit(table, peer, seat);
    else if (current.awayUntil) {
      current.awayUntil = 0;
      peer.name = current.name;
      peer.seat = seat;
    } else if (table.keys) {
      // A second tab given a busy private seat link is a spectator for this connection.
      peer.right = null;
    }
  }
  table.expires = 0;
  table.peers.add(peer);
  state(table, peer);
  send(peer, { t: 'hello', now, me: identity(table, peer, join.mode === 'create'), game: table.game });
  table.canvas.join(ws, peer.name, peer.seat === 'X' ? '#3076ee' : peer.seat === 'O' ? '#ec4576' : '#9b68e2', !!peer.seat);
  return { table, peer };
}

function depart(table: Table, peer: Peer, leave: boolean) {
  if (!table.peers.delete(peer)) return;
  table.canvas.leave(peer.ws);
  if (peer.seat) {
    if (leave) freeSeat(table, peer.seat);
    else table.game.seats[peer.seat]!.awayUntil = Date.now() + GRACE;
  }
  if (!table.peers.size) {
    const now = Date.now();
    table.expires = now + PRIVATE_IDLE;
    retireIfEmpty(table, now);
    return;
  }
  state(table);
}

function act(table: Table, peer: Peer, action: Action) {
  const error = (message: string) => send(peer, { t: 'error', message });
  const { game } = table;
  const { seat, right } = peer;
  const now = Date.now();
  switch (action.t) {
    case 'leave':
      depart(table, peer, true);
      return peer.ws.close(1000, 'Left table');
    case 'react':
      if (!Number.isInteger(action.sticker) || action.sticker < 0 || action.sticker >= REACTIONS.length) return;
      if (now >= table.resetAt) { table.reactions = 0; table.resetAt = now + 1000; }
      if (now < peer.reactAt || table.reactions >= 14) return;
      peer.reactAt = now + 500;
      table.reactions++;
      return broadcast(table, { t: 'react', name: peer.name, seat, sticker: action.sticker });
    case 'sit':
      if (seat || !marks.includes(action.seat) || (right !== 'play' && right !== action.seat)) return error('This seat is not available on your link.');
      if (game.seats[action.seat]) return error('That seat is taken.');
      sit(table, peer, action.seat);
      send(peer, { t: 'me', me: identity(table, peer) });
      table.canvas.setEditor(peer.ws, true);
      break;
    case 'stand':
      if (!seat) return;
      stand(table, peer);
      break;
    case 'move':
    case 'rematch': {
      if (!seat) return error('Only seated players can play.');
      if (!marks.every(m => game.seats[m]?.awayUntil === 0)) return error('Waiting for both players.');
      if (action.t !== 'move') {
        if (!game.result || game.rematch.includes(seat)) return;
        game.rematch.push(seat);
        if (game.rematch.length === 2) resetRound(table, true);
        break;
      }
      const cell = action.cell;
      if (action.round !== game.round || game.turn !== seat || game.result || !Number.isInteger(cell) ||
          cell < 0 || cell > 8 || game.cells[cell]) return error('That move is no longer available.');
      game.cells[cell] = seat;
      if (action.sticker === true) game.stickers.push(cell);
      game.last = cell;
      game.line = lines.find(line => line.every(i => game.cells[i] === seat)) ?? [];
      if (game.line.length) { game.result = seat; game.score[seat]++; }
      else if (game.cells.every(Boolean)) { game.result = 'draw'; game.score.draws++; }
      else game.turn = opposite(seat);
      table.playBy = now + PLAY_BY;
      break;
    }
    default: return;
  }
  state(table);
}

export function joinTicTacToe(ws: WebSocket) {
  ws.on('error', () => ws.terminate());
  if (pending >= MAX_PENDING || sockets >= MAX_SOCKETS) return ws.close(4429, 'Tables busy');
  sockets++;
  pending++;
  let client: ReturnType<typeof add>;
  let resetAt = 0, actions = 0, packets = 0;
  const timeout = setTimeout(() => ws.close(4408, 'Join timed out'), 8000).unref();
  ws.on('message', (data, binary) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    if (now >= resetAt) { packets = actions = 0; resetAt = now + 1000; }
    if (binary || ++packets > 160) return ws.close(1008, 'Invalid traffic');
    const body = data.toString();
    const bytes = Buffer.byteLength(body);
    if (!client && bytes > 2048) return ws.close(1008, 'Invalid handshake');
    let action: Action;
    try { action = JSON.parse(body); } catch { return ws.close(4400, 'Invalid message'); }
    if (!action || typeof action.t !== 'string') return ws.close(4400, 'Invalid message');
    if (!client) {
      if (action.t !== 'join') return ws.close(4400, 'Join required');
      clearTimeout(timeout);
      client = add(ws, action);
      if (client) pending--;
    } else if (action.t === 'board') {
      client.table.canvas.handle(ws, action.data, bytes);
    } else if (bytes > 2048 || ++actions > 40) ws.close(1008, 'Invalid traffic');
    else act(client.table, client.peer, action);
  });
  ws.on('pong', () => { if (client) client.peer.alive = true; });
  ws.on('close', () => {
    clearTimeout(timeout);
    sockets--;
    if (client) depart(client.table, client.peer, false);
    else pending--;
  });
}
