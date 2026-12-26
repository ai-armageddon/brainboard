import { DEFAULT_BROWSER_SEARCH } from './browser-address';
// Server connection: REST helpers + the live socket (item sync, presence, collaboration).
import { S, getItem, noteLocalChange, pruneSelection, requestRender, resetHistory, setCollector, setSyncScheduler } from './state';
import type { Item, StrokeItem } from './types';
import type { LinkPreview } from './link-preview';
import type { AgentAccess, AgentKey, AgentRole } from './agent-types';
import type {
  InviteAccess, ItemCredit, FriendBoard, FriendProfile, BoardSearchHit, BoardSettings, BoardView, BrowserAction, BrowserEvent, BrowserState, ClientMsg, Ink, LivePerson, Op, PeerInfo, Presence, Role, RtcSignal, TabSignal,
  ServerMsg,
} from './protocol';
import { validPicture } from './profile-picture';
import { DEFAULT_SETTINGS } from './protocol';
import { applyOps, diffItems } from './ops';

// ---------------------------------------------------------------- identity & session

export type { LivePerson, InviteAccess };
export interface BoardMeta { id: string; name: string; rev: number; updated: string; itemCount: number; sharedWith?: string[]; live?: number; inCall?: number; people?: LivePerson[] }
export interface ArchivedBoard extends BoardMeta { archivedAt: string; expiresAt: string }
export interface PublicBoard { id: string; name: string; token: string; mine: boolean; live: number }
/** A board someone else owns that was shared with you (a link you opened, or an invite to your account). */
export interface SharedBoard {
  id: string; name: string; rev: number; role: 'editor' | 'viewer'; from: string | null; token: string;
  updated: string; lastHere: string | null; itemCount: number; inCall?: number; people: LivePerson[];
}

const PEER_COLORS = ['#f2555a', '#f5871f', '#e0b400', '#2fb36d', '#14a3c7', '#4f6bff', '#9b5cf0', '#e0559c'];

function loadProfile(): { name: string; color: string; picture: string; chosen: boolean } {
  try {
    const p = JSON.parse(localStorage.getItem('bb-profile') ?? 'null');
    if (typeof p?.name === 'string' && typeof p.color === 'string' && /^#[0-9a-f]{6}$/i.test(p.color)) {
      // Older profiles may have saved a name supplied by an invite rather than chosen by this guest.
      return { name: p.name, color: p.color, picture: validPicture(p.picture) ? p.picture : '', chosen: p.chosen === true };
    }
  } catch { /* ignore */ }
  return { name: '', picture: '', color: PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)], chosen: false };
}

export const session = {
  /** invite token when visiting as a guest */
  invite: null as string | null,
  boardId: null as string | null,
  /** a blank board that exists only in this tab until the first edit */
  draft: false,
  /** A dedicated, in-memory draft that only becomes a board through Save board. */
  scratch: false,
  itemCredits: new Map<string, ItemCredit>(),
  collaborative: false,
  boardName: '',
  /** named areas of the board to jump between */
  views: [] as BoardView[],
  role: 'owner' as Role,
  you: null as PeerInfo | null,
  peers: new Map<string, PeerInfo>(),
  presenter: null as string | null,
  /** the shared browser, while someone has it open */
  browser: null as BrowserState | null,
  settings: { ...DEFAULT_SETTINGS } as BoardSettings,
  status: 'offline' as 'offline' | 'connecting' | 'live' | 'draft',
  profile: loadProfile(),
};

/** The open board receives membership changes over its socket between board-list refreshes. */
export function boardCallCount(board: BoardMeta | SharedBoard) {
  if (board.id !== session.boardId || session.status !== 'live') return board.inCall ?? 0;
  let count = Number(!!session.you?.voice);
  for (const peer of session.peers.values()) if (peer.voice) count++;
  return count;
}

export interface Account { picture?: string; id: string; name: string; email: string | null; passkeys: number; hasPassword: boolean }

/** Who this browser is signed in as (null = anonymous), and what the server supports. */
export const account = {
  user: null as Account | null,
  /** this machine owns ownerless boards (dev / self-hosted) */
  local: false,
  hosted: false,
  publicUrl: null as string | null,
  passkeys: false,
  /** ICE servers for voice chat */
  ice: [] as RTCIceServer[],
  /** the server offers the shared browser */
  browser: true,
  browserRelay: false,
  browserSearch: DEFAULT_BROWSER_SEARCH,
};

export const canEdit = () => session.role !== 'viewer';
export const isOwner = () => session.role === 'owner';

function announceProfile() {
  const { name, color, picture } = session.profile;
  sendMsg({ t: 'profile', name: name || defaultName(), color, picture });
}

export function saveProfile(name: string, color: string, picture = session.profile.picture) {
  session.profile = { name: name.trim().slice(0, 40), color, picture, chosen: true };
  // Account names and pictures come from the session. Preserve the browser's guest profile on sign-out.
  const guest = account.user ? { ...loadProfile(), color } : session.profile;
  try { localStorage.setItem('bb-profile', JSON.stringify(guest)); } catch { /* ignore */ }
  announceProfile();
  emit('profile');
}
const defaultName = () => account.user?.name ?? (session.invite ? 'Guest' : 'Owner');

export async function loadSession() {
  const s = await api.session();
  Object.assign(account, s);
  if (s.user) saveProfile(s.user.name, session.profile.color, s.user.picture ?? '');
  emit('account');
}

export function setAccount(user: Account | null, color = session.profile.color) {
  account.user = user;
  if (user) saveProfile(user.name, color, user.picture ?? '');
  emit('account');
}

// A separate tab (including Connect AI's sign-in link) can change the account.
// Keep the name a visitor chose for a shared board separate from their login.
export async function refreshAccount() {
  const previous = account.user;
  const { user } = await api.session();
  if (account.user !== previous || JSON.stringify(previous) === JSON.stringify(user)) return;
  account.user = user;
  if (!session.invite) {
    session.profile = user ? { name: user.name, picture: user.picture ?? '', color: session.profile.color, chosen: true } : loadProfile();
  }
  emit('account');
}

/** UI subscribes to: status, welcome, peers, presence, presenter, settings, role, meta, fatal, browser, bev */
export const events = new EventTarget();
const emit = (type: string, detail?: unknown) => events.dispatchEvent(new CustomEvent(type, { detail }));

// ---------------------------------------------------------------- REST

export class InviteGateError extends Error {
  constructor(readonly required: 'pin' | 'signin' | 'account') {
    super('This invite requires access.');
  }
}

async function j<T>(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method, signal,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(session.invite ? { 'x-invite': session.invite } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const failure = await res.json().catch(() => null);
    const required = failure?.required;
    if (res.status === 403 && (required === 'pin' || required === 'signin' || required === 'account')) {
      throw new InviteGateError(required);
    }
    throw new Error(failure?.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

function previewData(preview: LinkPreview) {
  return {
    ...preview, from: session.profile.name,
    ...(preview.author === 'photo' ? { picture: session.profile.picture } : {}),
  };
}

export const api = {
  boards: (signal?: AbortSignal) => j<BoardMeta[]>('GET', '/api/boards', undefined, signal),
  publicBoards: (signal: AbortSignal) => j<PublicBoard[]>('GET', '/api/public-boards', undefined, signal),
  searchBoards: (query: string, signal: AbortSignal) =>
    j<BoardSearchHit[]>('GET', `/api/board-search?q=${encodeURIComponent(query)}&localBoard=${encodeURIComponent(session.boardId || '')}`, undefined, signal),
  board: (id: string) => j<{ id: string; name: string; items: Item[] }>('GET', `/api/boards/${id}`),
  keepBoard: (id: string) => j<BoardMeta>('PATCH', `/api/boards/${id}`, { keep: true }),
  createBoard: (name: string, items?: Item[], automatic = false) =>
    j<BoardMeta>('POST', '/api/boards', { name, items, automatic, contributor: { name: session.profile.name, color: session.profile.color } }),
  renameBoard: (id: string, name: string) => j<BoardMeta>('PATCH', `/api/boards/${id}`, { name }),
  archiveBoard: (id: string) => j<{ ok: true }>('DELETE', `/api/boards/${id}`),
  agents: (id: string) => j<AgentAccess>('GET', `/api/boards/${id}/agents`),
  addAgent: (id: string, name: string, role: AgentRole, days: number) =>
    j<{ key: AgentKey; token: string }>('POST', `/api/boards/${id}/agents`, { name, role, days }),
  revokeAgent: (id: string, key: string) => j<{ ok: true }>('DELETE', `/api/boards/${id}/agents/${key}`),
  assignAgent: (id: string, key: string, text: string, previous: string | null) =>
    j<{ ok: true }>('PUT', `/api/boards/${id}/agents/${key}/task`, { text, previous }),
  reviewAgent: (id: string, change: string, action: 'approve' | 'reject' | 'undo') =>
    j<{ ok: true }>('POST', `/api/boards/${id}/agents/changes/${change}`, { action }),
  archives: () => j<ArchivedBoard[]>('GET', '/api/archives'),
  restoreBoard: (b: ArchivedBoard) => j<BoardMeta>('POST', `/api/archives/${b.id}/restore?archivedAt=${encodeURIComponent(b.archivedAt)}`),
  deleteArchivedBoard: (b: ArchivedBoard) => j<{ ok: true }>('DELETE', `/api/archives/${b.id}?archivedAt=${encodeURIComponent(b.archivedAt)}`),
  sharing: (id: string) => j<{ invites: Invite[]; settings: BoardSettings; preview: LinkPreview; canPublish: boolean; publicToken: string | null; listed: boolean }>('GET', `/api/boards/${id}/share`),
  saveLinkPreview: (id: string, preview: LinkPreview) =>
    j<{ preview: LinkPreview }>('PUT', `/api/boards/${id}/share/preview`, previewData(preview)),
  async renderLinkPreview(id: string, preview: LinkPreview, signal: AbortSignal) {
    const res = await fetch(`/api/boards/${id}/share/preview`, {
      method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(previewData(preview)),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Couldn’t render the link preview.');
    return res.blob();
  },
  createInvite: (id: string, invite: Pick<Invite, 'role' | 'access' | 'label' | 'email'> & { friendId?: string; accountId?: string }) =>
    j<Invite & { pin?: string }>('POST', `/api/boards/${id}/invites`, { ...invite, from: session.profile.name }),
  resolveInviteAccount: (id: string, email: string) =>
    j<{ name: string; id: string }>('POST', `/api/boards/${id}/invites/resolve`, { email }),
  resetInvitePin: (id: string, token: string) =>
    j<{ pin: string }>('PATCH', `/api/boards/${id}/invites/${token}`, { resetPin: true }),
  unlockInvite: (id: string, pin: string) => j<void>('POST', `/api/boards/${id}/unlock`, { pin }),
  friends: () => j<FriendProfile[]>('GET', '/api/friends'),
  findFriends: (q: string) => j<FriendProfile[]>('GET', `/api/friends/search?q=${encodeURIComponent(q)}`),
  friend: (id: string, method = 'GET') => j<FriendProfile>(method, `/api/friends/${encodeURIComponent(id)}`),
  friendBoards: (id: string) => j<(FriendBoard & { live: number })[]>('GET', `/api/friends/${encodeURIComponent(id)}/boards`),
  visibility: (id: string, enabled: boolean, listed: boolean) =>
    j<{ publicToken: string | null; listed: boolean }>('PUT', `/api/boards/${id}/visibility`, { enabled, listed }),
  shared: (signal?: AbortSignal) => j<SharedBoard[]>('GET', '/api/shared', undefined, signal),
  updateInvite: (id: string, token: string, patch: Partial<Pick<Invite, 'role' | 'label'>>) => j<Invite>('PATCH', `/api/boards/${id}/invites/${token}`, patch),
  revokeInvite: (id: string, token: string) => j<{ ok: true }>('DELETE', `/api/boards/${id}/invites/${token}`),
  net: () => j<{ lan: boolean; lanUrls: string[]; hosted: boolean; publicUrl: string | null }>('GET', '/api/net'),
  me: (board: string) => j<{ role: Role; saved?: boolean; ownerId?: string | null; from?: string | null; board?: string | null }>('GET', `/api/me?board=${encodeURIComponent(board)}`),
  session: () => j<{ user: Account | null; local: boolean; hosted: boolean; publicUrl: string | null; passkeys: boolean; ice: RTCIceServer[]; browser?: boolean; browserRelay?: boolean; browserSearch?: string }>('GET', '/api/session'),
  auth: <T = { user: Account; claimed: number }>(path: string, body?: unknown, method = 'POST') => j<T>(method, `/api/auth/${path}`, body ?? {}),
  /** Upload an image; `onProgress` hears the share sent so far (0–1). XHR, because fetch can't report upload progress. */
  uploadImage(blob: Blob, onProgress?: (fraction: number) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/images');
      xhr.setRequestHeader('content-type', blob.type || 'application/octet-stream');
      if (session.invite) xhr.setRequestHeader('x-invite', session.invite);
      if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(`Upload failed (${xhr.status})`));
        try { resolve((JSON.parse(xhr.responseText) as { id: string }).id); } catch (err) { reject(err); }
      };
      xhr.onerror = () => reject(new Error('Upload failed'));
      xhr.send(blob);
    });
  },
};
export interface Invite {
  token: string;
  access: InviteAccess;
  account?: { name: string; id: string } | null;
  role: 'editor' | 'viewer';
  label: string;
  created: string;
  /** who last used it and when they were last here */
  seen?: { name: string; at: string };
  /** the email it was addressed to, and whether that matched an account (it then shows in their boards) */
  email?: string;
  forAccount?: boolean;
  /** connected through this link right now */
  online?: (LivePerson & { id: string; otherIds?: string[] })[];
  /** Distinct past visitors who are currently offline. */
  recent?: { name: string; at: string }[];
}

// Scratch images are scoped to this document, including images referenced by undo history.
const localImages = new Map<string, { blob: Blob; url: string; uploaded?: string }>();

export async function addBoardImage(blob: Blob, progress?: (fraction: number) => void): Promise<string> {
  if (!session.scratch) return api.uploadImage(blob, progress);
  const id = 'scratch:' + crypto.getRandomValues(new Uint32Array(4)).join('-');
  localImages.set(id, { blob, url: URL.createObjectURL(blob) });
  return id;
}

export const missingScratchImage = (id: string) => typeof id === 'string' && id.startsWith('scratch:') && !localImages.has(id);

export function imageUrl(id: string, size?: 256 | 1024) {
  const image = localImages.get(id);
  if (image) return image.url;
  const q = new URLSearchParams();
  if (session.boardId) q.set('board', session.boardId);
  if (session.invite) q.set('invite', session.invite);
  if (size) q.set('size', String(size));
  return `/api/images/${encodeURIComponent(id)}${q.size ? '?' + q : ''}`;
}

export async function saveScratchBoard(name: string) {
  const items = structuredClone(S.items);
  for (const item of items) {
    if (item.type !== 'image') continue;
    const image = localImages.get(item.blob);
    if (!image) continue; // A picture copied from a regular board already has a server id.
    image.uploaded ??= await api.uploadImage(image.blob);
    item.blob = image.uploaded;
  }
  return api.createBoard(name, items);
}

// ---------------------------------------------------------------- item sync

// Item "keys" detect changes cheaply: pen-point arrays are compared by identity.
const arrIds = new WeakMap<object, number>();
let nextArr = 1;
export function itemKey(it: Item): string {
  return JSON.stringify(it, (k, v) => {
    if ((k === 'points' || k === 'outline') && Array.isArray(v)) {
      let n = arrIds.get(v);
      if (!n) { n = nextArr++; arrIds.set(v, n); }
      return `#${n}`;
    }
    return v;
  });
}

/** State the server has (plus what we've already sent). */
const known = new Map<string, string>();
// Stroke keys use array identity. Keep the immutable point arrays by reference
// so a reconnect can compare them by value without serializing ink on each move.
const knownStrokes = new Map<string, StrokeItem>();
function remember(id: string, item?: Item) {
  if (item?.type === 'stroke') knownStrokes.set(id, { ...item });
  else knownStrokes.delete(id);
  if (item) known.set(id, itemKey(item));
  else known.delete(id);
}
let knownOrder: string[] = [];
const measuredItems = new Map<string, string>();

export function noteMeasurement(it: Item, before: string) {
  if (known.get(it.id) === before || measuredItems.get(it.id) === before) {
    measuredItems.set(it.id, itemKey(it));
  }
}
/** Prior item keys for each unacknowledged write, in send order. */
const pending = new Map<string, Map<number, string | StrokeItem | undefined>>();
function trackWrite(id: string, seq: number) {
  let writes = pending.get(id);
  if (!writes) {
    writes = new Map();
    pending.set(id, writes);
  }
  writes.set(seq, knownStrokes.get(id) ?? known.get(id));
}
let pendingOrder = 0;
let seq = 0;
let ws: WebSocket | null = null;
let flushTimer = 0;
let firstWelcome = true;

const setKnown = (items: Item[]) => {
  measuredItems.clear();
  known.clear();
  knownStrokes.clear();
  for (const item of items) remember(item.id, item);
  knownOrder = items.map((i) => i.id);
};

/** Diff local state against what the server knows; ship the changes. */
export function collect() {
  clearTimeout(flushTimer);
  flushTimer = 0;
  if (!session.boardId && !session.draft) return;
  const ops = diffItems(known, knownOrder, S.items, itemKey);
  if (!ops.length) return;
  noteLocalChange(ops.flatMap((o) => (o.k === 'put' ? [o.item.id] : o.k === 'del' ? [o.id] : [])), ops.some((o) => o.k === 'order'));
  if (session.scratch) {
    // Advance the diff baseline for undo and redo without creating a board or sending ops.
    setKnown(S.items);
    return;
  }
  emit('local-change');
  if (!ws || ws.readyState !== WebSocket.OPEN || session.status !== 'live' || !canEdit()) return; // kept pending until we reconnect
  const s = ++seq;
  for (const o of ops) {
    if (o.k !== 'order') trackWrite(o.k === 'put' ? o.item.id : o.id, s);
    if (o.k === 'put') {
      remember(o.item.id, o.item);
      if (measuredItems.get(o.item.id) === known.get(o.item.id)) o.measured = true;
      measuredItems.delete(o.item.id);
    }
    else if (o.k === 'del') { measuredItems.delete(o.id); remember(o.id); }
    else { knownOrder = o.ids; pendingOrder = s; }
  }
  sendMsg({ t: 'ops', ops, seq: s });
}
setCollector(collect);
setSyncScheduler(() => { flushTimer ||= window.setTimeout(collect, 40); });

function applyRemoteOps(ops: Op[]) {
  collect(); // our unsent edits go out first, so they are pending and win where they should
  const fresh = ops.filter((o) => (o.k === 'order' ? !pendingOrder : !pending.has(o.k === 'put' ? o.item.id : o.id)));
  if (!fresh.length) return;
  S.items = applyOps(S.items, fresh);
  for (const o of fresh) {
    if (o.k === 'put') remember(o.item.id, o.item);
    else if (o.k === 'del') remember(o.id);
  }
  if (fresh.some((o) => o.k === 'order') || fresh.some((o) => o.k === 'put')) knownOrder = S.items.map((i) => i.id);
  pruneSelection();
  requestRender();
}

function onAck(s: number) {
  for (const [id, writes] of pending) {
    for (const seq of writes.keys()) {
      if (seq > s) break;
      writes.delete(seq);
    }
    if (!writes.size) pending.delete(id);
  }
  if (pendingOrder && pendingOrder <= s) pendingOrder = 0;
}

// A stalled socket may have lost the write or just its acknowledgement.
// Retry only against a version we actually edited, preserving newer remote edits.
function rebasePending(items: Item[]) {
  if (pending.size) {
    const snapshot = new Map(items.map(it => [it.id, it]));
    for (const [id, writes] of pending) {
      const item = snapshot.get(id);
      const key = JSON.stringify(item);
      const edited = [...writes.values()].some(before =>
        (typeof before === 'object' ? JSON.stringify(before) : before) === key);
      if (edited) remember(id, item);
    }
  }
  if (pendingOrder) knownOrder = items.map(it => it.id);
}

// ---------------------------------------------------------------- socket

function sendMsg(m: ClientMsg) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
}

let retry = 0;
let retryTimer = 0;

// An open WebSocket can outlive a network change. Keep the normal push path
// instant, then periodically verify the roster over that same connection.
let voiceCheck: (() => void) | undefined;
let localVoice = false; // the connection can stall before our own join is echoed
export function requestVoiceSync() { voiceCheck?.(); }

function syncCallers(callers: PeerInfo[]) {
  const live = new Set(callers.map(p => p.id));
  let changed = false;
  for (const peer of session.peers.values()) {
    if (!peer.voice || live.has(peer.id)) continue;
    delete peer.voice;
    delete peer.muted;
    changed = true;
    emit('voice-membership', false);
  }
  for (const caller of callers) {
    const peer = session.peers.get(caller.id);
    if (peer?.voice && peer.muted === caller.muted) continue;
    if (!peer?.voice) emit('voice-membership', true);
    session.peers.set(caller.id, peer ? { ...peer, voice: true, muted: caller.muted } : caller);
    changed = true;
  }
  if (changed) emit('peers');
}

// Rejoin with the browser's current identity, including after a login in another tab.
let connectedAccount: string | undefined;
events.addEventListener('account', () => {
  if (ws && account.user?.id !== connectedAccount) ws.close(4001, 'account-changed');
});

function requestAccessAgain() {
  if (pending.size || pendingOrder || diffItems(known, knownOrder, S.items, itemKey).length) {
    emit('fatal', 'Access changed. Some edits may not have synced.');
    return;
  }
  location.reload();
}

function connect() {
  if (!session.boardId) return;
  connectedAccount = account.user?.id;
  const q = new URLSearchParams({ board: session.boardId, name: session.profile.name || defaultName(), color: session.profile.color });
  if (session.invite) q.set('invite', session.invite);
  const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?${q}`);
  ws = sock;
  session.status = 'connecting';
  emit('status');

  let timer = 0;
  let checking = false;
  function scheduleCheck() {
    clearTimeout(timer);
    checking = false;
    timer = window.setTimeout(check, 10_000);
  }
  function check() {
    if (ws !== sock || sock.readyState !== WebSocket.OPEN || checking) return;
    if (document.hidden && !localVoice) return;
    clearTimeout(timer);
    checking = true;
    sendMsg({ t: 'voice-sync' });
    const sent = Date.now();
    timer = window.setTimeout(() => {
      if (ws !== sock || sock.readyState !== WebSocket.OPEN) return;
      // A sleeping tab may have suspended both timers and message delivery.
      if ((document.hidden && !localVoice) || Date.now() - sent > 10_000) {
        checking = false;
        return check();
      }
      // Don't wait for a close handshake on a connection that can't answer.
      sock.close();
      disconnected({ code: 4000, reason: 'unresponsive' });
    }, 5_000);
  }
  sock.addEventListener('close', () => clearTimeout(timer));
  sock.onmessage = (ev) => {
    if (ws !== sock) return;
    let m: ServerMsg;
    try { m = JSON.parse(String(ev.data)); } catch { return; }
    // Older servers only send membership changes and won't answer probes.
    if (m.t === 'welcome' && m.voiceSync) {
      voiceCheck = check;
      scheduleCheck();
    }
    if (m.t === 'voice-sync') {
      scheduleCheck();
      syncCallers(m.callers);
      return;
    }
    handle(m);
  };
  sock.onclose = disconnected;
  function disconnected(ev: Pick<CloseEvent, 'code' | 'reason'>) {
    if (ws !== sock) return;
    voiceCheck = undefined;
    ws = null;
    session.status = 'offline';
    session.peers.clear();
    session.presenter = null;
    emit('status');
    emit('peers');
    requestRender();
    if (ev.code === 4410) return boardArchived();
    if (ev.code === 4403 && ev.reason === 'access-required') return requestAccessAgain();
    if (ev.code === 4403 || ev.code === 4404) {
      emit('fatal', ev.code === 4404 ? 'This board doesn’t exist any more.' : (ev.reason === 'revoked' ? 'Your invite was revoked.' : 'You were removed from this board.'));
      return;
    }
    // Browsers hide the HTTP status of a rejected upgrade. A restart or PIN
    // rotation while disconnected can require fresh authorization before retrying.
    if (ev.code === 1006 && session.invite && session.boardId) {
      const board = session.boardId;
      void api.me(board).catch(error => {
        if (error instanceof InviteGateError && session.boardId === board && !ws) {
          clearTimeout(retryTimer);
          requestAccessAgain();
        }
      });
    }
    retryTimer = window.setTimeout(connect, Math.min(10_000, 500 * 2 ** retry++));
  }
}

function boardArchived() {
  if (session.invite) emit('fatal', 'This board was archived.');
  else emit('archived', session.boardId);
}

function handle(m: ServerMsg) {
  switch (m.t) {
    case 'welcome': {
      retry = 0;
      session.status = 'live';
      session.you = m.you;
      session.role = m.you.role;
      session.boardName = m.board.name;
      session.views = m.board.views ?? [];
      session.itemCredits = new Map(Object.entries(m.board.itemCredits ?? {}));
      session.collaborative = !!m.board.collaborative;
      session.peers = new Map(m.peers.map((p) => [p.id, p]));
      session.presenter = m.presenter;
      session.settings = { ...DEFAULT_SETTINGS, ...m.settings };
      session.browser = m.browser ?? null;
      if (firstWelcome) {
        S.items = m.board.items;
        setKnown(m.board.items);
      } else {
        // Reconnected: replay whatever we changed while offline on top of the server state.
        rebasePending(m.board.items);
        const local = diffItems(known, knownOrder, S.items, itemKey);
        setKnown(m.board.items);
        S.items = applyOps(m.board.items, canEdit() ? local : []);
      }
      pending.clear();
      pendingOrder = 0;
      pruneSelection();
      const first = firstWelcome;
      firstWelcome = false;
      if (session.profile.picture) announceProfile();
      emit('welcome', first);
      if (m.agentPendingUntil !== undefined) emit('agent-pending', m.agentPendingUntil);
      emit('status');
      emit('peers');
      emit('browser');
      requestRender();
      collect();
      sendPresence(true);
      return;
    }
    case 'ops':
      applyRemoteOps(m.ops);
      emit('remote-ops', m.from);
      if (m.agent) emit('agent-cursor', m.agent);
      return;
    case 'agentChange': emit('agent-pending', m.pendingUntil); emit('agent-change', m.proposal); return;
    case 'itemCredits':
      for (const [id, credit] of m.changes) {
        if (credit) session.itemCredits.set(id, credit);
        else session.itemCredits.delete(id);
      }
      session.collaborative = m.collaborative;
      requestRender();
      return;
    case 'ack': onAck(m.seq); return;
    case 'meta': session.boardName = m.name; emit('meta'); return;
    case 'deleted': return boardArchived();
    case 'join': session.peers.set(m.peer.id, m.peer); emit('peers'); emit('join', m.peer); requestRender(); return;
    case 'leave': {
      const peer = session.peers.get(m.id);
      session.peers.delete(m.id);
      if (session.presenter === m.id) session.presenter = null;
      if (peer?.voice) emit('voice-membership', false);
      emit('peers');
      emit('presenter');
      if (peer) emit('leave', peer);
      requestRender();
      return;
    }
    case 'peer': {
      if (m.peer.id === session.you?.id) { session.you = m.peer; emit('peers'); return; }
      const prev = session.peers.get(m.peer.id);
      session.peers.set(m.peer.id, { ...m.peer, p: prev?.p });
      if (!!prev?.voice !== !!m.peer.voice) emit('voice-membership', !!m.peer.voice);
      emit('peers');
      return;
    }
    case 'presence': {
      const peer = session.peers.get(m.id);
      if (peer) { peer.p = { ...peer.p, ...m.p }; emit('presence', m.id); }
      return;
    }
    case 'presenter': session.presenter = m.id; emit('presenter'); return;
    case 'ink': emit('ink', { from: m.from, ink: m.ink }); return;
    case 'view': applyView(m); emit('views'); return;
    case 'views': session.views = m.views; emit('views'); return;
    case 'settings': session.settings = { ...DEFAULT_SETTINGS, ...m.s }; emit('settings'); requestRender(); return;
    case 'role': {
      const was = session.role;
      session.role = m.role;
      if (session.you) session.you.role = m.role;
      emit('role', was);
      return;
    }
    case 'error': emit('notice', m.msg); return;
    case 'tab-rtc': emit('tab-rtc', m); return;
    case 'rtc': emit('rtc', { from: m.from, data: m.data }); return;
    case 'browser': session.browser = m.s; emit('browser'); return;
    case 'bev': emit('bev', { n: m.n, e: m.e }); return;
    case 'muted': emit('muted', m.by); return;
  }
}

function resetBoardState() {
  clearTimeout(retryTimer);
  if (ws) { const old = ws; ws = null; old.close(); }
  session.itemCredits.clear();
  session.collaborative = false;
  session.peers.clear();
  session.presenter = null;
  session.browser = null;
  emit('browser');
  firstWelcome = true;
  retry = 0;
  setKnown([]);
  pending.clear();
  pendingOrder = 0;
  S.items = [];
  S.selected.clear();
  S.editing = null;
  resetHistory();
  requestRender();
}

/**
 * A blank board that lives only in this tab. Nothing is created on the server for a mere visit,
 * so nobody lands on (or leaves behind) a board until they actually put something on it.
 */
export function startDraft(scratch = false) {
  resetBoardState();
  session.scratch = scratch;
  session.boardId = null;
  session.draft = true;
  session.boardName = scratch ? 'Scratch board' : 'Untitled board';
  session.views = [];
  session.role = 'owner';
  session.you = null;
  session.settings = { ...DEFAULT_SETTINGS };
  session.status = 'draft';
  emit('welcome', true);
  emit('status');
  emit('peers');
}

/** The draft now has a real board on the server: connect and upload what's been drawn so far. */
export function adoptDraft(id: string) {
  session.boardId = id;
  session.draft = false;
  // Treat it like a reconnect: the (empty) server board gets our local edits replayed on top.
  firstWelcome = false;
  retry = 0;
  connect();
}

/** Switch to a board (closes any previous connection). */
export function joinBoard(id: string) {
  clearTimeout(retryTimer);
  if (ws) { const old = ws; ws = null; old.close(); }
  session.draft = false;
  session.boardId = id;
  session.views = [];
  session.itemCredits.clear();
  session.collaborative = false;
  session.peers.clear();
  session.presenter = null;
  session.browser = null;
  emit('browser');
  firstWelcome = true;
  retry = 0;
  setKnown([]);
  pending.clear();
  pendingOrder = 0;
  S.items = [];
  S.selected.clear();
  S.editing = null;
  resetHistory();
  requestRender();
  connect();
}

export function leaveBoard() {
  emit('board-leaving');
  collect();
  clearTimeout(retryTimer);
  if (ws) { const old = ws; ws = null; old.close(); }
}

// ---------------------------------------------------------------- presence & collaboration

let lastPresence = '';
let presenceTimer = 0;
const outgoing: Presence = {};

/** Merge a presence update and send it (throttled ~20/s). */
export function setPresence(p: Presence) {
  Object.assign(outgoing, p);
  if (!presenceTimer) presenceTimer = window.setTimeout(() => sendPresence(false), 50);
}
function sendPresence(force: boolean) {
  clearTimeout(presenceTimer);
  presenceTimer = 0;
  const s = JSON.stringify(outgoing);
  if (!force && s === lastPresence) return;
  lastPresence = s;
  sendMsg({ t: 'presence', p: outgoing });
}

export const present = (on: boolean) => sendMsg({ t: 'present', on });
export function sendVoice(on: boolean, muted: boolean) {
  localVoice = on;
  sendMsg({ t: 'voice', on, muted });
  requestVoiceSync();
}
export const sendTabSignal = (to: string, signal: TabSignal) => sendMsg({ t: 'tab-rtc', to, ...signal });
export const sendRtc = (to: string, data: RtcSignal) => sendMsg({ t: 'rtc', to, data });
export const sendInk = (ink: Ink) => sendMsg({ t: 'ink', ink });
export const browserDo = (action: BrowserAction) => sendMsg({ t: 'browser', do: action });
export const sendBrowserEvent = (n: number, e: BrowserEvent) => sendMsg({ t: 'bev', n, e });

function applyView(m: { put?: BoardView; del?: string }) {
  if (m.put) {
    const i = session.views.findIndex((v) => v.id === m.put!.id);
    if (i >= 0) session.views[i] = m.put;
    else session.views.push(m.put);
  } else if (m.del) {
    session.views = session.views.filter((v) => v.id !== m.del);
  }
}

/** Add, change or delete a view: applied here at once, then shared with everyone on the board. */
export function changeView(m: { put?: BoardView; del?: string }) {
  applyView(m);
  sendMsg({ t: 'view', ...m });
  emit('views');
}
export const muteUser = (id: string) => sendMsg({ t: 'mute', id });
export const updateSettings = (s: Partial<BoardSettings>) => sendMsg({ t: 'settings', s });
export const kick = (id: string) => sendMsg({ t: 'kick', id });

/** Peer currently editing this item, if any. */
export function editorOf(id: string): PeerInfo | undefined {
  for (const p of session.peers.values()) if (p.p?.editing === id) return p;
  return undefined;
}
export const hasItem = (id: string) => !!getItem(id);
