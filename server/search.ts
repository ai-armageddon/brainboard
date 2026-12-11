import type { BoardSearchHit } from '../src/protocol.ts';
import { matchElement } from '../src/element-search.ts';
import { owns, type Principal } from './auth.ts';
import { liveBoard } from './realtime.ts';
import type { Invite } from './sharing.ts';
import { listBoardIds, readBoard } from './store.ts';

export async function searchBoards(
  principal: Principal, invited: { boardId: string; invite: Invite }[], query: string, cancelled: () => boolean, localBoard: string | null = null,
): Promise<BoardSearchHit[]> {
  const needle = query.trim().toLowerCase().slice(0, 120);
  if (!needle) return [];
  const words = needle.split(/\s+/);
  const invites = new Map(invited.map(b => [b.boardId, b.invite.token]));
  const hits: { hit: BoardSearchHit; rank: number; updated: string }[] = [];
  for (const id of await listBoardIds()) {
    if (cancelled()) break;
    const token = invites.get(id);
    if (!token && !await owns(principal, id)) continue;
    const board = await liveBoard(id) ?? await readBoard(id);
    if (!board) continue;
    const hit: BoardSearchHit = { id, name: board.name, token };
    const title = board.name.toLowerCase();
    if (words.every(word => title.includes(word))) {
      const rank = title === needle ? 0 : title.includes(needle) ? 1 : 2;
      hits.push({ hit, rank, updated: board.updated });
    }
    if (id === localBoard) continue; // Its live elements are already in the client results.
    let matches = 0;
    for (const item of board.items) {
      const excerpt = matchElement(item, words);
      if (!excerpt) continue;
      hits.push({ hit: { ...hit, elementId: item.id, excerpt }, rank: 3, updated: board.updated });
      if (++matches === 30) break;
    }
  }
  return hits.sort((a, b) => a.rank - b.rank || b.updated.localeCompare(a.updated)).slice(0, 30).map(row => row.hit);
}
