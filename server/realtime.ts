// Live rooms over WebSocket: item-level sync, presence, presenting, and per-board settings.
// The in-memory room is authoritative while people are connected; it is written to disk shortly
// after each change. Writes from other processes (the MCP server) are merged in via a file watcher.
import { creditEdits, getCredit, setCredit } from './item-credits.ts';
import { AgentError } from './agent-keys.ts';
import { agentPendingUntil, trackAgentMeasurements, type Commit } from './agent-changes.ts';
import { acceptsPicture } from './profile-picture.ts';
import { WebSocketServer, type WebSocket } from 'ws';
import { promises as fs, watch, type FSWatcher } from 'node:fs';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  BOARDS_DIR, boardPath, emptyDraft, ensureDirs, isValidId, listBoardIds, newId, NotFoundError,
  readBoard, removePreviews, withBoardWrite, writeBoard, type Board,
} from './store.ts';
import { archiveBoardFile, startArchiveCleanup } from './archives.ts';
import { startSiteMonitor } from './site-controls.ts';
import { cookie, inviteToken, isCrossSite, ownerKeyOf, ownsKey, principal, userKey, type Principal } from './auth.ts';
import { watchSession } from './accounts.ts';
import { canUseInvite, findInvite, getSharing, isLiveInvite, noteInviteUse, removeSharing, revokeInvite, setSettings, type Invite, type Sharing } from './sharing.ts';
import { allowedImages, recentUpload } from './image-access.ts';
import { applyOps, diffItems, validOp } from '../src/ops.ts';
import {
  MAX_VIEWS, cleanBrowserEvent, cleanView, type BoardSettings, type BrowserAction, type BrowserState, type LivePage, type ClientMsg, type LivePerson,
  type CreditChange, type ItemCredit, type Op, type PeerInfo, type Presence, type Role, type ServerMsg,
} from '../src/protocol.ts';
import { BROWSE_ENABLED, BROWSE_RELAY, browseKey, endBrowse, resolveAddress } from './browse.ts';
import { sharedAddress } from '../src/browser-address.ts';
import { COLORS, type Item } from '../src/types.ts';

/** Keep the live invite, so permission edits and revocations apply to open sockets too. */
interface Identity {
  key: string | null;
  who: Principal;
  invite: Invite | null;
  boardId: string;
  sharing: Sharing;
  sessionValid?: () => boolean;
  requiresSession: boolean;
}

interface Client {
  ws: WebSocket;
  id: string;
  name: string;
  color: string;
  picture?: string;
  baseRole: Role;
  identity: Identity;
  p: Presence;
  alive: boolean;
  imageCheck?: Promise<Set<string>>;
  /** voice chat */
  voice: boolean;
  selfMuted: boolean;
}
interface Room {
  id: string;
  board: Board;
  /** item json + order as last written to / read from disk */
  known: Map<string, string>;
  knownOrder: string[];
  knownViews: string;
  knownName: string;
  writtenRev: number;
  removedCredits: Map<string, ItemCredit>;
  /** Restore deleted pictures on undo without granting access to unrelated image IDs. */
  images: Set<string>;
  dirty: boolean;
  archiving?: boolean;
  timer: NodeJS.Timeout | null;
  writing?: Promise<boolean>;
  idle?: NodeJS.Timeout;
  clients: Set<Client>;
  presenter: string | null;
  settings: BoardSettings;
  /** the shared browser, while it is open: what everyone sees, plus the pages to go back and forward through */
  browser: { state: BrowserState; pages: string[]; at: number } | null;
  dead: boolean;
}

const rooms = new Map<string, Promise<Room | null>>();
const PEER_COLORS = ['#f2555a', '#f5871f', '#e0b400', '#2fb36d', '#14a3c7', '#4f6bff', '#9b5cf0', '#e0559c'];

function snapshot(items: Item[]) {
  return { known: new Map(items.map((i) => [i.id, JSON.stringify(i)])), order: items.map((i) => i.id) };
}

function getRoom(id: string): Promise<Room | null> {
  let p = rooms.get(id);
  if (!p) {
    p = (async () => {
      const board = await readBoard(id);
      if (!board) { rooms.delete(id); return null; }
      const s = snapshot(board.items);
      const sharing = await getSharing(id);
      const room: Room = {
        id, board, removedCredits: new Map(), images: new Set(board.items.flatMap(i => i.type === 'image' ? [i.blob] : [])),
        known: s.known, knownOrder: s.order, knownViews: JSON.stringify(board.views ?? []),
        knownName: board.name, writtenRev: board.rev, dirty: false, timer: null,
        clients: new Set(), presenter: null, settings: { ...sharing.settings }, browser: null, dead: false,
      };
      releaseWhenIdle(room); // HTTP-only operations, e.g. renaming a closed board.
      return room;
    })();
    rooms.set(id, p);
  }
  return p;
}

// A reload or short network interruption should reconnect to the same temporary room.
// The account menu hides it immediately, independently of the disk cleanup timer.
const draftTimers = new Map<string, NodeJS.Timeout>();
const reconnectWindow = 5 * 60_000;

function cancelDraftCleanup(id: string) {
  clearTimeout(draftTimers.get(id));
  draftTimers.delete(id);
}

export function scheduleDraftCleanup(id: string) {
  cancelDraftCleanup(id);
  const timer = setTimeout(() => {
    draftTimers.delete(id);
    void discardEmptyDraft(id).catch(err => console.error('[brainboard] draft cleanup failed', id, err));
  }, reconnectWindow);
  timer.unref();
  draftTimers.set(id, timer);
}

async function discardEmptyDraft(id: string) {
  // Load the same room that joins and explicit saves use, including after a restart.
  const room = await getRoom(id);
  if (!room || room.dead || room.archiving || room.clients.size || !emptyDraft(room.board)) return;
  await room.writing;
  if (room.dirty) return;
  await withBoardWrite(id, async () => {
    const saved = await readBoard(id);
    if (!saved || saved.id !== id || !emptyDraft(saved) || saved.rev !== room.board.rev) return;
    const sharing = await getSharing(id);
    if (sharing.invites.length || sharing.publicInvite || sharing.preview) return;
    // A new connection or a newer close event invalidates this attempt.
    if (room.dead || room.archiving || room.clients.size || room.dirty || room.writing || !emptyDraft(room.board) || draftTimers.has(id)) return;
    room.dead = true;
    try {
      await fs.unlink(boardPath(id));
    } catch (error) {
      room.dead = false;
      throw error;
    }
    clearTimeout(room.idle);
    rooms.delete(id);
    await removePreviews(id);
    await removeSharing(id);
  });
}

/** Recover temporary IDs left by a server restart or a tab that never connected. */
async function recoverDrafts() {
  for (const id of await listBoardIds()) {
    const board = await readBoard(id).catch(() => null);
    if (board && emptyDraft(board) && !rooms.has(id)) scheduleDraftCleanup(id);
  }
}

export async function listedBoard(id: string) {
  const room = await rooms.get(id);
  if (room?.dead) return null;
  const b = room?.board ?? await readBoard(id);
  return b && (!emptyDraft(b) || room?.clients.size) ? b : null;
}

/** User intent to keep an otherwise empty board survives future clears and disconnects. */
export async function keepBoard(id: string) {
  const room = await getRoom(id);
  if (!room || room.dead || room.archiving) throw new NotFoundError('Board not found.');
  if (room.board.automatic) {
    delete room.board.automatic;
    cancelDraftCleanup(id);
    room.dirty = true;
    await flushBoard(id);
  }
  return room.board;
}

// ------------------------------------------------------------------ persistence

function schedulePersist(room: Room, retry = false) {
  room.dirty = true;
  room.timer ??= setTimeout(() => void persist(room, retry), retry ? 5000 : 250);
}

function retireRoom(room: Room) {
  room.dead = true;
  clearTimeout(room.idle);
  cancelDraftCleanup(room.id);
  if (room.timer) clearTimeout(room.timer);
  broadcast(room, { t: 'deleted' });
  closeBrowser(room);
  for (const c of room.clients) c.ws.close(4410, 'board deleted');
  rooms.delete(room.id);
}

/** Use the live state so renaming doesn't replace pending edits or views with an older file. */
export async function renameLiveBoard(id: string, name: string) {
  const room = await getRoom(id);
  if (!room || room.dead || room.archiving) throw new NotFoundError('Board not found.');
  room.board.name = name.trim() || room.board.name;
  delete room.board.automatic;
  cancelDraftCleanup(id);
  room.dirty = true;
  await flushBoard(id);
  broadcast(room, { t: 'meta', name: room.board.name });
  return room.board;
}

/** Freeze incoming edits, flush the last acknowledged ones, then move the file. */
export async function archiveBoard(id: string) {
  const room = await getRoom(id);
  if (!room || room.dead || room.archiving) throw new NotFoundError('Board not found.');
  room.archiving = true;
  try {
    if (room.board.automatic) {
      delete room.board.automatic;
      room.dirty = true;
    }
    await flushBoard(id);
    await archiveBoardFile(id);
  } catch (err) {
    room.archiving = false;
    releaseWhenIdle(room);
    throw err;
  }
  retireRoom(room);
}

async function persist(room: Room, force = false) {
  // Edits can arrive during a write. Never let a slower old rename win.
  while (room.writing) await room.writing;
  if (room.timer) clearTimeout(room.timer);
  room.timer = null;
  if (room.dead || !room.dirty) return true;
  room.writing = save(room, force || fileTimers.has(room.id)).catch(err => {
    console.error('[brainboard] failed to save board', room.id, err);
    if (!room.dead) schedulePersist(room, true);
    return false;
  }).finally(() => { room.writing = undefined; });
  return room.writing;
}

async function save(room: Room, checkDisk: boolean) {
  // A forced flush may run before the watcher receives a rename or deletion.
  if (checkDisk) mergeSaved(room, await readBoard(room.id));
  if (room.dead) return true;
  room.dirty = false;
  const rev = Math.max(room.board.rev, room.writtenRev) + 1;
  room.board.rev = rev;
  const s = snapshot(room.board.items);
  const views = JSON.stringify(room.board.views ?? []);
  const name = room.board.name;
  await writeBoard(room.board);
  room.writtenRev = rev;
  room.known = s.known;
  room.knownOrder = s.order;
  room.knownViews = views;
  room.knownName = name;
  return true;
}

/** Make acknowledged edits available to readers of the saved file. */
export async function flushBoard(id: string) {
  const room = await rooms.get(id);
  if (room && !await persist(room, true)) throw new Error('Unsaved board ' + id);
}

function releaseWhenIdle(room: Room) {
  if (room.clients.size || room.dead || room.idle) return;
  room.idle = setTimeout(() => {
    room.idle = undefined;
    if (room.clients.size || room.dead) return;
    if (room.dirty || room.writing || room.archiving) return releaseWhenIdle(room);
    room.dead = true;
    rooms.delete(room.id);
  }, 15_000).unref();
}

/** Board files changed on disk: merge outside edits (e.g. from an AI agent) into the live room. */
async function onFileChange(id: string) {
  const p = rooms.get(id);
  if (!p) return;
  const room = await p;
  if (!room || room.dead || room.archiving) return;
  while (room.writing) await room.writing;
  const rev = room.writtenRev;
  let b: Board | null;
  try { b = await readBoard(id); }
  catch (err) { console.error('[brainboard] failed to reload board', id, err); return; }
  if (room.dead || room.archiving || room.writing || room.writtenRev !== rev) return;
  mergeSaved(room, b);
}

function mergeSaved(room: Room, b: Board | null) {
  if (!b) return retireRoom(room);
  // Ignore our writes and stale notifications that started before a live rename.
  if (b.rev <= room.writtenRev) return;
  if (!b.automatic) delete room.board.automatic;
  const ops = diffItems(room.known, room.knownOrder, b.items);
  const s = snapshot(b.items);
  room.known = s.known;
  room.knownOrder = s.order;
  room.writtenRev = b.rev;
  room.board.rev = Math.max(room.board.rev, b.rev);
  if (b.name !== room.knownName && room.board.name === room.knownName) {
    room.board.name = b.name;
    broadcast(room, { t: 'meta', name: b.name });
  }
  room.knownName = b.name;
  // A disk-only rename must not clear newer, unsaved views.
  const diskViews = JSON.stringify(b.views ?? []);
  if (diskViews !== room.knownViews) {
    room.knownViews = diskViews;
    const views = (b.views ?? []).map(cleanView).filter((v) => v !== null);
    room.board.views = views;
    broadcast(room, { t: 'views', views });
  }
  if (ops.length) {
    const changes: CreditChange[] = [];
    for (const op of ops) {
      if (op.k === 'order') continue;
      const id = op.k === 'put' ? op.item.id : op.id;
      const credit = op.k === 'put' ? getCredit(b, id) ?? null : null;
      setCredit(room.board, id, credit);
      changes.push([id, credit]);
    }
    applyRoomOps(room, ops);
    broadcast(room, { t: 'ops', ops, from: 'agent' });
    if (changes.length && room.settings.contributorDots !== 'disabled') broadcast(room, { t: 'itemCredits', changes, collaborative: !!room.board.collaborative });
  }
}

let watcher: FSWatcher | null = null;
const fileTimers = new Map<string, NodeJS.Timeout>();
function startWatcher() {
  if (watcher) return;
  ensureDirs();
  watcher = watch(BOARDS_DIR, (_e, filename) => {
    const f = filename ? String(filename) : '';
    if (!f.endsWith('.json')) return;
    const id = f.slice(0, -5);
    clearTimeout(fileTimers.get(id));
    fileTimers.set(id, setTimeout(() => { fileTimers.delete(id); void onFileChange(id); }, 40));
  });
  // Keep watching while the app is running, without keeping a closed preview server alive.
  watcher.unref();
}

// ------------------------------------------------------------------ messaging

function disconnect(c: Client, reason: 'revoked' | 'removed' | 'access-required') {
  if (c.ws.readyState !== c.ws.OPEN) return;
  if (reason !== 'access-required') {
    const msg = reason === 'removed' ? 'The owner removed you from this board.' : 'Your invite was revoked by the owner.';
    c.ws.send(JSON.stringify({ t: 'error', msg }));
  }
  c.ws.close(4403, reason);
}

/** Synchronous on both sides of the socket, including broadcasts to idle viewers. */
function active(c: Client): boolean {
  if (c.ws.readyState !== c.ws.OPEN) return false;
  const { boardId, invite, who, sharing, requiresSession, sessionValid } = c.identity;
  if (!invite && !ownsKey(who, sharing.owner ?? null)) {
    // A draft was transferred into an account. Reconnect using the browser's
    // current credentials instead of promoting an anonymous socket.
    c.ws.close(4401, 'owner-changed');
    return false;
  }
  if (invite && !isLiveInvite(boardId, invite)) {
    disconnect(c, 'revoked');
    return false;
  }
  if ((requiresSession && !sessionValid?.()) || (invite && !canUseInvite(invite, who))) {
    disconnect(c, 'access-required');
    return false;
  }
  return true;
}

const send = (c: Client, m: ServerMsg) => { if (active(c)) c.ws.send(JSON.stringify(m)); };
function broadcast(room: Room, m: ServerMsg, except?: Client) {
  const data = JSON.stringify(m);
  for (const c of room.clients) if (c !== except && active(c)) c.ws.send(data);
}

const roleOf = (room: Room, c: Client): Role =>
  c.identity.invite ? (room.settings.paused ? 'viewer' : c.identity.invite.role) : 'owner';

/** Owner and presenter can always talk; in stage mode nobody else can. */
const canSpeak = (room: Room, c: Client) => !room.settings.stage || c.baseRole === 'owner' || room.presenter === c.id;
const mutedNow = (room: Room, c: Client) => c.selfMuted || !canSpeak(room, c);
const moderates = (room: Room, c: Client) => c.baseRole === 'owner' || room.presenter === c.id;

const info = (room: Room, c: Client, withPresence = true): PeerInfo => ({
  id: c.id, name: c.name, color: c.color, picture: c.picture, role: roleOf(room, c),
  ...(c.voice ? { voice: true, muted: mutedNow(room, c) } : {}),
  ...(withPresence ? { p: c.p } : {}),
});

/** Re-announce everyone in voice (after stage mode or the presenter changes who may talk). */
const announceVoice = (room: Room) => {
  for (const o of room.clients) if (o.voice) broadcast(room, { t: 'peer', peer: info(room, o, false) });
};

const validSignal = (d: unknown): boolean => {
  if (!d || typeof d !== 'object') return false;
  const s = d as Record<string, unknown>;
  if ((s.kind === 'offer' || s.kind === 'answer') && typeof s.sdp === 'string') return s.sdp.length < 40_000;
  if (s.kind === 'ice' && s.candidate && typeof s.candidate === 'object') return JSON.stringify(s.candidate).length < 4_000;
  return false;
};

const cleanName = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
const cleanColor = (s: unknown) => (typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s) ? s : null);

function sanitizePresence(p: Presence): Presence {
  const out: Presence = {};
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (p.cursor === null) out.cursor = null;
  else if (p.cursor && num(p.cursor.x) && num(p.cursor.y)) out.cursor = { x: p.cursor.x, y: p.cursor.y };
  if (p.view && num(p.view.x) && num(p.view.y) && num(p.view.w) && num(p.view.h)) out.view = { ...p.view };
  if (Array.isArray(p.sel)) out.sel = p.sel.filter((s) => typeof s === 'string').slice(0, 500);
  if (p.editing === null || typeof p.editing === 'string') out.editing = p.editing;
  return out;
}

// ------------------------------------------------------------------ the shared browser

const pageSize = (v: unknown, fallback: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(240, v))) : fallback;

const announceBrowser = (room: Room) => broadcast(room, { t: 'browser', s: room.browser?.state ?? null });

function closeBrowser(room: Room) {
  if (!room.browser) return;
  room.browser = null;
  endBrowse(room.id);
  announceBrowser(room);
}

/** Someone who can no longer edit (left, paused, or made a viewer) stops driving; the page stays up for the rest. */
function checkBrowserDriver(room: Room) {
  const b = room.browser;
  if (!b?.state.driver) return;
  const driver = [...room.clients].find((o) => o.id === b.state.driver);
  if (driver && roleOf(room, driver) !== 'viewer') return;
  if (!b.pages.length) { closeBrowser(room); return; }
  delete b.state.tabShare;
  b.state.driver = null;
  announceBrowser(room);
}

function livePage(value: Partial<LivePage>): LivePage {
  return {
    url: sharedAddress(value.url),
    chrome: value.chrome === true,
    position: typeof value.position === 'number' && Number.isFinite(value.position) ? Math.max(0, Math.min(1, value.position)) : 0,
    image: typeof value.image === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(value.image) ? value.image : undefined,
  };
}

function browserAction(room: Room, c: Client, d: BrowserAction) {
  if (!d || typeof d !== 'object') return;
  if (!BROWSE_RELAY && ['nav', 'back', 'fwd', 'reload', 'loc', 'size'].includes(d.a)) return;
  const editor = roleOf(room, c) !== 'viewer';
  const b = room.browser;
  const driving = editor && !!b && b.state.driver === c.id;
  /** Show the page at `at` to everyone as a fresh load. */
  const show = (at: number) => {
    if (!b || at < 0 || at >= b.pages.length) return;
    b.at = at;
    const { scroll: _, tabShare: _share, ...rest } = b.state;
    b.state = { ...rest, url: b.pages[at], n: b.state.n + 1, back: at > 0, fwd: at < b.pages.length - 1 };
    announceBrowser(room);
  };
  switch (d.a) {
    case 'share-tab': {
      if (!BROWSE_ENABLED || BROWSE_RELAY || !editor ||
          typeof d.share !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(d.share)) return;
      // A prepared editor can replace exactly the stream they were watching. A late
      // capture grant must never displace a newer driver or revive a closed session.
      if (d.replace !== undefined) {
        if (!b || !b.state.tabShare || d.replace !== b.state.tabShare || d.share === d.replace || driving) return;
      } else if (b && !driving) return;
      room.browser = {
        pages: [], at: -1,
        state: { key: browseKey(room.id), n: (b?.state.n ?? -1) + 1, driver: c.id, tabShare: d.share,
          w: 1024, h: 640, back: false, fwd: false, ...livePage(d) },
      };
      announceBrowser(room);
      return;
    }
    case 'browser-page': {
      if (!driving || !b.state.tabShare || d.share !== b.state.tabShare) return;
      const page = livePage(d);
      b.state = { ...b.state, url: page.url, position: page.position, image: page.image, chrome: page.chrome };
      announceBrowser(room);
      return;
    }
    case 'stop-tab':
      if (driving && b.state.tabShare === d.share) {
        delete b.state.tabShare;
        if (!b.pages.length) closeBrowser(room);
        else announceBrowser(room);
      }
      return;
    case 'nav': {
      if (!BROWSE_ENABLED || !editor || (b && !driving)) return;
      const url = resolveAddress(d.q);
      if (!url) { send(c, { t: 'error', msg: 'That address doesn’t look right.' }); return; }
      if (!b) {
        room.browser = {
          pages: [url], at: 0,
          state: { key: browseKey(room.id), url, n: 1, driver: c.id, w: pageSize(d.w, 1024, 3840), h: pageSize(d.h, 640, 2400), back: false, fwd: false },
        };
        announceBrowser(room);
        return;
      }
      b.pages = [...b.pages.slice(Math.max(0, b.at - 48), b.at + 1), url];
      show(b.pages.length - 1);
      return;
    }
    case 'back': if (driving) show(b.at - 1); return;
    case 'fwd': if (driving) show(b.at + 1); return;
    case 'reload': if (driving) show(b.at); return;
    case 'loc': {
      // The page settled on another address (a redirect, or the site rewrote it): same page, new label.
      if (!driving || d.n !== b.state.n) return;
      const url = /^https?:\/\//i.test(String(d.url)) ? resolveAddress(d.url) : null;
      if (!url || url === b.state.url) return;
      b.pages[b.at] = b.state.url = url;
      announceBrowser(room);
      return;
    }
    case 'size': {
      if (!driving) return;
      const w = pageSize(d.w, b.state.w, 3840), h = pageSize(d.h, b.state.h, 2400);
      if (w === b.state.w && h === b.state.h) return;
      b.state.w = w;
      b.state.h = h;
      announceBrowser(room);
      return;
    }
    case 'take': {
      if (!b || !editor || driving || b.state.tabShare) return;
      delete b.state.tabShare;
      b.state.driver = c.id;
      announceBrowser(room);
      return;
    }
    case 'close': {
      // The driver closes it for everyone; so can any editor once nobody is driving.
      if (b && (driving || (editor && !b.state.driver))) closeBrowser(room);
      return;
    }
  }
}

/** Recheck ownership transfers and logouts without waiting for the next ping. */
export async function refreshSessions() {
  for (const pending of rooms.values()) {
    const room = await pending;
    if (!room || room.dead) continue;
    for (const c of room.clients) if (!c.identity.invite || c.identity.requiresSession) active(c);
  }
}

/** Called by the API when invites change: re-evaluate everyone's access. */
export async function refreshAccess(boardId: string) {
  const p = rooms.get(boardId);
  const room = p && (await p);
  if (!room) return;
  for (const c of room.clients) {
    if (!c.identity.invite || !active(c)) continue;
    const role = c.identity.invite.role;
    if (role !== c.baseRole) {
      c.baseRole = role;
      send(c, { t: 'role', role: roleOf(room, c) });
      broadcast(room, { t: 'peer', peer: info(room, c, false) }, c);
    }
  }
  checkBrowserDriver(room);
}

/** Group tabs by account or browser. Only the values, never the identity keys, go to the owner. */
export async function onlineByInvite(boardId: string) {
  const room = await rooms.get(boardId);
  const out = new Map<string, Map<string, LivePerson & { id: string; otherIds?: string[] }>>();
  for (const c of room?.clients ?? []) {
    const { invite, key } = c.identity;
    if (!invite || !active(c)) continue;
    const { token } = invite;
    let people = out.get(token);
    if (!people) out.set(token, people = new Map());
    const person = people.get(key ?? c.id);
    if (person) (person.otherIds ??= []).push(c.id);
    else people.set(key ?? c.id, { id: c.id, name: c.name, color: c.color, picture: c.picture });
  }
  return out;
}

/** The board as everyone currently sees it (the open room is newer than the file on disk). */
export async function liveBoard(id: string): Promise<Board | null> {
  const p = rooms.get(id);
  const room = p && (await p);
  return room && !room.dead ? room.board : null;
}

/** Resolve the room before acquiring the board write lock. The returned operations
 * run synchronously inside an authorization check. Flush after releasing the lock. */
export async function agentRoom(id: string) {
  const room = await getRoom(id);
  if (!room) throw new AgentError(404, 'Board unavailable.');
  const board = (editing = false) => {
    if (room.dead || room.archiving || room.board.id !== id) throw new AgentError(404, 'Board unavailable.');
    if (editing && room.settings.paused) throw new AgentError(409, 'The owner paused editing.');
    return room.board;
  };
  const publish: Commit = (ops, name, restore) => {
    const b = board(!restore);
    const actor = { name: 'AI · ' + name, color: '#657690' };
    const changes = creditEdits(b, b.items, ops, actor, room.removedCredits);
    if (restore) {
      for (const [itemId, credit] of restore) {
        setCredit(b, itemId, credit);
        if (credit) room.removedCredits.delete(itemId);
      }
    } else if (changes.length) b.collaborative = true;
    const op = ops.find(op => op.k === 'put' && op.item.type !== 'edge');
    const item = op?.k === 'put' ? op.item : undefined;
    const agent = !restore && item && item.type !== 'edge' ? {
      name: room.settings.contributorDots === 'disabled' ? 'AI agent' : actor.name,
      x: item.x + item.w, y: item.y,
    } : undefined;
    applyRoomOps(room, ops);
    schedulePersist(room);
    broadcast(room, { t: 'ops', ops, from: 'agent', agent });
    if (room.settings.contributorDots !== 'disabled') {
      broadcast(room, { t: 'itemCredits', changes: restore ?? changes, collaborative: !!b.collaborative });
    }
  };
  const notify = (proposal = false) => {
    const pendingUntil = agentPendingUntil(id);
    for (const c of room.clients) if (c.baseRole === 'owner') send(c, { t: 'agentChange', proposal, pendingUntil });
  };
  return { board, publish, notify };
}

/** Count a signed-in account or anonymous browser once, even with several tabs open. */
export async function boardHeadcount(id: string) {
  const room = await rooms.get(id);
  if (!room || room.dead) return 0;
  const people = new Set<string>();
  for (const c of room.clients) {
    if (active(c)) people.add(c.identity.key ?? c.id);
  }
  return people.size;
}

/** One snapshot of board visitors and voice participants for the board pickers. */
export async function liveBoardPresence() {
  const presence = new Map<string, { people: LivePerson[]; inCall: number }>();
  for (const [id, pending] of rooms) {
    const room = await pending;
    if (!room?.clients.size) continue;
    const people: LivePerson[] = [];
    let inCall = 0;
    for (const c of room.clients) {
      if (!active(c)) continue;
      people.push({ name: c.name, color: c.color, picture: c.picture });
      if (c.voice) inCall++;
    }
    presence.set(id, { people, inCall });
  }
  return presence;
}

function applyRoomOps(room: Room, ops: Op[]) {
  for (const op of ops) {
    if (op.k === 'put' && op.item.type === 'image') room.images.add(op.item.blob);
  }
  room.board.items = applyOps(room.board.items, ops);
}

async function handle(room: Room, c: Client, raw: string) {
  let m: ClientMsg;
  try { m = JSON.parse(raw); } catch { return; }
  // Keep normal edits synchronous, including a final edit immediately before a tab closes.
  // Keep edits ordered behind a paste awaiting authorization, but let calls through.
  if (m?.t !== 'voice' && m?.t !== 'voice-sync' && m?.t !== 'rtc' && m?.t !== 'mute') {
    while (c.imageCheck) await c.imageCheck;
  }
  if (room.dead || room.archiving || !active(c)) return;
  switch (m.t) {
    case 'ops': {
      if (roleOf(room, c) === 'viewer') {
        send(c, { t: 'role', role: 'viewer' });
        return;
      }
      if (!Array.isArray(m.ops)) return;
      let ops = m.ops.filter(validOp) as Op[];
      const missing = new Set<string>();
      const { who, sessionValid } = c.identity;
      const visitor = sessionValid && !sessionValid() ? { ...who, user: null } : who;
      for (const op of ops) {
        if (op.k !== 'put' || op.item.type !== 'image') continue;
        const { blob } = op.item;
        if (!room.images.has(blob) && !recentUpload(blob, visitor)) missing.add(blob);
      }
      const rejected = new Set<string>();
      if (missing.size) {
        // A paste from a different board may need a disk lookup. Recheck the room and
        // access before applying the result, including a pause or role change meanwhile.
        c.imageCheck = allowedImages(missing, visitor);
        let allowed: Set<string>;
        try { allowed = await c.imageCheck; }
        finally { c.imageCheck = undefined; }
        if (room.dead || room.archiving || !active(c)) return;
        if (roleOf(room, c) === 'viewer') return send(c, { t: 'role', role: 'viewer' });
        if (visitor.user && !sessionValid?.()) return disconnect(c, 'access-required');
        ops = ops.filter(op => {
          if (op.k !== 'put' || op.item.type !== 'image' || !missing.has(op.item.blob) || allowed.has(op.item.blob)) return true;
          rejected.add(op.item.id);
          return false;
        });
      }
      if (ops.length) {
        trackAgentMeasurements(room.board, ops);
        const changes = creditEdits(room.board, room.board.items, ops, { name: c.name, color: c.color }, room.removedCredits);
        if (c.identity.invite && changes.length) room.board.collaborative = true;
        applyRoomOps(room, ops);
        schedulePersist(room);
        broadcast(room, { t: 'ops', ops, from: c.id }, c);
        if (changes.length && room.settings.contributorDots !== 'disabled') broadcast(room, { t: 'itemCredits', changes, collaborative: !!room.board.collaborative });
      }
      send(c, { t: 'ack', seq: m.seq });
      if (rejected.size) {
        // Undo only the rejected optimistic puts, after the client clears their pending flags.
        const items = new Map(room.board.items.map(item => [item.id, item]));
        const restore = [...rejected].map((id): Op => {
          const item = items.get(id);
          return item ? { k: 'put', item } : { k: 'del', id };
        });
        send(c, { t: 'ops', ops: restore, from: 'server' });
        send(c, { t: 'error', msg: 'An image is unavailable. Upload it again to add it here.' });
      }
      return;
    }
    case 'presence': {
      c.p = { ...c.p, ...sanitizePresence(m.p ?? {}) };
      const p = { ...c.p };
      if (roleOf(room, c) === 'viewer' && !room.settings.viewerCursors) p.cursor = null;
      broadcast(room, { t: 'presence', id: c.id, p }, c);
      return;
    }
    case 'profile': {
      const was = c.name;
      c.name = cleanName(m.name) || c.name;
      c.color = cleanColor(m.color) ?? c.color;
      if (acceptsPicture(m.picture)) c.picture = m.picture || undefined;
      if (c.identity.invite && c.name !== was) void noteInviteUse(room.id, c.identity.invite.token, c.name, c.identity.key, 'profile');
      broadcast(room, { t: 'peer', peer: info(room, c, false) });
      return;
    }
    case 'present': {
      if (roleOf(room, c) === 'viewer') return;
      if (m.on) room.presenter = c.id;
      else if (room.presenter === c.id) room.presenter = null;
      broadcast(room, { t: 'presenter', id: room.presenter });
      if (room.settings.stage) announceVoice(room);
      return;
    }
    case 'settings': {
      if (c.baseRole !== 'owner') return;
      const settings = await setSettings(room.id, m.s ?? {});
      const dotsWereDisabled = room.settings.contributorDots === 'disabled';
      const wasPaused = room.settings.paused;
      const wasStage = room.settings.stage;
      room.settings = settings;
      broadcast(room, { t: 'settings', s: room.settings });
      const dotsDisabled = settings.contributorDots === 'disabled';
      if (dotsDisabled !== dotsWereDisabled) {
        const changes: CreditChange[] = Object.entries(room.board.itemCredits ?? {}).map(([id, credit]) => [id, dotsDisabled ? null : credit]);
        broadcast(room, { t: 'itemCredits', changes, collaborative: !!room.board.collaborative });
      }
      if (wasStage !== room.settings.stage) announceVoice(room);
      if (wasPaused !== room.settings.paused) {
        for (const o of room.clients) {
          if (o.baseRole === 'owner') continue;
          send(o, { t: 'role', role: roleOf(room, o) });
          broadcast(room, { t: 'peer', peer: info(room, o, false) }, o);
        }
        checkBrowserDriver(room);
      }
      return;
    }
    case 'voice-sync': {
      // The requester only needs other callers. Omit pictures and cursor data.
      const callers = [...room.clients].filter(o => o !== c && o.voice && active(o))
        .map(o => ({ ...info(room, o, false), picture: undefined }));
      return send(c, { t: 'voice-sync', callers });
    }
    case 'voice': {
      c.voice = !!m.on;
      c.selfMuted = !m.on || !!m.muted;
      broadcast(room, { t: 'peer', peer: info(room, c, false) });
      if (c.voice && !m.muted && !canSpeak(room, c)) send(c, { t: 'muted', by: 'stage' });
      return;
    }
    case 'tab-rtc': {
      const state = room.browser?.state;
      if (!state?.tabShare || state.tabShare !== m.share || !state.driver ||
          typeof m.connection !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(m.connection) ||
          (c.id !== state.driver && m.to !== state.driver) || m.to === c.id) return;
      const data = m.data;
      if (!data || !['offer', 'answer', 'ice', 'bye'].includes(data.kind)) return;
      if (data.kind === 'offer' || data.kind === 'answer') {
        if ((data.kind === 'answer') !== (c.id === state.driver) || typeof data.sdp !== 'string' || data.sdp.length > 64000) return;
      } else if (data.kind === 'ice' && (typeof data.candidate?.candidate !== 'string' || data.candidate.candidate.length > 2000)) return;
      for (const peer of room.clients) if (peer.id === m.to) send(peer, {
        t: 'tab-rtc', from: c.id, share: m.share, connection: m.connection, data,
      });
      return;
    }
    case 'rtc': {
      if (!c.voice || !validSignal(m.data)) return;
      for (const o of room.clients) if (o.id === m.to && o.voice) send(o, { t: 'rtc', from: c.id, data: m.data });
      return;
    }
    case 'mute': {
      if (!moderates(room, c)) return;
      for (const o of room.clients) {
        if (o === c || !o.voice || o.selfMuted || (m.id !== '*' && o.id !== m.id)) continue;
        o.selfMuted = true;
        send(o, { t: 'muted', by: c.name });
        broadcast(room, { t: 'peer', peer: info(room, o, false) });
      }
      return;
    }
    case 'view': {
      if (roleOf(room, c) === 'viewer') return;
      const list = room.board.views ?? [];
      if (m.put) {
        const v = cleanView(m.put);
        if (!v) return;
        const i = list.findIndex((o) => o.id === v.id);
        if (i >= 0) list[i] = v;
        else if (list.length < MAX_VIEWS) list.push(v);
        else return;
        room.board.views = list;
        delete room.board.automatic;
        schedulePersist(room);
        broadcast(room, { t: 'view', put: v }, c);
      } else if (typeof m.del === 'string') {
        room.board.views = list.filter((o) => o.id !== m.del);
        schedulePersist(room);
        broadcast(room, { t: 'view', del: m.del }, c);
      }
      return;
    }
    case 'ink': {
      // Live pen strokes: pass them on to everyone else as-is, never store them.
      if (roleOf(room, c) === 'viewer') return;
      const k = m.ink;
      if (!k || typeof k.id !== 'string' || k.id.length > 64 || !COLORS.includes(k.color)) return;
      if (typeof k.size !== 'number' || !Number.isFinite(k.size) || k.size <= 0) return;
      if (!Array.isArray(k.add) || k.add.length > 8000 || k.add.length % 2 || !k.add.every((v) => typeof v === 'number' && Number.isFinite(v))) return;
      const end = k.end === 'done' || k.end === 'cancel' ? { end: k.end } : {};
      broadcast(room, { t: 'ink', from: c.id, ink: { id: k.id, color: k.color, size: k.size, add: k.add, ...end } }, c);
      return;
    }
    case 'browser': browserAction(room, c, m.do); return;
    case 'bev': {
      // What the driver does on the page: pass it on to everyone else's copy. Only the scroll position is
      // remembered, so people who arrive later start where the driver is.
      const b = room.browser;
      if (!b || b.state.driver !== c.id || m.n !== b.state.n || roleOf(room, c) === 'viewer') return;
      const e = cleanBrowserEvent(m.e);
      if (!e) return;
      if (e.k === 'scroll') b.state.scroll = e;
      broadcast(room, { t: 'bev', n: b.state.n, e }, c);
      return;
    }
    case 'kick': {
      if (c.baseRole !== 'owner') return;
      const target = [...room.clients].find((o) => o.id === m.id);
      if (!target?.identity.invite) return;
      // Retire their link too, or they could simply reload and walk back in.
      const token = target.identity.invite.token;
      const publicViewer = (await getSharing(room.id)).publicInvite?.token === token;
      if (!publicViewer) await revokeInvite(room.id, token);
      for (const o of room.clients) {
        if (publicViewer ? o !== target : o.identity.invite?.token !== token) continue;
        disconnect(o, 'removed');
      }
      return;
    }
  }
}

async function onConnection(ws: WebSocket, identity: Identity, url: URL) {
  const { boardId, invite } = identity;
  const room = await getRoom(boardId);
  if (!room || room.dead || room.archiving) { ws.close(4404, 'board not found'); return; }
  const used = new Set([...room.clients].map((c) => c.color));
  const c: Client = {
    ws,
    id: newId(),
    name: cleanName(url.searchParams.get('name')) || (invite ? 'Guest' : 'Owner'),
    color: cleanColor(url.searchParams.get('color')) ?? PEER_COLORS.find((col) => !used.has(col)) ?? PEER_COLORS[room.clients.size % PEER_COLORS.length],
    baseRole: invite?.role ?? 'owner',
    identity,
    p: {},
    alive: true,
    voice: false,
    selfMuted: true,
  };
  // A grant can change during the asynchronous room load. Do not record a visit
  // or send the initial board snapshot unless the invite and login still hold.
  if (!active(c)) return releaseWhenIdle(room);
  clearTimeout(room.idle);
  room.idle = undefined;
  cancelDraftCleanup(boardId);
  room.clients.add(c);
  if (invite) void noteInviteUse(room.id, invite.token, c.name, identity.key, 'join');
  send(c, {
    t: 'welcome',
    voiceSync: true,
    you: info(room, c, false),
    board: { id: room.id, name: room.board.name, items: room.board.items, views: room.board.views ?? [], itemCredits: room.settings.contributorDots === 'disabled' ? undefined : room.board.itemCredits, collaborative: room.board.collaborative },
    peers: [...room.clients].filter((o) => o !== c && active(o)).map((o) => info(room, o)),
    presenter: room.presenter,
    settings: room.settings,
    agentPendingUntil: invite ? undefined : agentPendingUntil(room.id),
    browser: room.browser?.state ?? null,
  });
  broadcast(room, { t: 'join', peer: info(room, c, false) }, c);

  ws.on('message', data => void handle(room, c, String(data)).catch(() => ws.close(1011, 'board unavailable')));
  ws.on('pong', () => { c.alive = true; });
  ws.on('close', () => {
    room.clients.delete(c);
    if (room.dead) return;
    if (invite) void noteInviteUse(room.id, invite.token, c.name, c.identity.key, 'leave');
    broadcast(room, { t: 'leave', id: c.id });
    if (room.presenter === c.id) {
      room.presenter = null;
      broadcast(room, { t: 'presenter', id: null });
    }
    if (!room.clients.size) {
      closeBrowser(room);
      releaseWhenIdle(room);
      if (emptyDraft(room.board)) scheduleDraftCleanup(boardId);
    } else checkBrowserDriver(room);
  });
}

function reject(socket: Duplex, status: number, msg: string) {
  socket.write(`HTTP/1.1 ${status} ${msg}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

export function attachRealtime(server: Server) {
  startArchiveCleanup(server);
  void recoverDrafts().catch(err => console.error('[brainboard] draft scan failed', err));
  server.once('close', () => {
    for (const id of draftTimers.keys()) cancelDraftCleanup(id);
  });
  startSiteMonitor(server, async () => {
    let connections = 0, boards = 0, voice = 0;
    for (const pending of rooms.values()) {
      const room = await pending;
      if (!room || room.dead) continue;
      const before = connections;
      for (const client of room.clients) {
        if (client.ws.readyState !== client.ws.OPEN) continue;
        connections++;
        if (client.voice) voice++;
      }
      if (connections > before) boards++;
    }
    return { connections, boards, voice };
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') return; // leave other sockets (e.g. Vite HMR) alone
    void (async () => {
      if (isCrossSite(req)) return reject(socket, 403, 'Forbidden');
      const boardId = url.searchParams.get('board') ?? '';
      if (!isValidId(boardId)) return reject(socket, 403, 'Forbidden');
      const who = principal(req);
      const sharing = await getSharing(boardId);
      const owner = sharing.owner ?? null;
      let invite: Invite | null = null;
      if (!ownsKey(who, owner)) {
        const token = inviteToken(req, url);
        if (!token) return reject(socket, 403, 'Forbidden');
        invite = await findInvite(boardId, token, who);
        if (!invite) return reject(socket, 403, 'Forbidden');
      }
      const identity: Identity = {
        boardId, who, sharing, invite, key: ownerKeyOf(who),
        sessionValid: who.user ? watchSession(cookie(req, 'bb_session')) : undefined,
        requiresSession: !!who.user && (invite ? invite.access === 'restricted' || invite.access === 'pin' : owner === userKey(who.user.id)),
      };
      wss.handleUpgrade(req, socket, head, (ws) => {
        void onConnection(ws, identity, url).catch(() => ws.close(1011, 'board unavailable'));
      });
    })().catch(() => reject(socket, 403, 'Forbidden'));
  });
  startWatcher();
  const ping = setInterval(() => {
    for (const p of rooms.values()) {
      void p.then((room) => {
        for (const c of room?.clients ?? []) {
          if (!active(c)) continue;
          if (!c.alive) { c.ws.terminate(); continue; }
          c.alive = false;
          c.ws.ping();
        }
      });
    }
  }, 30_000);
  ping.unref();
  server.on('close', () => clearInterval(ping));

  return async () => {
    wss.close();
    for (const ws of wss.clients) ws.terminate();
    watcher?.close();
    watcher = null;
    for (const timer of fileTimers.values()) clearTimeout(timer);
    fileTimers.clear();
    const saves = await Promise.allSettled([...rooms.keys()].map(flushBoard));
    return saves.every(s => s.status === 'fulfilled');
  };
}
