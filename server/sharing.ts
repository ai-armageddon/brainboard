// Per-board sharing: invite links (with roles) and live-session settings.
import { promises as fs, mkdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FriendBoard } from '../src/protocol.ts';
import type { LinkPreview } from '../src/link-preview.ts';
import { DATA_DIR, boardExists, emptyDraft, isValidId, readBoard, withBoardWrite } from './store.ts';
import { clearAgentKeys } from './agent-keys.ts';
import { forgetChanges } from './agent-changes.ts';
import { DEFAULT_SETTINGS, DOT_STYLES, type BoardSettings } from '../src/protocol.ts';

export type InviteRole = 'editor' | 'viewer';
export interface Invite {
  token: string;
  role: InviteRole;
  /** Private to the owner. A label describes the link, never the person opening it. */
  label: string;
  /** the inviter's screen name, shown on the join screen */
  from?: string;
  /** who last used the link and when they were last here (for the owner's People list) */
  seen?: { name: string; at: string };
  /** the email the owner addressed it to, if any */
  email?: string;
  /** the account that email belonged to when the invite was made: only that account sees it in "Shared with you" */
  userId?: string;
  /** One visit record per browser or account. Older records did not store a screen name. */
  members?: { key: string; at: string; name?: string }[];
  created: string;
}
export interface Sharing {
  /** "user:<id>" or "anon:<id>"; missing for boards that belong to this machine (older boards, MCP-made boards) */
  owner?: string;
  publicInvite?: Invite;
  /** Explicitly discoverable by everyone. A profile link alone is never listed. */
  listed?: boolean;
  /** Owner-only settings. Never broadcast these or the photo through room settings. */
  preview?: LinkPreview;
  previewAuthor?: { name: string; picture?: string };
  invites: Invite[];
  settings: BoardSettings;
}

const DIR = path.join(DATA_DIR, 'sharing');
const cache = new Map<string, Sharing>();

const file = (boardId: string) => {
  if (!isValidId(boardId)) throw new Error('Invalid board id');
  return path.join(DIR, `${boardId}.json`);
};

export async function getSharing(boardId: string): Promise<Sharing> {
  const hit = cache.get(boardId);
  if (hit) return hit;
  let s: Sharing = { invites: [], settings: { ...DEFAULT_SETTINGS } };
  try {
    const raw = JSON.parse(await fs.readFile(file(boardId), 'utf8')) as Partial<Sharing>;
    s = {
      owner: raw.owner, publicInvite: raw.publicInvite, listed: raw.listed === true,
      preview: raw.preview, previewAuthor: raw.previewAuthor,
      invites: raw.invites ?? [], settings: mergeSettings(DEFAULT_SETTINGS, raw.settings ?? {}),
    };
  } catch { /* none yet */ }
  const loaded = cache.get(boardId);
  if (loaded) return loaded;
  cache.set(boardId, s);
  return s;
}

const writes = new Map<string, Promise<void>>();
async function writeSharing(boardId: string, task: () => Promise<void>) {
  const write = (writes.get(boardId) ?? Promise.resolve()).catch(() => {}).then(task);
  writes.set(boardId, write);
  try { await write; } finally { if (writes.get(boardId) === write) writes.delete(boardId); }
}

function save(boardId: string, s: Sharing) {
  return writeSharing(boardId, async () => {
    if (cache.get(boardId) !== s) return; // permanently deleted while a write was waiting
    mkdirSync(DIR, { recursive: true });
    const tmp = `${file(boardId)}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(s, null, 2));
    await fs.rename(tmp, file(boardId));
  });
}

/** Keep permissions and ownership through archival, remove both on final deletion. */
export function removeSharing(boardId: string) {
  return writeSharing(boardId, async () => {
    await fs.rm(file(boardId), { force: true });
    cache.delete(boardId);
  });
}

export async function setLinkPreview(boardId: string, preview: LinkPreview, author: Sharing['previewAuthor']) {
  const s = await getSharing(boardId);
  s.preview = preview;
  s.previewAuthor = author;
  await save(boardId, s);
}

export async function setBoardPublic(boardId: string, enabled: boolean, listed?: boolean) {
  const s = await getSharing(boardId);
  if (enabled) {
    s.publicInvite ??= { token: crypto.randomBytes(18).toString('base64url'), role: 'viewer', label: 'Public board', created: new Date().toISOString() };
    if (listed !== undefined) s.listed = listed;
  } else {
    delete s.publicInvite;
    delete s.listed;
  }
  await save(boardId, s);
  return s.publicInvite?.token ?? null;
}

export async function getOwner(boardId: string): Promise<string | null> {
  return (await getSharing(boardId)).owner ?? null;
}

export async function setOwner(boardId: string, owner: string) {
  await withBoardWrite(boardId, async () => {
    const s = await getSharing(boardId);
    if (s.owner !== owner) {
      await clearAgentKeys(boardId);
      forgetChanges(boardId);
    }
    s.owner = owner;
    await save(boardId, s);
  });
}

/** Transfer ownership on sign-in, but only report saved boards in the account confirmation. */
export async function transferOwnership(from: string, to: string): Promise<number> {
  let files: string[] = [];
  try { files = await fs.readdir(DIR); } catch { return 0; }
  let n = 0;
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -5);
    if ((await getOwner(id)) !== from) continue;
    // Carry access across login even when a draft reconnects, without counting it as a save.
    await setOwner(id, to);
    const board = await readBoard(id).catch(() => null);
    if (!board || !emptyDraft(board)) n++;
  }
  return n;
}

const cleanPerson = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);

export async function createInvite(
  boardId: string, role: InviteRole, label: string, from = '', to: { email?: string; userId?: string } = {},
): Promise<Invite> {
  const s = await getSharing(boardId);
  const inv: Invite = {
    token: crypto.randomBytes(18).toString('base64url'),
    role,
    label: label.trim().slice(0, 60) || 'Invite link',
    ...(cleanPerson(from) ? { from: cleanPerson(from) } : {}),
    ...(to.email ? { email: to.email } : {}),
    ...(to.userId ? { userId: to.userId } : {}),
    created: new Date().toISOString(),
  };
  s.invites.push(inv);
  await save(boardId, s);
  return inv;
}

export async function updateInvite(boardId: string, token: string, patch: { role?: InviteRole; label?: string }) {
  const s = await getSharing(boardId);
  const inv = s.invites.find((i) => i.token === token);
  if (!inv) return null;
  if (patch.role === 'editor' || patch.role === 'viewer') inv.role = patch.role;
  if (typeof patch.label === 'string') inv.label = patch.label.trim().slice(0, 60) || inv.label;
  await save(boardId, s);
  return inv;
}

export async function revokeInvite(boardId: string, token: string) {
  const s = await getSharing(boardId);
  s.invites = s.invites.filter((i) => i.token !== token);
  await save(boardId, s);
}

/** A forwarded link can have many visitors, including people with the same screen name. */
export async function noteInviteUse(
  boardId: string, token: string, name: string, key: string | null, event: 'join' | 'profile' | 'leave',
) {
  const s = await getSharing(boardId);
  const inv = s.invites.find((i) => i.token === token);
  if (!inv) return;
  const at = new Date().toISOString();
  const screenName = cleanPerson(name) || 'Guest';
  inv.seen = { name: screenName, at };
  if (key) {
    inv.members ??= [];
    const m = inv.members.find((x) => x.key === key);
    if (m) {
      m.at = at;
      // Closing an older tab must not undo a rename from another tab.
      if (event !== 'leave') m.name = screenName;
    } else if (event === 'join') {
      // Never re-add an anonymous membership after it has been moved to a signed-in account.
      inv.members.push({ key, at, name: screenName });
    }
  }
  await save(boardId, s);
}

async function allSharing(): Promise<{ boardId: string; s: Sharing }[]> {
  let files: string[] = [];
  try { files = await fs.readdir(DIR); } catch { return []; }
  const out: { boardId: string; s: Sharing }[] = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const boardId = f.slice(0, -5);
    try { out.push({ boardId, s: await getSharing(boardId) }); } catch { /* skip bad ids */ }
  }
  return out;
}

/** Expose only the existing view-only link, never an editor's personal invite. */
export async function listedBoards() {
  const rows = [];
  for (const { boardId, s } of await allSharing()) {
    if (!s.listed || !s.publicInvite || !s.owner?.startsWith('user:')) continue;
    const board = await readBoard(boardId);
    if (board && s.listed && s.publicInvite?.role === 'viewer') {
      rows.push({ id: boardId, name: board.name, token: s.publicInvite.token, owner: s.owner });
    }
  }
  return rows;
}

export async function friendBoards(owner: string, keys: string[], userId: string): Promise<FriendBoard[]> {
  const boards: FriendBoard[] = [];
  for (const { boardId, s } of await allSharing()) {
    if (s.owner !== owner) continue;
    const shared = s.invites.filter(i => i.userId === userId || i.members?.some(m => keys.includes(m.key)));
    const invite = shared.find(i => i.role === 'editor') ?? shared[0] ?? s.publicInvite;
    if (!invite) continue;
    const board = await readBoard(boardId);
    if (board) boards.push({ id: boardId, name: board.name, token: invite.token, role: invite.role, shared: !!shared.length });
  }
  return boards.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Boards shared with this browser/account: invites it has joined, or ones addressed to its account.
 * Never includes boards it owns. One entry per board (the best role wins).
 */
export async function sharedWith(keys: string[], userId: string | null): Promise<{ boardId: string; invite: Invite; lastHere: string | null }[]> {
  const out = new Map<string, { boardId: string; invite: Invite; lastHere: string | null }>();
  for (const { boardId, s } of await allSharing()) {
    if (s.owner && keys.includes(s.owner)) continue;
    for (const inv of s.invites) {
      const mine = inv.members?.filter((m) => keys.includes(m.key)) ?? [];
      if (!mine.length && !(userId && inv.userId === userId)) continue;
      const lastHere = mine.map((m) => m.at).sort().pop() ?? null;
      const prev = out.get(boardId);
      if (!prev || (prev.invite.role === 'viewer' && inv.role === 'editor')) {
        out.set(boardId, { boardId, invite: inv, lastHere: lastHere ?? prev?.lastHere ?? null });
      }
    }
  }
  return [...out.values()];
}

/** An anonymous browser signed in: the boards it joined follow it into the account. */
export async function transferMemberships(from: string, to: string): Promise<void> {
  for (const { boardId, s } of await allSharing()) {
    let changed = false;
    for (const inv of s.invites) {
      const guest = inv.members?.find(m => m.key === from);
      if (!inv.members || !guest) continue;
      const account = inv.members.find(m => m.key === to);
      if (!account) guest.key = to;
      else {
        if (guest.at > account.at) Object.assign(account, { at: guest.at, name: guest.name ?? account.name });
        inv.members = inv.members.filter(m => m !== guest);
      }
      changed = true;
    }
    if (changed) await save(boardId, s);
  }
}

function mergeSettings(current: BoardSettings, patch: Partial<BoardSettings>): BoardSettings {
  const next = { ...current };
  for (const key of ['paused', 'viewerCursors', 'lockFollow', 'stage'] as const) {
    if (typeof patch[key] === 'boolean') next[key] = patch[key];
  }
  const policy = patch.contributorDots;
  if (policy === 'on' || policy === 'off' || policy === 'disabled') next.contributorDots = policy;
  if (patch.contributorDotStyle && DOT_STYLES.includes(patch.contributorDotStyle)) next.contributorDotStyle = patch.contributorDotStyle;
  return next;
}

export async function setSettings(boardId: string, patch: Partial<BoardSettings>): Promise<BoardSettings> {
  const s = await getSharing(boardId);
  s.settings = mergeSettings(s.settings, patch);
  await save(boardId, s);
  return s.settings;
}

export async function findInvite(boardId: string, token: string): Promise<Invite | null> {
  const s = await getSharing(boardId);
  const invite = s.publicInvite?.token === token ? s.publicInvite : s.invites.find(i => i.token === token);
  return invite && await boardExists(boardId) ? invite : null;
}

export async function inviteRole(boardId: string, token: string): Promise<InviteRole | null> {
  return (await findInvite(boardId, token))?.role ?? null;
}

/** Any board this invite token belongs to (used to authorise image reads). */
export async function tokenBoards(token: string): Promise<{ boardId: string; role: InviteRole }[]> {
  const out: { boardId: string; role: InviteRole }[] = [];
  let files: string[] = [];
  try { files = await fs.readdir(DIR); } catch { return out; }
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const id = f.slice(0, -5);
    const role = await inviteRole(id, token);
    if (role) out.push({ boardId: id, role });
  }
  return out;
}
