// Only new deletions enter Archives. Never expire existing backups or media in trash/.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import { ARCHIVE_DAYS } from '../src/protocol.ts';
import { owns, type Principal } from './auth.ts';
import { removeSharing } from './sharing.ts';
import { clearAgentKeys } from './agent-keys.ts';
import { forgetChanges } from './agent-changes.ts';
import {
  ARCHIVES_DIR, boardExists, boardPath, ensureDirs, isValidId, metaOf, moveBoardFile, NotFoundError, removePreviews, withBoardWrite, type Board,
} from './store.ts';

const retention = ARCHIVE_DAYS * 86_400_000;
interface Entry { id: string; file: string; at: number }

async function entries() {
  ensureDirs();
  const out: Entry[] = [];
  for (const file of await fs.readdir(ARCHIVES_DIR)) {
    const match = /^(.+)-(\d{13})\.json$/.exec(file);
    if (!match || !isValidId(match[1])) continue;
    out.push({ id: match[1], file: path.join(ARCHIVES_DIR, file), at: Number(match[2]) });
  }
  return out.sort((a, b) => b.at - a.at);
}

const unavailable = () => new NotFoundError('Archived board not found.');

async function metadata(entry: Entry) {
  const board: Board = JSON.parse(await fs.readFile(entry.file, 'utf8'));
  if (board.id !== entry.id) throw unavailable();
  return metaOf(board);
}

export async function listArchives(p: Principal) {
  const result = [];
  for (const entry of await entries()) {
    if (entry.at + retention <= Date.now() || !await owns(p, entry.id)) continue;
    const meta = await metadata(entry).catch(() => null); // e.g. restored in another tab
    if (meta) result.push({
      ...meta, archivedAt: new Date(entry.at).toISOString(), expiresAt: new Date(entry.at + retention).toISOString(),
    });
  }
  return result;
}

export async function archiveBoardFile(id: string) {
  await withBoardWrite(id, async () => {
    ensureDirs();
    if (!await boardExists(id)) throw new NotFoundError('Board not found.');
    // Restoring a board must never reactivate an agent's old credential.
    await clearAgentKeys(id);
    forgetChanges(id);
    await moveBoardFile(boardPath(id), path.join(ARCHIVES_DIR, `${id}-${Date.now()}.json`));
    await removePreviews(id);
  });
}

async function purge(entry: Entry) {
  await fs.unlink(entry.file);
  await removeSharing(entry.id);
}

export async function changeArchive(p: Principal, id: string, action: 'restore' | 'delete', archivedAt: string | null) {
  if (!isValidId(id)) throw unavailable();
  return withBoardWrite(id, async () => {
    const entry = (await entries()).find(e => e.id === id);
    if (!entry || entry.at + retention <= Date.now() || !await owns(p, id) || await boardExists(id)) throw unavailable();
    // A stale tab must not act on a newer copy after another tab restored and re-archived it.
    if (archivedAt !== null && entry.at !== Date.parse(archivedAt)) throw unavailable();
    if (action === 'delete') {
      await purge(entry);
      return { ok: true };
    }
    const meta = await metadata(entry);
    await moveBoardFile(entry.file, boardPath(id));
    return meta;
  });
}

async function expireArchives() {
  for (const entry of await entries()) {
    if (entry.at + retention > Date.now()) continue;
    await withBoardWrite(entry.id, async () => {
      if (!await boardExists(entry.id)) await purge(entry);
    });
  }
}

// Both the dev and production servers attach realtime and use this same store.
export function startArchiveCleanup(server: Server) {
  const clean = () => expireArchives().catch(err => console.error('[brainboard] archive cleanup failed', err));
  void clean();
  const timer = setInterval(clean, 3600_000);
  timer.unref();
  server.once('close', () => clearInterval(timer));
}
