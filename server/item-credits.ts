import { isDeepStrictEqual } from 'node:util';
import type { Contributor, ItemCredit, CreditChange, Op } from '../src/protocol.ts';
import type { Item } from '../src/types.ts';
import type { Board } from './store.ts';

// The renderer measures text and notes. A browser measuring another person's item isn't an edit.
function sameContent(before: Item, after: Item, measured: boolean) {
  if (measured && before.type === 'text' && after.type === 'text') {
    return isDeepStrictEqual({ ...before, w: after.w, h: after.h }, after);
  }
  if (measured && before.type === 'note' && after.type === 'note') {
    return isDeepStrictEqual({ ...before, h: after.h }, after);
  }
  return isDeepStrictEqual(before, after);
}

export function setCredit(board: Board, id: string, credit: ItemCredit | null) {
  if (credit) {
    board.itemCredits ??= {};
    // Item IDs may coincide with Object.prototype properties.
    Object.defineProperty(board.itemCredits, id, { value: credit, configurable: true, enumerable: true, writable: true });
  } else if (board.itemCredits) delete board.itemCredits[id];
}

export function getCredit(board: Board, id: string) {
  return board.itemCredits && Object.hasOwn(board.itemCredits, id) ? board.itemCredits[id] : undefined;
}

/** Record accepted content changes using the sender's current screen name and cursor colour. */
export function creditEdits(board: Board, previous: Item[], ops: Op[], actor: Contributor, removed?: Map<string, ItemCredit>) {
  const items = new Map(previous.map(it => [it.id, it]));
  const changes: CreditChange[] = [];
  for (const op of ops) {
    if (op.k === 'order') continue;
    if (op.k === 'del') {
      items.delete(op.id);
      const credit = getCredit(board, op.id);
      if (!credit) continue;
      // A live undo can restore the original creator when it restores the same item ID.
      if (removed) {
        removed.set(op.id, credit);
        if (removed.size > 200) removed.delete(removed.keys().next().value!);
      }
      setCredit(board, op.id, null);
      changes.push([op.id, null]);
      continue;
    }
    const item = op.item;
    const before = items.get(item.id);
    items.set(item.id, item);
    if (before && sameContent(before, item, op.measured === true)) continue;
    const credit = getCredit(board, item.id) ?? removed?.get(item.id);
    removed?.delete(item.id);
    const updated: ItemCredit = before || credit ? { ...credit, edited: actor } : { added: actor };
    setCredit(board, item.id, updated);
    changes.push([item.id, updated]);
  }
  return changes;
}
