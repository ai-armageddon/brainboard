// Short-lived owner reviews. Keep only the items a tool touched, never a full-board
// rollback that could replace another person's work. Nothing is added to a board file.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AgentChange, AgentItemChange, AgentKey } from '../src/agent-types.ts';
import type { Item } from '../src/types.ts';
import type { CreditChange, Op } from '../src/protocol.ts';
import type { Board } from './store.ts';
import { arrowSymbol, kindName } from './agent.ts';
import { AgentError } from './agent-keys.ts';
import { getCredit } from './item-credits.ts';
import { validOp } from '../src/ops.ts';

interface Delta { id: string; before?: Item; after?: Item; index: number }
interface Record {
  board: string;
  info: AgentChange;
  delta: Delta[];
  credits: CreditChange[];
  bytes: number;
}

const changes = new Map<string, Record>();
const reviewTime = 15 * 60_000;
const undoTime = 30 * 60_000;
let cleanup: NodeJS.Timeout | undefined;

export function forgetChanges(board: string, pendingKey?: string) {
  for (const [id, r] of changes) {
    if (r.board === board && (!pendingKey || (r.info.status === 'pending' && r.info.keyId === pendingKey))) changes.delete(id);
  }
}

function prune() {
  for (const [id, r] of changes) if (r.info.expires <= Date.now()) changes.delete(id);
}

function scheduleExpiry() {
  clearTimeout(cleanup);
  if (!changes.size) return;
  const first = Math.min(...[...changes.values()].map(r => r.info.expires));
  cleanup = setTimeout(() => { prune(); scheduleExpiry(); }, Math.max(1, first - Date.now())).unref();
}

export function recentChanges(board: string) {
  prune();
  return [...changes.values()].filter(r => r.board === board).map(r => r.info).reverse();
}

export function agentPendingUntil(board: string) {
  let until = 0;
  for (const r of changes.values()) {
    if (r.board === board && r.info.status === 'pending') until = Math.max(until, r.info.expires);
  }
  return until;
}

function summarize({ id, before, after }: Delta): AgentItemChange {
  const item = (after ?? before)!;
  const properties: string[] = [];
  const label = (it?: Item) => it && ('text' in it ? it.text : it.type === 'edge' ? it.label : undefined);
  const property = (name: string, value: (it: Item) => string | undefined) => {
    const from = before && value(before), to = after && value(after);
    if (from !== to) properties.push(name + ' ' + [from, to].filter(v => v !== undefined).join(' → '));
  };
  if (before && after) property('Shape', kindName);
  property('Color', it => 'color' in it ? it.color : undefined);
  property('Position', it => it.type === 'edge' ? undefined : '(' + Math.round(it.x) + ', ' + Math.round(it.y) + ')');
  property('Size', it => it.type === 'edge' ? undefined : Math.round(it.w) + ' × ' + Math.round(it.h));
  property('Corners', it => it.type === 'image' ? Math.round((it.round ?? 0) * 100) + '%' : undefined);
  property('Connects', it => it.type === 'edge' ? `${it.from} ${arrowSymbol(it)} ${it.to}` : undefined);
  if (before && after && 'runs' in before && !isDeepStrictEqual(before.runs, 'runs' in after ? after.runs : undefined)) {
    properties.push('Text formatting changed');
  }
  return {
    id, kind: kindName(item), action: before && after ? 'Edit' : after ? 'Add' : 'Remove',
    before: label(before), after: label(before) !== label(after) ? label(after) : undefined, properties,
  };
}

function checkItem(item: Item) {
  if (!validOp({ k: 'put', item })) return false;
  if (item.type === 'edge') return true;
  if (item.type === 'stroke' && !item.points.every(Number.isFinite)) return false;
  return Math.abs(item.x) <= 1e7 && Math.abs(item.y) <= 1e7 &&
    item.w > 0 && item.w <= 100_000 && item.h > 0 && item.h <= 100_000;
}

/** Only automatic text measurements may advance a review's expected state. An
 * explicit human resize has to block a later approval or undo like any other edit. */
export function trackAgentMeasurements(board: Board, ops: Op[]) {
  if (!changes.size) return;
  const measured = new Map<string, Item>();
  for (const op of ops) if (op.k === 'put' && op.measured) measured.set(op.item.id, op.item);
  if (!measured.size) return;
  const current = new Map(board.items.map(item => [item.id, item]));
  for (const record of changes.values()) {
    if (record.board !== board.id) continue;
    for (const d of record.delta) {
      const target = measured.get(d.id);
      if (!target || (target.type !== 'note' && target.type !== 'text')) continue;
      const expected = record.info.status === 'pending' ? d.before : d.after;
      if (!expected || expected.type !== target.type || !isDeepStrictEqual(current.get(d.id), expected)) continue;
      const size = target.type === 'text' ? { w: target.w, h: target.h } : { h: target.h };
      if (isDeepStrictEqual({ ...expected, ...size }, target)) Object.assign(expected, size);
    }
  }
}

export type Commit = (ops: Op[], name: string, restore?: CreditChange[]) => void;
function commit(board: Board, record: Record, publish: Commit, undo = false) {
  const current = new Map(board.items.map(item => [item.id, item]));
  const ops: Op[] = [];
  const removed = new Set<string>();
  const order = board.items.map(item => item.id);
  let restoreOrder = false;
  const conflict = () => new AgentError(409, 'An affected item or connection changed. The board was left untouched.');
  for (const { id, before, after, index } of record.delta) {
    const expected = undo ? after : before;
    const target = undo ? before : after;
    if (!isDeepStrictEqual(current.get(id), expected)) throw conflict();
    if (target) {
      ops.push({ k: 'put', item: structuredClone(target) });
      current.set(id, target);
      if (undo && !expected) { order.splice(index, 0, id); restoreOrder = true; }
    } else {
      ops.push({ k: 'del', id });
      removed.add(id);
      current.delete(id);
    }
  }
  // Never leave an arrow orphaned, including one added after the agent's edit.
  for (const item of current.values()) {
    if (item.type === 'edge' && (removed.has(item.from) || removed.has(item.to))) throw conflict();
  }
  for (const op of ops) {
    if (op.k === 'put' && op.item.type === 'edge' && (!current.has(op.item.from) || !current.has(op.item.to))) throw conflict();
  }
  if (restoreOrder) ops.push({ k: 'order', ids: order });
  if (!undo) record.credits = record.delta.map(({ id }) => [id, getCredit(board, id) ?? null]);
  publish(ops, record.info.name, undo ? record.credits : undefined);
}

export function changeItems(board: Board, key: AgentKey, edit: (draft: Board) => void, publish: Commit) {
  if (key.role !== 'editor' && key.role !== 'suggest') throw new AgentError(403, 'This key can only view the board.');
  const draft = structuredClone(board);
  edit(draft);
  const next = new Map(draft.items.map(item => [item.id, item]));
  const delta: Delta[] = [];
  board.items.forEach((before, index) => {
    const after = next.get(before.id);
    if (!isDeepStrictEqual(before, after)) delta.push({ id: before.id, before, after, index });
    next.delete(before.id);
  });
  for (const [id, after] of next) delta.push({ id, after, index: -1 });
  if (!delta.length) throw new AgentError(409, 'No items would change.');
  if (delta.length > 200 || delta.some(d => d.after && !checkItem(d.after))) {
    throw new AgentError(400, 'Change fewer items or use smaller dimensions.');
  }
  prune();
  const pending = key.role === 'suggest';
  const at = Date.now();
  const info: AgentChange = {
    id: randomUUID(), name: key.name, keyId: key.id, status: pending ? 'pending' : 'applied', at,
    expires: pending ? Math.min(at + reviewTime, key.expires) : at + undoTime, details: delta.map(summarize),
  };
  const bytes = Buffer.byteLength(JSON.stringify([delta, info]));
  if (bytes > 512 * 1024) throw new AgentError(413, 'This edit is too large to review. Split it into smaller groups.');
  const all = [...changes.values()];
  const own = all.filter(r => r.board === board.id);
  if (pending && own.filter(r => r.info.status === 'pending').length >= 10) throw new AgentError(409, 'Wait for the owner to review pending changes.');
  if (all.length >= 500 || all.reduce((n, r) => n + r.bytes, bytes) > 24 * 1024 * 1024) {
    throw new AgentError(503, 'Agent history is full. Try again later.');
  }
  const record = { board: board.id, info, delta: structuredClone(delta), credits: [], bytes };
  if (!pending) commit(board, record, publish);
  changes.set(info.id, record);
  if (own.length >= 20) {
    const oldest = own.find(r => r.info.status === 'applied');
    if (oldest) changes.delete(oldest.info.id);
  }
  scheduleExpiry();
  return info;
}

export function reviewChange(board: Board, keys: AgentKey[], id: string, action: 'approve' | 'reject' | 'undo', publish: Commit) {
  prune();
  const r = changes.get(id);
  if (!r || r.board !== board.id || (action === 'undo') !== (r.info.status === 'applied')) {
    throw new AgentError(409, 'That change is no longer available.');
  }
  if (action === 'approve') {
    if (!keys.some(k => k.id === r.info.keyId && k.role === 'suggest' && k.expires > Date.now())) {
      throw new AgentError(409, 'This key is no longer active.');
    }
    commit(board, r, publish);
    r.info.status = 'applied';
    r.info.at = Date.now();
    r.info.expires = r.info.at + undoTime;
  } else {
    if (action === 'undo') commit(board, r, publish, true);
    changes.delete(id);
  }
}
