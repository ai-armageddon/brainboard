// Clients upload pixels before putting the image on the canvas. Only the uploader
// may use a pending image, including during creation of a new board or PDF import.
import { anonKey, ownerKeyOf, owns, ownsKey, userKey, type Principal } from './auth.ts';
import { liveBoard } from './realtime.ts';
import { findInvite, sharedWith, tokenBoards } from './sharing.ts';
import { findImage, isValidId, listBoardIds, readBoard } from './store.ts';

const uploads = new Map<string, { owner: string; until: number }>();

export function noteImageUpload(id: string, p: Principal) {
  const owner = ownerKeyOf(p);
  if (!owner) return;
  const now = Date.now();
  // Entries are ordered by creation, so we only have to scan the expired prefix.
  uploads.delete(id);
  for (const [key, upload] of uploads) {
    if (upload.until > now && uploads.size < 8192) break;
    uploads.delete(key);
  }
  uploads.set(id, { owner, until: now + 15 * 60_000 });
}

export function recentUpload(id: string, p: Principal) {
  const upload = uploads.get(id);
  return !!upload && upload.until > Date.now() && ownsKey(p, upload.owner);
}

async function boardImages(boardId: string, wanted: Set<string>) {
  const board = (await liveBoard(boardId)) ?? (await readBoard(boardId));
  if (!board) return;
  for (const item of board.items) if (item.type === 'image') wanted.delete(item.blob);
}

/** New image requests name the board. Older clients only supply a token or an owner cookie. */
export async function canReadImage(id: string, p: Principal, boardId: string | null, token: string | null) {
  if (!isValidId(id) || (boardId !== null && !isValidId(boardId))) return false;
  const wanted = new Set([id]);
  if (boardId) {
    if (token ? !await findInvite(boardId, token, p) : !await owns(p, boardId)) return false;
    if (recentUpload(id, p)) return true;
    await boardImages(boardId, wanted);
  } else if (token) {
    for (const match of await tokenBoards(token, p)) {
      if (recentUpload(id, p)) return true;
      await boardImages(match.boardId, wanted);
    }
  } else {
    if (recentUpload(id, p)) return true;
    for (const board of await listBoardIds()) {
      if (await owns(p, board)) await boardImages(board, wanted);
      if (!wanted.size) break;
    }
  }
  return !wanted.size;
}

/** Cross-board paste can reuse images the caller can already see. Check all
 * requested images together to avoid a directory scan per item on large pastes. */
export async function allowedImages(blobs: Set<string>, p: Principal) {
  const wanted = new Set<string>();
  const allowed = new Set<string>();
  for (const id of blobs) {
    if (typeof id !== 'string' || !isValidId(id)) continue;
    allowed.add(id);
    if (recentUpload(id, p)) continue;
    // Older files sometimes contain missing image placeholders.
    if (await findImage(id)) wanted.add(id);
  }
  if (!wanted.size) return allowed;
  const keys = [];
  if (p.user) keys.push(userKey(p.user.id));
  if (p.anonId) keys.push(anonKey(p.anonId));
  const shared = new Map((await sharedWith(keys, p.user?.id ?? null, p)).map(b => [b.boardId, b.invite.token]));
  for (const board of await listBoardIds()) {
    const token = shared.get(board);
    if (token ? await findInvite(board, token, p) : await owns(p, board)) await boardImages(board, wanted);
    if (!wanted.size) return allowed;
  }
  for (const id of wanted) allowed.delete(id);
  return allowed;
}

export async function canAttachImages(blobs: string[], p: Principal) {
  const unique = new Set(blobs);
  return (await allowedImages(unique, p)).size === unique.size;
}
