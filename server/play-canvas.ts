// Native Brainboard synchronization for a single in-memory game, with no board API or account access.
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { applyOps } from '../src/ops.ts';
import { DEFAULT_SETTINGS, type Ink, type Op, type PeerInfo, type ServerMsg } from '../src/protocol.ts';
import type { PlayMessage } from '../src/play-route.ts';
import { COLORS, FONTS, SHAPES, type FontKey, type Item } from '../src/types.ts';
import { playStarters } from './play-starters.ts';

const MAX_ITEMS = 300;
const MAX_BYTES = 1024 * 1024;
const MAX_POINTS = 16384;

// Only accept the fields that can safely be rendered by an anonymous visitor.
// In particular, no PDF references, arbitrary image IDs, link destinations or profile data.
const id = z.string().regex(/^[\w-]{1,64}$/);
const coordinate = z.number().min(-1e6).max(1e6);
const point = { x: coordinate, y: coordinate };
// Text can be unmeasured, and perfectly straight strokes can have zero width or height.
const extent = z.number().nonnegative().max(1e5);
const box = { ...point, w: extent, h: extent };
const base = { id, groupId: id.optional(), ...box };
const color = z.enum(COLORS);
const weight = z.number().positive().max(1000);
const flag = z.literal(true).optional();
const run = z.strictObject({
  at: z.int().min(0).max(4096), color: color.optional(), bold: flag, underline: flag, highlight: flag,
  sizeScale: z.number().positive().max(100).optional(), font: z.enum(Object.keys(FONTS) as FontKey[]).optional(),
});
const text = z.string().max(4096);
const format = { color, fs: z.number().positive().max(4000), runs: z.array(run).max(128).optional() };
const points = z.array(coordinate).max(MAX_POINTS).refine(values => values.length % 2 === 0);
const item = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), ...base, text, ...format, boxed: flag }),
  z.strictObject({ type: z.literal('note'), ...base, text, ...format }),
  z.strictObject({ type: z.literal('shape'), ...base, text, ...format, shape: z.enum(SHAPES) }),
  z.strictObject({ type: z.literal('edge'), id, from: id, to: id, label: text, ...format, sw: weight }),
  z.strictObject({ type: z.literal('image'), ...base, blob: z.string().regex(/^kitten-[0-5]$/), round: z.number().min(0).max(.5).optional() }),
  z.strictObject({
    type: z.literal('stroke'), ...base, points, color, size: weight,
    outline: z.array(points.min(6)).min(1).max(128).optional(),
  }).refine(it => it.points.length >= 4 || !!it.outline),
]);
const operation = z.discriminatedUnion('k', [
  z.strictObject({ k: z.literal('put'), item, measured: z.boolean().optional() }),
  z.strictObject({ k: z.literal('del'), id }),
  z.strictObject({ k: z.literal('order'), ids: z.array(id).max(MAX_ITEMS) }),
]);
const presence = z.object({
  cursor: z.object(point).nullable().optional(), view: z.object(box).optional(),
  editing: id.nullable().optional(), sel: z.array(id).max(MAX_ITEMS).optional(),
});
const ink = z.object({
  id, color, size: weight, add: points.max(2048), end: z.enum(['done', 'cancel']).optional(),
});

interface Member {
  info: PeerInfo;
  resetAt: number;
  bytes: number;
  ops: number;
  presenceAt: number;
  ink?: { id: string; length: number };
  resyncAt: number;
  resync?: NodeJS.Timeout;
}

const wrap = (data: ServerMsg) => JSON.stringify({ t: 'board', data });
function write(ws: WebSocket, data: string) {
  if (ws.readyState !== WebSocket.OPEN) return;
  if (ws.bufferedAmount > MAX_BYTES * 2) return ws.terminate();
  ws.send(data);
}

export class PlayCanvas {
  private readonly id = 'play-' + randomUUID();
  private readonly name: string;
  private readonly members = new Map<WebSocket, Member>();
  private readonly bots = new Map<string, PeerInfo>();
  private readonly decorations = new Set<string>();
  private items: Item[];
  private sizes = new Map<string, number>();

  constructor(name: string) {
    this.name = name;
    this.items = playStarters(name);
    for (const item of this.items) this.sizes.set(item.id, Buffer.byteLength(JSON.stringify(item)));
  }

  private broadcast(data: ServerMsg, except?: WebSocket) {
    const wire = wrap(data);
    for (const ws of this.members.keys()) if (ws !== except) write(ws, wire);
  }
  private welcome(ws: WebSocket, you: PeerInfo) {
    const peers = [...this.members.values()].map(m => m.info).filter(p => p !== you);
    write(ws, wrap({
      t: 'welcome', you, peers: [...peers, ...this.bots.values()],
      board: { id: this.id, name: this.name, items: this.items, collaborative: true },
      presenter: null, settings: { ...DEFAULT_SETTINGS, contributorDots: 'disabled' },
    }));
  }
  join(ws: WebSocket, name: string, color: string, editable: boolean, peerId: string = randomUUID()) {
    const info: PeerInfo = { id: peerId, name, color, role: editable ? 'editor' : 'viewer', p: {} };
    this.members.set(ws, { info, bytes: 0, ops: 0, resetAt: 0, presenceAt: 0, resyncAt: 0 });
    this.welcome(ws, info);
    this.broadcast({ t: 'join', peer: info }, ws);
  }
  leave(ws: WebSocket) {
    const user = this.members.get(ws);
    if (!user) return;
    clearTimeout(user.resync);
    this.members.delete(ws);
    this.broadcast({ t: 'leave', id: user.info.id });
  }
  setEditor(ws: WebSocket, editable: boolean) {
    const user = this.members.get(ws);
    const role = editable ? 'editor' : 'viewer';
    if (!user || user.info.role === role) return;
    user.info.role = role;
    write(ws, wrap({ t: 'role', role }));
    this.broadcast({ t: 'peer', peer: user.info }, ws);
    if (!editable) {
      this.cancelInk(user, ws);
      Object.assign(user.info.p!, { sel: [], editing: null });
      this.broadcast({ t: 'presence', id: user.info.id, p: { sel: [], editing: null } }, ws);
    }
    // A move or pen edit can still be in flight as someone leaves a seat.
    // Drop optimistic edits and start the new role from the actual room.
    this.welcome(ws, user.info);
  }

  // Estimate size incrementally so moving one note never serializes every stroke.
  private commit(ops: Op[], from: string, ws?: WebSocket) {
    const next = new Map(this.sizes);
    for (const op of ops) {
      if (op.k === 'put') next.set(op.item.id, Buffer.byteLength(JSON.stringify(op.item)));
      if (op.k === 'del') next.delete(op.id);
    }
    let bytes = 0;
    for (const size of next.values()) bytes += size;
    if (bytes > MAX_BYTES || next.size > MAX_ITEMS) return false;
    this.sizes = next;
    this.items = applyOps(this.items, ops);
    for (const op of ops) {
      if (op.k === 'del') this.decorations.delete(op.id);
      if (op.k === 'put' && !op.measured) this.decorations.delete(op.item.id);
    }
    this.broadcast({ t: 'ops', from, ops }, ws);
    return true;
  }

  private cancelInk(user: Member, ws: WebSocket) {
    if (!user.ink) return;
    const cancel: Ink = { id: user.ink.id, color: 'ink', size: 1, add: [], end: 'cancel' };
    this.broadcast({ t: 'ink', from: user.info.id, ink: cancel }, ws);
    delete user.ink;
  }

  // Both games call this with their own authenticated socket. All other ClientMsg variants
  // (including profile updates, invites, presentation, browser and voice) are ignored.
  handle(ws: WebSocket, msg: PlayMessage, bytes: number) {
    const user = this.members.get(ws);
    if (!user || !msg) return;
    const { info } = user;
    const now = Date.now();
    if (now >= user.resetAt) { user.bytes = user.ops = 0; user.resetAt = now + 1000; }
    user.bytes += bytes;
    if (user.bytes > MAX_BYTES) return ws.close(1008, 'Too much board traffic');
    if (msg.t === 'presence') {
      if (now < user.presenceAt) return;
      const parsed = presence.safeParse(msg.p);
      if (!parsed.success) return;
      // Viewer-only crowds can be much larger than a two-player table.
      user.presenceAt = now + (info.role === 'viewer' ? Math.max(90, this.members.size * 3) : 35);
      const p = parsed.data;
      if (info.role === 'viewer') { delete p.sel; delete p.editing; }
      Object.assign(info.p!, p);
      this.broadcast({ t: 'presence', id: info.id, p }, ws);
      return;
    }
    if (msg.t !== 'ops' && msg.t !== 'ink' && msg.t !== 'refresh') return;
    if (info.role !== 'editor') {
      if (msg.t === 'ops') write(ws, wrap({ t: 'role', role: 'viewer' }));
      return;
    }
    if (msg.t === 'ink') {
      const parsed = ink.safeParse(msg.ink);
      if (!parsed.success) return;
      const batch = parsed.data;
      if (user.ink?.id !== batch.id) {
        this.cancelInk(user, ws);
        user.ink = { id: batch.id, length: 0 };
      }
      user.ink.length += batch.add.length;
      if (user.ink.length > MAX_POINTS) { this.cancelInk(user, ws); return; }
      this.broadcast({ t: 'ink', from: info.id, ink: batch }, ws);
      if (batch.end) delete user.ink;
      return;
    }
    if (++user.ops > 60) return ws.close(1008, 'Invalid board traffic');
    const ops: Op[] = [];
    if (msg.t === 'ops') {
      if (!Number.isSafeInteger(msg.seq) || !Array.isArray(msg.ops) || msg.ops.length > 2 * MAX_ITEMS + 1)
        return ws.close(1008, 'Invalid board batch');
      for (const raw of msg.ops) {
        const parsed = operation.safeParse(raw);
        if (!parsed.success) break;
        ops.push(parsed.data);
      }
    }
    if (msg.t === 'refresh' || ops.length !== msg.ops.length || !this.commit(ops, info.id, ws)) {
      // The native editor applies its own edits optimistically. Roll back the entire
      // batch from a canonical snapshot rather than acknowledging a partial change.
      if (user.resync) return;
      // Coalesce repeated failures so hitting the item limit doesn't disconnect someone mid-game.
      const resync = () => {
        user.resync = undefined;
        user.resyncAt = Date.now() + 1000;
        write(ws, wrap({ t: 'error', msg: 'This change is unsupported or the play board is full. Try a smaller edit.' }));
        this.welcome(ws, info);
      };
      if (now >= user.resyncAt) resync();
      else user.resync = setTimeout(resync, user.resyncAt - now).unref();
      return;
    }
    write(ws, wrap({ t: 'ack', seq: msg.seq }));
  }

  moveBot(id: string, name: string, color: string, x: number, y: number) {
    const p = { cursor: { x, y } };
    this.bots.set(id, { id, name: name + ' (bot)', color, role: 'editor', p });
    this.broadcast({ t: 'presence', id, p });
  }
  stampBot(id: string, text: string) {
    const cursor = this.bots.get(id)?.p?.cursor;
    if (!cursor) return;
    const item: Item = {
      id: randomUUID(), type: 'text', x: cursor.x - 24, y: cursor.y - 24, w: 56, h: 56, fs: 38, color: 'ink', text,
    };
    const ops: Op[] = [];
    // Only retire untouched bot stamps. A stamp a person edits now belongs to the board.
    const oldest = this.decorations.values().next().value;
    if (oldest && (this.decorations.size >= 8 || this.items.length >= MAX_ITEMS)) ops.push({ k: 'del', id: oldest });
    ops.push({ k: 'put', item });
    if (this.commit(ops, id)) this.decorations.add(item.id);
  }
}
