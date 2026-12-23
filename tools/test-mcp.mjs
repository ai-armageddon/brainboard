import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixture, root, newClient, call, success, read, note } from './mcp-fixture.mjs';

const png = image => {
  assert.equal(image.mimeType, 'image/png');
  assert.equal(Buffer.from(image.data, 'base64').toString('hex', 0, 8), '89504e470d0a1a0a');
};
const tools = async client => (await client.listTools()).tools.map(t => t.name).sort();
const common = ['list_boards', 'read_board', 'render_board', 'view_image'];
const edits = ['add_items', 'delete_items', 'update_items'];
const readers = [...common, 'read_task', 'get_board_link'].sort();
const editors = [...readers, ...edits, 'report_progress'].sort();
const local = [...common, ...edits, 'create_board', 'rename_board', 'add_image'].sort();
const timeout = { timeout: 30000 };

test('stdio works from the repository and a nested Codex working directory', timeout, async t => {
  const { mcpServers } = JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8'));
  const config = await readFile(join(root, '.codex/config.toml'), 'utf8');
  assert.match(config, /\[mcp_servers.brainboard\]/);
  for (const options of [mcpServers.brainboard, {
    command: JSON.parse(config.match(/^command = (.+)$/m)[1]),
    args: JSON.parse(config.match(/^args = (.+)$/m)[1]), cwd: join(root, 'src'),
  }]) {
    const dir = await mkdtemp(join(tmpdir(), 'brainboard-stdio-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const client = newClient();
    try {
      await client.connect(new StdioClientTransport({ ...options, env: { PATH: process.env.PATH, HOME: dir, BRAINBOARD_DIR: dir }, stderr: 'pipe' }));
      assert.deepEqual(await tools(client), local);
      const guide = await client.readResource({ uri: 'brainboard://guide' });
      assert.match(guide.contents[0].text, /Connect two nodes/);
      assert.match((await success(client, 'list_boards')).text, /No boards/);
      await success(client, 'create_board', { name: 'Local sketch' });
      const { id: board } = await read(client);
      await success(client, 'add_items', { board, items: [{ type: 'note', text: 'Review' }] });
      const { id } = (await read(client, board)).items[0];
      await success(client, 'update_items', { board, updates: [{ id, text: 'Done' }] });
      const image = await success(client, 'render_board', { board, show_ids: true, max_size: 320 });
      png(image);
      await success(client, 'add_image', { board, data_base64: image.data, mime_type: image.mimeType });
      const imageId = (await read(client, board)).items[1].id;
      png(await success(client, 'view_image', { board, image_id: imageId }));
      await success(client, 'delete_items', { board, item_ids: [imageId] });
      await success(client, 'rename_board', { board, name: 'Renamed' });
      const result = await read(client, board);
      assert.equal(result.items.length, 1);
      assert.equal(result.items[0].text, 'Done');
      assert.equal(result.name, 'Renamed');
    } finally { await client.close(); }
  }
});

for (const vite of [false, true]) test((vite ? 'Vite' : 'Hosted') + ' MCP speaks Streamable HTTP and isolates two boards', timeout, async t => {
  const f = await fixture(t, { vite, local: vite });
  const a = await f.create('Alpha', [note('one', 'Ready')]);
  const b = await f.create('Private');
  const viewer = await f.grant(a.id);
  const editor = await f.grant(b.id, 'editor');
  assert.equal(viewer.key.role, 'viewer');
  assert.equal((await f.info(a.id)).endpoint, f.origin + '/mcp');
  const [v, e] = await Promise.all([f.connect(viewer.token), f.connect(editor.token)]);
  assert.deepEqual(await tools(v), readers);
  assert.deepEqual(await tools(e), editors);
  assert.ok((await v.listResources()).resources.some(r => r.uri === 'brainboard://guide'));
  assert.match((await v.readResource({ uri: 'brainboard://guide' })).contents[0].text, /Views/);
  assert.equal((await read(v)).id, a.id);
  assert.equal((await success(v, 'get_board_link')).text, f.origin + '/#' + a.id);
  assert.equal((await success(v, 'get_board_link', { item_id: 'one' })).text, f.origin + '/?element=one#' + a.id);
  assert.equal((await call(e, 'get_board_link', { item_id: 'one' })).isError, true);
  assert.equal((await call(v, 'get_board_link', { view_id: 'unknown' })).isError, true);
  assert.equal((await read(e)).id, b.id);
  assert.doesNotMatch((await success(v, 'list_boards')).text, /Private/);
  assert.equal((await call(v, 'read_board', { board: b.id })).isError, true);
  assert.equal((await call(e, 'add_items', { board: a.id, items: [{ type: 'note' }] })).isError, true);
  assert.equal((await call(v, 'delete_items', { item_ids: ['one'] })).isError, true);
  assert.equal((await call(e, 'add_image', {})).isError, true);
  assert.equal((await call(e, 'create_board', { name: 'No' })).isError, true);
  await success(e, 'add_items', { items: [{ type: 'box', text: 'For review' }] });
  assert.equal((await read(e)).items[0].text, 'For review');
  assert.equal((await read(v)).items[0].text, 'Ready');
  png(await success(v, 'render_board', { show_ids: true, max_size: 300 }));
  assert.ok((await f.info(a.id)).keys[0].lastUsed);
  assert.ok(!f.logs().includes(viewer.token));
});

test('only owners manage keys and a human invite, cookie or URL never authenticates MCP', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Owner board');
  const path = 'boards/' + id + '/agents';
  const { token: invite } = await f.api(f.owner, 'boards/' + id + '/invites', 'POST', { role: 'editor' });
  for (const [route, method, data] of [[path, 'GET'], [path, 'POST', { name: 'No' }], [path + '/fake', 'DELETE']]) {
    assert.equal((await f.request(f.guest, route, method, data, { 'x-invite': invite })).status, 403);
  }
  for (const item of [{ name: 'A', role: 'owner' }, { name: 'B', days: -1 }, { name: '' }, { name: 'A', scope: '*' }]) {
    assert.equal((await f.request(f.owner, path, 'POST', item)).status, 400);
  }
  assert.equal((await f.request(f.owner, path, 'POST', { name: 'A' }, { origin: 'https://elsewhere.example' })).status, 403);
  const issued = await f.request(f.owner, path, 'POST', { name: 'Codex' });
  assert.equal(issued.status, 201);
  assert.equal(issued.headers.get('cache-control'), 'no-store');
  const { token, key } = await issued.json();
  assert.equal(key.expires - key.created, 7 * 86400_000);
  assert.ok(!('digest' in key));
  const stored = await readFile(join(f.dir, 'agent-keys', id + '.json'), 'utf8');
  assert.ok(!stored.includes(token) && !stored.includes(token.split('.')[1]));
  const [{ digest }] = JSON.parse(stored);
  assert.ok(digest);
  for (const d of [await f.info(id), await f.api(f.owner, 'boards/' + id + '/share')]) {
    assert.ok(!JSON.stringify(d).includes(token) && !JSON.stringify(d).includes(digest));
  }
  const bad = await f.rpc(null, { headers: { cookie: f.owner, 'x-invite': invite } });
  assert.equal(bad.status, 401);
  assert.match(bad.headers.get('www-authenticate'), /^Bearer/);
  assert.ok(!bad.headers.has('set-cookie'));
  assert.equal((await f.rpc(invite)).status, 401);
  for (const path of ['/mcp/connect', '/mcp/bb_retired_example']) {
    const retired = await fetch(f.origin + path);
    assert.equal(retired.status, 410);
    assert.equal(retired.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(!(await retired.text()).includes('bb_retired_example'));
  }
  assert.equal((await f.rpc('bb_retired_example')).status, 401);
  assert.equal((await f.rpc(token, { query: '?invite=invalid' })).status, 400);
  assert.equal((await f.rpc(null, { query: '?key=invalid' })).status, 400);
  assert.equal((await f.rpc(token, { headers: { origin: 'https://example.invalid' } })).status, 403);
  assert.equal((await f.rpc(token, { headers: { origin: 'null' } })).status, 403);
  assert.equal((await f.rpc(token, { headers: { origin: f.origin } })).status, 200);
  const get = await fetch(f.origin + '/mcp');
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  for (const [body, status] of [['[{}]', 400], ['{', 400], ['null', 400], ['a'.repeat(256 * 1024 + 1), 413]]) {
    assert.equal((await f.rpc(token, { body })).status, status);
  }
  assert.equal((await f.rpc(token, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await f.rpc(token, { headers: { accept: 'text/plain' } })).status, 406);
  assert.equal((await f.rpc(token)).status, 200);
  await f.api(f.owner, path + '/' + key.id, 'DELETE');
  assert.equal((await f.rpc(token)).status, 401);
  assert.equal((await f.info(id)).keys.length, 0);
  assert.ok(!f.logs().includes(token));
});

test('suggestions stay private until approval, edits persist and undo protects later work', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Design', [note('keep', 'Original')]);
  const board = 'boards/' + id;
  const pending = await f.grant(id, 'suggest', 'Draft helper');
  const direct = await f.grant(id, 'editor', 'Builder');
  const proposal = await f.connect(pending.token), editor = await f.connect(direct.token);
  const { token: invite } = await f.api(f.owner, board + '/invites', 'POST', { role: 'editor' });
  const host = await f.joinBoard(id);
  const peer = await f.joinBoard(id, f.guest, invite);
  const { text } = await success(proposal, 'add_items', {
    items: [{ type: 'note', ref: 'a', text: 'First' }, { type: 'box', ref: 'b', text: 'Second' }, { type: 'edge', from: 'a', to: 'b' }],
  });
  assert.match(text, /waiting for owner approval/);
  assert.equal((await read(editor)).items.length, 1);
  const [change] = (await f.info(id)).changes;
  assert.equal(change.details[0].after, 'First');
  assert.equal(change.status, 'pending');
  const path = change => board + '/agents/changes/' + change.id;
  const act = (change, action) => f.api(f.owner, path(change), 'POST', { action });
  assert.equal((await f.request(f.guest, path(change), 'POST', { action: 'approve' }, { 'x-invite': invite })).status, 403);
  assert.ok(host.messages.some(m => m.t === 'agentChange' && m.proposal));
  assert.ok(!peer.messages.some(m => m.t === 'agentChange' || m.t === 'ops'));
  const human = async item => {
    const ack = new Promise(resolve => {
      function listener(bytes) {
        if (JSON.parse(String(bytes)).t === 'ack') { host.ws.off('message', listener); resolve(); }
      }
      host.ws.on('message', listener);
    });
    host.send({ t: 'ops', seq: 3, ops: [{ k: 'put', item }] });
    await ack;
  };
  await human(note('other', 'Not part of the proposal'));
  await act(change, 'approve');
  const approved = await read(editor);
  assert.equal(approved.items.length, 5);
  assert.ok(peer.messages.some(m => m.t === 'ops' && m.from === 'agent'));
  assert.ok(!peer.messages.some(m => m.t === 'agentChange'));
  const saved = async () => JSON.parse(await readFile(join(f.dir, 'boards', id + '.json'), 'utf8'));
  const created = approved.items.find(i => i.text === 'First');
  assert.equal((await saved()).itemCredits[created.id].added.name, 'AI · Draft helper');
  await act(change, 'undo');
  assert.deepEqual((await saved()).items.map(i => i.id), ['keep', 'other']);
  assert.equal((await f.request(f.owner, path(change), 'POST', { action: 'undo' })).status, 409);
  await success(editor, 'update_items', { updates: [{ id: 'keep', text: 'Changed by agent' }] });
  const [edit] = (await f.info(id)).changes;
  assert.equal(edit.status, 'applied');
  await human(note('keep', 'New human version'));
  assert.equal((await f.request(f.owner, path(edit), 'POST', { action: 'undo' })).status, 409);
  assert.equal((await read(editor)).items[0].text, 'New human version');
  await success(proposal, 'delete_items', { item_ids: ['keep'] });
  const [deletion] = (await f.info(id)).changes;
  await human(note('keep', 'Later version'));
  assert.equal((await f.request(f.owner, path(deletion), 'POST', { action: 'approve' })).status, 409);
  await act(deletion, 'reject');
  await success(proposal, 'delete_items', { item_ids: ['keep'] });
  const [expire] = (await f.info(id)).changes;
  await f.api(f.owner, board + '/agents/' + pending.key.id, 'DELETE');
  assert.equal((await f.request(f.owner, path(expire), 'POST', { action: 'approve' })).status, 409);
  assert.equal((await f.rpc(pending.token)).status, 401);
  assert.equal((await read(editor)).items[0].text, 'Later version');
  await success(editor, 'delete_items', { item_ids: ['keep'] });
  assert.equal((await saved()).items.length, 1);
  const [remove] = (await f.info(id)).changes;
  await f.api(f.owner, board + '/agents/' + direct.key.id, 'DELETE');
  await act(remove, 'undo');
  assert.deepEqual((await saved()).items.map(i => i.id), ['keep', 'other']);
});

test('pausing, validation and concurrent writes apply to the live room', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Concurrent', [note('old', 'Existing')]);
  const host = await f.joinBoard(id);
  const editor = await f.connect((await f.grant(id, 'editor')).token);
  const suggest = await f.connect((await f.grant(id, 'suggest')).token);
  const pause = async paused => {
    const received = once(host.ws, 'message');
    host.send({ t: 'settings', s: { paused } });
    const [bytes] = await received;
    assert.equal(JSON.parse(String(bytes)).s.paused, paused);
  };
  await pause(true);
  for (const client of [editor, suggest]) {
    const out = await call(client, 'delete_items', { item_ids: ['old'] });
    assert.equal(out.isError, true);
    assert.match(out.content[0].text, /paused/);
  }
  await pause(false);
  for (const [name, args] of [
    ['update_items', { updates: [{ id: 'old', text: 'Must not stick' }, { id: 'absent', x: 1 }] }],
    ['add_items', { items: [{ type: 'text', text: 'Test' }, { type: 'edge', from: 'old', to: 'absent' }] }],
    ['add_items', { items: Array(101).fill({ type: 'note' }) }],
    ['add_items', { items: [{ type: 'box', w: -1 }] }],
    ['add_items', { items: [{ type: 'note', color: 'constructor' }] }],
    ['add_items', { items: [{ type: 'note', text: 'a'.repeat(16_385) }] }],
  ]) assert.equal((await call(editor, name, args)).isError, true);
  assert.deepEqual((await read(editor)).items, [note('old', 'Existing')]);
  await Promise.all(Array.from({ length: 6 }, (_, i) =>
    success(editor, 'add_items', { items: [{ type: 'note', text: 'Agent ' + i }] })));
  assert.equal(new Set((await read(editor)).items.map(i => i.text)).size, 7);
  assert.equal((await f.info(id)).changes.length, 6);
});

test('keys survive restarts, expire, and stay revoked after restoration and sign-in', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Lifecycle');
  const first = await f.grant(id);
  const valid = await f.grant(id, 'suggest');
  const path = join(f.dir, 'agent-keys', id + '.json');
  const keys = JSON.parse(await readFile(path, 'utf8'));
  keys[0].expires = Date.now() - 1;
  await writeFile(path, JSON.stringify(keys));
  await f.restart();
  assert.equal((await f.rpc(first.token)).status, 401);
  assert.equal((await f.rpc(valid.token)).status, 200);
  assert.equal((await f.info(id)).keys.length, 1);
  await f.api(f.owner, 'boards/' + id, 'DELETE');
  assert.equal((await f.rpc(valid.token)).status, 401);
  await f.api(f.owner, 'archives/' + id + '/restore', 'POST');
  assert.equal((await f.rpc(valid.token)).status, 401);
  assert.equal((await f.info(id)).keys.length, 0);
  const next = await f.grant(id);
  assert.equal((await f.rpc(next.token)).status, 200);
  await f.api(f.owner, 'auth/signup', 'POST', { name: 'Owner', email: 'owner@example.test', password: 'disposable-test-password' });
  assert.equal((await f.rpc(next.token)).status, 401);
});

test('each assignment and progress report is private to its owner and key, including on the same board', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Work board');
  const coding = await f.grant(id, 'suggest');
  const other = await f.grant(id, 'editor');
  const readOnly = await f.grant(id);
  const client = await f.connect(coding.token), neighbor = await f.connect(other.token), reader = await f.connect(readOnly.token);
  const route = 'boards/' + id + '/agents/' + coding.key.id + '/task';
  const first = { text: 'Review priorities for Friday', previous: null };
  assert.equal((await f.request(f.guest, route, 'PUT', first)).status, 403);
  await f.api(f.owner, route, 'PUT', first);
  const assigned = JSON.parse((await success(client, 'read_task')).text);
  assert.equal(assigned.text, first.text);
  assert.equal(assigned.status, 'assigned');
  const report = { id: assigned.id, status: 'working', note: 'Comparing options' };
  assert.equal((await call(neighbor, 'report_progress', report)).isError, true);
  assert.equal((await call(reader, 'report_progress', report)).isError, true);
  assert.equal((await success(neighbor, 'read_task')).text, 'No task assigned.');
  assert.doesNotMatch((await success(neighbor, 'read_board')).text, /Friday/);
  await success(client, 'report_progress', report);
  assert.equal((await f.info(id)).keys.find(k => k.id === coding.key.id).task.note, report.note);
  assert.equal((await f.request(f.owner, route, 'PUT', first)).status, 409);
  await f.api(f.owner, route, 'PUT', { previous: assigned.id, text: 'A different task' });
  assert.equal((await call(client, 'report_progress', report)).isError, true);
  const updated = JSON.parse((await success(client, 'read_task')).text);
  assert.equal(updated.status, 'assigned');
  assert.notEqual(updated.id, assigned.id);
  await f.api(f.owner, route, 'PUT', { previous: updated.id, text: '' });
  assert.equal((await success(client, 'read_task')).text, 'No task assigned.');
});

test('remote images come only from items on the granted board and expose no storage identifiers', timeout, async t => {
  const f = await fixture(t);
  const source = await f.create('Image source', [note('img', 'Preview')]);
  const sourceClient = await f.connect((await f.grant(source.id)).token);
  const snapshot = await success(sourceClient, 'render_board', { max_size: 360 });
  const upload = await fetch(f.origin + '/api/images', {
    method: 'POST', headers: { cookie: f.owner, 'content-type': 'image/png' }, body: Buffer.from(snapshot.data, 'base64'),
  });
  assert.equal(upload.status, 201);
  const { id: blob } = await upload.json();
  const pic = { id: 'visible', type: 'image', blob, x: 1, y: 2, w: 240, h: 200 };
  const board = await f.create('Picture board', [pic]);
  const client = await f.connect((await f.grant(board.id)).token);
  assert.ok(!('blob' in (await read(client)).items[0]));
  png(await success(client, 'view_image', { image_id: pic.id }));
  png(await success(client, 'render_board', { item_ids: [pic.id] }));
  for (const image_id of [blob, pic.id]) assert.equal((await call(sourceClient, 'view_image', { image_id })).isError, true);
  assert.equal((await call(client, 'view_image', { image_id: blob })).isError, true);
});

test('later resizes and new arrows block undo without dropping unrelated edits', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Undo', [note('start', 'Existing')]);
  const editor = await f.connect((await f.grant(id, 'editor')).token);
  const host = await f.joinBoard(id);
  await success(editor, 'add_items', { items: [{ type: 'note', text: 'From agent' }] });
  const [added] = (await f.info(id)).changes;
  const undo = () => f.request(f.owner, 'boards/' + id + '/agents/changes/' + added.id, 'POST', { action: 'undo' });
  const created = (await read(editor)).items.find(i => i.text === 'From agent');
  const put = async item => {
    const ack = new Promise(resolve => {
      function accepted(data) {
        if (JSON.parse(String(data)).t === 'ack') { host.ws.off('message', accepted); resolve(); }
      }
      host.ws.on('message', accepted);
    });
    host.send({ t: 'ops', seq: 2, ops: [{ k: 'put', item }] });
    await ack;
  };
  await put({ ...created, h: created.h + 75 });
  assert.equal((await undo()).status, 409);
  await put(created);
  await put({ id: 'arrow', type: 'edge', from: 'start', to: created.id, label: '', color: 'ink', sw: 2, fs: 14 });
  assert.equal((await undo()).status, 409);
  assert.equal((await read(editor)).items.length, 3);
});

test('operator pause blocks new agent access, and disabling HTTP leaves revocation available', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Policy');
  const one = await f.grant(id);
  const route = 'boards/' + id + '/agents';
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(f.dir, 'operations'), { recursive: true });
  await writeFile(join(f.dir, 'operations', 'controls.json'), JSON.stringify({
    version: 1, signups: true, invites: false, publishing: true, updatedAt: new Date().toISOString(),
  }));
  assert.equal((await f.request(f.owner, route, 'POST', { name: 'New' })).status, 403);
  assert.equal((await f.rpc(one.token)).status, 200);
  await f.restart({ BRAINBOARD_MCP: '0' });
  assert.equal((await f.rpc(one.token)).status, 403);
  assert.equal((await f.info(id)).endpoint, null);
  await f.api(f.owner, route + '/' + one.key.id, 'DELETE');
  assert.equal((await f.info(id)).keys.length, 0);
});
