// Use an isolated store, actual board locks and actual owner transitions.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const dir = await mkdtemp(join(tmpdir(), 'brainboard-grant-test-'));
process.env.BRAINBOARD_DIR = dir;
after(() => rm(dir, { recursive: true, force: true }));
const { createBoard } = await import('../server/store.ts');
const { getOwner, setOwner } = await import('../server/sharing.ts');
const { archiveBoardFile, changeArchive } = await import('../server/archives.ts');
const { boardConsent, createKey, issueBoardGrant, manageKeys, refreshBoardGrant, revokeBoardGrant, updateKey, withAgent } =
  await import('../server/agent-keys.ts');

const client = 'synthetic-client';
const resource = 'https://example.test/mcp';
const denied = (action, status = 401) => assert.rejects(action, e => e.status === status);
const keyFile = board => join(dir, 'agent-keys', board + '.json');
const list = board => manageKeys(board, () => getOwner(board), keys => keys);
const access = (token, audience = resource) => withAgent('Bearer ' + token, getOwner, (id, key) => ({ id, key }), false, audience);
const refresh = token => refreshBoardGrant(client, resource, token, getOwner);
async function grant(fields = {}) {
  const { id: board } = await createBoard('Fixture');
  const input = {
    board, owner: null, consent: boardConsent(board), clientId: client, resource,
    role: 'suggest', name: 'Test client', scope: 'board', ...fields,
  };
  return { board, input, tokens: await issueBoardGrant(input, getOwner) };
}

test('OAuth grants persist only hashes and expose no auth internals in the owner panel', async () => {
  const { board, tokens } = await grant();
  assert.equal(tokens.token_type, 'Bearer');
  assert.equal(tokens.expires_in, 3600);
  assert.equal(tokens.scope, 'board');
  const { key, id } = await access(tokens.access_token);
  assert.equal(id, board);
  assert.equal(key.role, 'suggest');
  assert.equal(key.oauth, true);
  assert.equal(key.expires - key.created, 30 * 86400_000);
  const verifier = await withAgent('Bearer ' + tokens.access_token, getOwner, (_id, _key, grant) => grant, false, resource);
  assert.deepEqual(verifier, { clientId: client, accessExpires: key.created + tokens.expires_in * 1000 });
  const serialized = JSON.stringify(await list(board));
  assert.ok(!/digest|clientId|resource|grant|refresh|accessExpires|owner/i.test(serialized));
  const renewed = await refresh(tokens.refresh_token);
  const file = await readFile(keyFile(board), 'utf8');
  for (const token of [tokens.access_token, tokens.refresh_token, renewed.access_token, renewed.refresh_token]) {
    assert.ok(!file.includes(token.split('.')[1]));
    assert.ok(!serialized.includes(token.split('.')[1]));
  }
  assert.equal((await stat(keyFile(board))).mode & 0o777, 0o600);
  const direct = await createKey(board, () => getOwner(board), { role: 'viewer', name: 'Manual' }, 1);
  assert.equal(await revokeBoardGrant(client, direct.token), null);
  assert.equal((await access(direct.token)).key.oauth, undefined);
  assert.equal(await withAgent('Bearer ' + direct.token, getOwner, (_id, _key, grant) => grant), undefined);
  await denied(refresh(direct.token));
});

test('access and refresh are bound to one board, the consenting owner, resource, client and permission', async () => {
  const { board, tokens, input } = await grant({ role: 'viewer' });
  const second = await grant({ role: 'editor' });
  await denied(access(tokens.refresh_token));
  await denied(access(tokens.access_token, 'https://other.test/mcp'));
  await denied(withAgent('Bearer ' + tokens.access_token, getOwner, () => {}));
  await denied(access(tokens.access_token.replace(board, second.board)));
  await denied(refresh(tokens.refresh_token.replace(board, second.board)));
  await denied(refresh(tokens.access_token));
  await denied(refreshBoardGrant(client, resource, tokens.refresh_token, getOwner, 'admin'));
  await denied(refreshBoardGrant('other', resource, tokens.refresh_token, getOwner));
  await denied(refreshBoardGrant(client, 'https://other.test/mcp', tokens.refresh_token, getOwner));
  await denied(refreshBoardGrant(client, resource, tokens.refresh_token, async () => 'user:changed'));
  await denied(issueBoardGrant({ ...input, role: 'owner' }, getOwner));
  await denied(issueBoardGrant({ ...input, consent: '' }, getOwner));
  await denied(issueBoardGrant({ ...input, owner: 'user:elsewhere' }, getOwner));
  assert.equal((await access(tokens.access_token)).key.role, 'viewer');
  await denied(withAgent('Bearer ' + tokens.access_token, getOwner, () => {}, { id: 'task', status: 'working' }, resource), 403);
  const next = await refresh(tokens.refresh_token);
  assert.equal((await access(next.access_token)).key.role, 'viewer');
  assert.equal((await access(second.tokens.access_token)).key.role, 'editor');
});

test('expired access can be renewed without extending the absolute deadline or dropping tasks', async () => {
  const { board, tokens } = await grant();
  const [key] = await list(board);
  await updateKey(board, () => getOwner(board), key.id, { previous: null, text: 'Task' });
  const rows = JSON.parse(await readFile(keyFile(board), 'utf8'));
  rows[0].grant.accessExpires = Date.now() - 1;
  rows[0].expires = Date.now() + 90_000;
  await writeFile(keyFile(board), JSON.stringify(rows));
  await denied(access(tokens.access_token));
  const next = await refresh(tokens.refresh_token);
  assert.ok(next.expires_in > 0 && next.expires_in <= 90);
  const updated = (await access(next.access_token)).key;
  assert.equal(updated.id, key.id);
  assert.equal(updated.expires, rows[0].expires);
  assert.equal(updated.task.text, 'Task');
  const expired = JSON.parse(await readFile(keyFile(board), 'utf8'));
  expired[0].expires = Date.now() - 1;
  await writeFile(keyFile(board), JSON.stringify(expired));
  await denied(refresh(next.refresh_token));
  await denied(access(next.access_token));
  assert.equal((await list(board)).length, 0);
});

test('refresh replay invalidates that entire grant only, including after multiple rotations', async () => {
  const { board, input, tokens } = await grant();
  const [key] = await list(board);
  const separate = await issueBoardGrant(input, getOwner);
  const second = await refresh(tokens.refresh_token);
  const third = await refresh(second.refresh_token);
  assert.ok(tokens.access_token !== second.access_token && tokens.refresh_token !== second.refresh_token);
  await denied(access(tokens.access_token));
  await denied(access(second.access_token));
  assert.equal((await access(third.access_token)).key.id, key.id);
  let invalidated;
  await denied(refreshBoardGrant(client, resource, tokens.refresh_token, getOwner, undefined,
    (id, keyId) => { invalidated = [id, keyId]; }));
  assert.deepEqual(invalidated, [board, key.id]);
  await denied(access(third.access_token));
  await denied(refresh(third.refresh_token));
  assert.equal((await access(separate.access_token)).id, board);
  assert.equal((await list(board)).length, 1);
});

test('concurrent exchanges cannot mint two usable token pairs', async () => {
  const { tokens } = await grant();
  const attempts = await Promise.allSettled([refresh(tokens.refresh_token), refresh(tokens.refresh_token)]);
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 1);
  const successful = attempts.find(item => item.status === 'fulfilled').value;
  await denied(access(successful.access_token));
  await denied(refresh(successful.refresh_token));
});

test('owner revoke and OAuth revocation endpoint both remove the whole connection', async () => {
  for (const credential of ['access_token', 'refresh_token', 'owner']) {
    const { board, tokens } = await grant();
    const [key] = await list(board);
    if (credential === 'owner') await updateKey(board, () => getOwner(board), key.id, 'revoke');
    else {
      assert.equal(await revokeBoardGrant('unrelated', tokens[credential]), null);
      assert.deepEqual(await revokeBoardGrant(client, tokens[credential]), { board, keyId: key.id });
      assert.equal(await revokeBoardGrant(client, tokens[credential]), null);
    }
    await denied(access(tokens.access_token));
    await denied(refresh(tokens.refresh_token));
    assert.equal((await list(board)).length, 0);
  }
});

test('archival or ownership change invalidates credentials and pending authorization codes', async () => {
  const { board, tokens, input } = await grant();
  await archiveBoardFile(board);
  await changeArchive({ user: null, local: true, anonId: null }, board, 'restore', null);
  await denied(access(tokens.access_token));
  await denied(refresh(tokens.refresh_token));
  await denied(issueBoardGrant(input, getOwner));
  const second = { ...input, consent: boardConsent(board) };
  const next = await issueBoardGrant(second, getOwner);
  await setOwner(board, 'user:example');
  await denied(access(next.access_token));
  await denied(refresh(next.refresh_token));
  await denied(issueBoardGrant({ ...second, owner: 'user:example' }, getOwner));
});
