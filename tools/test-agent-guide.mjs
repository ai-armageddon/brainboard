// Exercise the exact example readers see, on a disposable board with each key type.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, note, read, root, success } from './mcp-fixture.mjs';

test('the blog’s checkout diagram matches the board permissions demo', { timeout: 30_000 }, async t => {
  const article = await readFile(join(root, 'blog/mcp-and-agents-md/index.html'), 'utf8');
  const example = JSON.parse(article.match(/<pre><code>(\{[\s\S]*?\})<\/code><\/pre>/)[1]);
  const f = await fixture(t);
  const { id } = await f.create('Launch workshop', [
    note('one', 'Prototype'), note('two', 'Test with five shoppers'), note('three', 'Launch'),
  ]);
  const connect = async role => f.connect((await f.grant(id, role)).token);
  const viewer = await connect('viewer');
  assert.ok(!(await viewer.listTools()).tools.some(tool => tool.name === 'add_items'));
  const initial = (await read(viewer)).items;
  assert.equal(initial.length, 3);

  async function checkDiagram() {
    const board = await read(viewer);
    assert.deepEqual(board.items.slice(0, 3), initial);
    assert.equal(board.items.length, 10);
    const added = board.items.slice(3);
    const check = added.find(i => i.shape === 'decision');
    assert.ok(check);
    const branches = added.filter(i => i.type === 'edge' && i.from === check.id);
    assert.deepEqual(branches.map(e => [e.label, added.find(i => i.id === e.to)?.text]), [
      ['Yes', 'Launch'], ['No', 'Revise'],
    ]);
  }

  const act = (change, action) => f.api(f.owner, 'boards/' + id + '/agents/changes/' + change.id, 'POST', { action });
  const suggestion = await connect('suggest');
  await success(suggestion, 'add_items', example);
  const [proposal] = (await f.info(id)).changes;
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.details.length, 7);
  assert.deepEqual((await read(viewer)).items, initial);
  await act(proposal, 'reject');
  assert.deepEqual((await read(viewer)).items, initial);
  await success(suggestion, 'add_items', example);
  const [accepted] = (await f.info(id)).changes;
  await act(accepted, 'approve');
  await checkDiagram();
  await act(accepted, 'undo');
  assert.deepEqual((await read(viewer)).items, initial);

  await success(await connect('editor'), 'add_items', example);
  await checkDiagram();
  const [direct] = (await f.info(id)).changes;
  assert.equal(direct.status, 'applied');
  await act(direct, 'undo');
  assert.deepEqual((await read(viewer)).items, initial);
});
