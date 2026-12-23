// In-memory boards only. No MCP transport or persistent storage.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addItems, deleteItems, describeBoard, isEdge } from '../server/agent.ts';
import { changeItems, forgetChanges } from '../server/agent-changes.ts';
import { markdown } from '../server/export.ts';

function flow() {
  const board = { id: 'arrows', name: 'Review', rev: 0, updated: '', items: [] };
  addItems(board, [
    { type: 'box', ref: 'a', text: 'Draft' },
    { type: 'box', ref: 'b', text: 'Discuss' },
    { type: 'box', ref: 'c', text: 'Publish' },
    { type: 'edge', from: 'a', to: 'b', label: 'Revise' },
    { type: 'edge', from: 'b', to: 'c', color: 'blue' },
  ]);
  return board;
}

test('agent arrows default to red and respect explicit colors and direction', () => {
  const board = flow();
  const [first, second] = board.items.filter(isEdge);
  assert.equal(first.color, 'red');
  assert.equal(second.color, 'blue');
  const [reverse] = addItems(board, [{ type: 'edge', from: second.to, to: second.from }]);
  assert.notEqual(reverse.id, second.id);
});

test('a two-way connector is a single link in agent operations, outlines, Markdown and review', t => {
  const board = flow();
  const [edge] = board.items.filter(isEdge);
  edge.bothEnds = true;
  const [reverse] = addItems(board, [{ type: 'edge', from: edge.to, to: edge.from }]);
  assert.equal(reverse.id, edge.id);
  const outline = describeBoard(board);
  assert.ok(outline.includes(`[${edge.from}] "Draft" ↔ [${edge.to}] "Discuss"`));
  assert.match(outline, /  ↔ \(Revise\) "Discuss" \[\w+\]\n    → "Publish"/);
  assert.equal(markdown(board), '# Review\n\n## Flow\n\n- Draft\n  - ↔ *Revise:* Discuss\n    - Publish\n');

  const key = { id: 'test', role: 'suggest', name: 'Test', expires: Date.now() + 60000 };
  t.after(() => forgetChanges(board.id));
  const change = changeItems(board, key, draft => deleteItems(draft, [edge.id]), assert.fail);
  assert.ok(change.details[0].properties.includes(`Connects ${edge.from} ↔ ${edge.to}`));
});
