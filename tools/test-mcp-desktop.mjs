// The launch conditions of desktop apps: no shell, no project folder and one board.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { call, fixture, newClient, note, read, root, success } from './mcp-fixture.mjs';

const timeout = { timeout: 30000 };
const run = promisify(execFile);
const names = async client => (await client.listTools()).tools.map(t => t.name).sort();
const viewer = ['list_boards', 'read_board', 'render_board', 'view_image'];
const editor = [...viewer, 'add_items', 'delete_items', 'update_items'].sort();

async function launch(t, env, entry = { command: process.execPath, args: [join(root, 'server/mcp.ts')] }) {
  const client = newClient();
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ ...entry, env: { PATH: '/usr/bin:/bin', ...env }, cwd: '/', stderr: 'ignore' }));
  return client;
}

test('a desktop connection reaches one board and its edits appear live', timeout, async t => {
  const f = await fixture(t, { local: true });
  const target = await f.create('Same name', [note('first', 'Ready')]);
  const other = await f.create('Same name', [note('private', 'Keep out')]);
  const before = await readFile(join(f.dir, 'boards', other.id + '.json'), 'utf8');
  const env = { BRAINBOARD_DIR: f.dir, BRAINBOARD_BOARD: target.id };

  const reading = await launch(t, env);
  assert.deepEqual(await names(reading), viewer);
  assert.equal((await read(reading)).id, target.id);
  const instructions = reading.getInstructions();
  assert.match(instructions, /exactly one board/);
  assert.doesNotMatch(instructions, /get_board_link|read_task/);

  const client = await launch(t, { ...env, BRAINBOARD_ACCESS: 'editor' });
  assert.deepEqual(await names(client), editor);
  const list = (await success(client, 'list_boards')).text;
  assert.ok(list.includes(target.id) && !list.includes(other.id));
  for (const board of [other.id, 'Same name', '']) {
    assert.equal((await call(client, 'read_board', { board })).isError, true);
    assert.equal((await call(client, 'add_items', { board, items: [{ type: 'note', text: 'No' }] })).isError, true);
  }
  const tab = await f.joinBoard(target.id);
  await success(client, 'add_items', { items: [{ type: 'box', text: 'From desktop', ref: 'new' }, { type: 'edge', from: 'first', to: 'new' }] });
  for (let i = 0; i < 100 && !tab.messages.some(m => m.t === 'ops'); i++) await new Promise(resolve => setTimeout(resolve, 50));
  const live = tab.messages.filter(m => m.t === 'ops').flatMap(m => m.ops);
  assert.ok(live.some(op => op.item?.text === 'From desktop'));
  assert.equal((await read(client)).items.length, 3);
  assert.equal(await readFile(join(f.dir, 'boards', other.id + '.json'), 'utf8'), before);
});

test('partial or invalid single-board settings never fall back to every board', timeout, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-desktop-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const env of [
    { BRAINBOARD_BOARD: '' }, { BRAINBOARD_BOARD: 'missing' }, { BRAINBOARD_BOARD: '../escape' },
    { BRAINBOARD_ACCESS: 'viewer' }, { BRAINBOARD_BOARD: 'missing', BRAINBOARD_ACCESS: 'owner' },
  ]) await assert.rejects(launch(t, { BRAINBOARD_DIR: dir, ...env }));
});

test('edits across a whole directory name their board', timeout, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-desktop-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = await launch(t, { BRAINBOARD_DIR: dir });
  await success(client, 'create_board', { name: 'Newest', items: [{ type: 'note', text: 'Keep' }] });
  const { id, items } = await read(client);
  for (const args of [{}, { board: '' }]) {
    assert.equal((await call(client, 'add_items', { ...args, items: [{ type: 'note', text: 'No' }] })).isError, true);
    assert.equal((await call(client, 'update_items', { ...args, updates: [{ id: items[0].id, text: 'No' }] })).isError, true);
    assert.equal((await call(client, 'delete_items', { ...args, item_ids: [items[0].id] })).isError, true);
    assert.equal((await call(client, 'add_image', { ...args, data_base64: 'iVBORw0KGgo=' })).isError, true);
  }
  assert.deepEqual((await read(client, id)).items, items);
});

test('the setup command asks for a board, then prints a config that launches', timeout, async t => {
  const f = await fixture(t, { local: true });
  const { id } = await f.create('Trial');
  const setup = (...args) => run(process.execPath, [join(root, 'tools/mcp-config.ts'), ...args], {
    cwd: tmpdir(), env: { ...process.env, BRAINBOARD_DIR: f.dir },
  });
  const listed = (await setup()).stdout;
  assert.ok(listed.includes(id) && listed.includes('-- --board') && !listed.includes('mcpServers'));
  await assert.rejects(setup('--board', 'Trial'), err => err.code === 1);
  const { stdout } = await setup('--board', id);
  const { mcpServers } = JSON.parse(stdout.slice(stdout.indexOf('\n{')));
  const [[name, { env, ...entry }], ...rest] = Object.entries(mcpServers);
  assert.equal(name, 'brainboard-' + id);
  assert.deepEqual(rest, []);
  assert.deepEqual(await names(await launch(t, env, entry)), viewer);
  for (const client of ['chatgpt-desktop', 'claude-code']) {
    assert.ok((await setup('--board', id, '--client', client, '--access', 'editor')).stdout.includes('BRAINBOARD_ACCESS'));
  }
});
