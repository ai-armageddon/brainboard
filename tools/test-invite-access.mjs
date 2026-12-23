// Run with node --test tools/test-invite-access.mjs. All identities and boards are disposable.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture, note } from './mcp-fixture.mjs';

const timeout = { timeout: 30000 };
const header = token => ({ 'x-invite': token });
const codeIsValid = pin => typeof pin === 'string' && /^\d{6}$/.test(pin);
const closed = ws => once(ws, 'close', { signal: AbortSignal.timeout(4000) });
const marker = 'Moonflowers';

async function account(f, email, browser = '') {
  // Use the same screen name for both accounts and the anonymous WebSocket client.
  const response = await f.request(browser, 'auth/signup', 'POST', { name: 'Tester', email, password: randomUUID() });
  assert.ok(response.ok);
  const cookies = response.headers.getSetCookie().map(c => c.split(';')[0]);
  const { user } = await response.json();
  return { id: user.id, email, cookie: [browser, ...cookies].filter(Boolean).join('; ') };
}

async function board(t, options) {
  const f = await fixture(t, options);
  const { id } = await f.create('Private workshop', [note('start', marker)]);
  const path = 'boards/' + id;
  const invites = path + '/invites';
  const me = 'me?board=' + id;
  const create = fields => f.api(f.owner, invites, 'POST', fields);
  const role = async (cookie, token) => (await f.api(cookie, me, 'GET', undefined, header(token))).role;
  const unlock = (cookie, token, pin) => f.request(cookie, path + '/unlock', 'POST', { pin }, header(token));
  const listed = async (cookie, route) => (await f.api(cookie, route)).some(b => b.id === id);
  const visible = async (cookie, expected) => {
    assert.equal(await listed(cookie, 'shared'), expected, 'Shared with you');
    assert.equal(await listed(cookie, 'board-search?q=' + marker), expected, 'Search results');
  };
  async function denied(cookie, token, required) {
    const get = route => f.request(cookie, route, 'GET', undefined, header(token));
    const response = await get(me);
    assert.equal(response.status, 403);
    const info = await response.json();
    assert.ok(info.required === required);
    assert.ok(!['board', 'from', 'ownerId', 'email', 'role', 'account', 'pin'].some(k => k in info));
    assert.equal((await get(path + '/export?format=json')).status, 403);
    assert.equal((await get(path + '/export?format=png&max=360')).status, 403);
    assert.equal((await f.request(cookie, path + '/screenshot', 'POST', {}, header(token))).status, 403);
    await assert.rejects(f.joinBoard(id, cookie, token), /Unexpected server response: 403/);
  }
  return { ...f, id, path, invites, create, role, unlock, visible, denied };
}

test('link invitations stay forwardable for explicit and legacy clients', timeout, async t => {
  const f = await board(t);
  for (const fields of [{ role: 'editor' }, { role: 'viewer', access: 'link' }]) {
    const { token, access } = await f.create(fields);
    assert.equal(access, 'link');
    assert.equal(await f.role(f.guest, token), fields.role);
    const { messages } = await f.joinBoard(f.id, f.guest, token);
    assert.equal(messages[0].you.role, fields.role);
  }
});

test('social previews stay generic for both protected modes', timeout, async t => {
  const f = await board(t, { vite: true });
  const target = await account(f, 'private@example.test');
  const landing = async invite => {
    const response = await fetch(f.origin + '/?invite=' + encodeURIComponent(invite.token));
    assert.equal(response.status, 200);
    return response.text();
  };
  for (const fields of [{ access: 'restricted', accountId: target.id }, { access: 'pin' }]) {
    const invite = await f.create(fields);
    const html = await landing(invite);
    assert.ok(html.includes('og:title'));
    assert.ok(!html.includes('Private workshop') && !html.includes(target.email) && !html.includes(invite.token));
  }
  assert.ok((await landing(await f.create({ access: 'link' }))).includes('Private workshop'));
});

test('restricted sharing requires a specific existing account, including after a restart', timeout, async t => {
  const f = await board(t);
  const target = await account(f, 'invited@example.test');
  const other = await account(f, 'other@example.test');
  const resolve = f.invites + '/resolve';
  assert.equal((await f.request(other.cookie, resolve, 'POST', { email: target.email })).status, 403);
  const recipient = await f.api(f.owner, resolve, 'POST', { email: target.email });
  assert.equal(recipient.id, target.id);
  assert.equal(recipient.name, 'Tester');
  for (const fields of [
    { access: 'unknown' }, { access: 'restricted' }, { access: 'restricted', accountId: 'missing' },
    { access: 'restricted', email: target.email, accountId: other.id },
  ]) {
    const result = await f.request(f.owner, f.invites, 'POST', fields);
    assert.ok(result.status >= 400 && result.status < 500, 'Reject invalid access instead of creating an open link');
  }
  const { token } = await f.create({
    role: 'viewer', access: 'restricted', label: 'Owner note', accountId: target.id, email: target.email,
  });
  await f.restart();
  await f.denied(f.guest, token, 'signin');
  await f.denied(other.cookie, token, 'account');
  await f.visible(other.cookie, false);
  await f.visible(target.cookie, true);
  assert.equal(await f.role(f.owner, token), 'owner');
  assert.equal(await f.role(target.cookie, token), 'viewer');
  assert.equal((await f.request(target.cookie, f.path + '/export?format=json', 'GET', undefined, header(token))).status, 200);
  const { ws, messages, send } = await f.joinBoard(f.id, target.cookie, token);
  assert.equal(messages[0].you.role, 'viewer');
  assert.ok(!JSON.stringify(messages[0]).includes('Owner note'));
  assert.ok(!JSON.stringify(messages[0]).includes(target.email));

  const ops = [{ k: 'put', item: note('added', 'Approved change') }];
  send({ t: 'ops', seq: 1, ops });
  await t.waitFor(() => assert.ok(messages.some(m => m.t === 'role' && m.role === 'viewer')));
  assert.equal((await f.api(f.owner, f.path)).items.length, 1);
  await f.api(f.owner, f.invites + '/' + token, 'PATCH', { role: 'editor' });
  await t.waitFor(() => assert.ok(messages.some(m => m.t === 'role' && m.role === 'editor')));
  send({ t: 'ops', seq: 2, ops });
  await t.waitFor(() => assert.ok(messages.some(m => m.t === 'ack' && m.seq === 2)));
  assert.equal((await f.api(f.owner, f.path)).items.length, 2);

  const disconnected = closed(ws);
  await f.api(f.owner, f.invites + '/' + token, 'DELETE');
  assert.equal((await disconnected)[0], 4403);
  await f.denied(target.cookie, token, undefined);
  await f.visible(target.cookie, false);
});

test('signing out ends access on a restricted live board', timeout, async t => {
  const f = await board(t);
  const target = await account(f, 'signed-in@example.test', f.guest);
  const { token } = await f.create({ access: 'restricted', accountId: target.id, role: 'editor' });
  const { ws } = await f.joinBoard(f.id, target.cookie, token);
  const disconnected = closed(ws);
  await f.api(target.cookie, 'auth/logout', 'POST');
  assert.equal((await disconnected)[0], 4403);
  await f.denied(f.guest, token, 'signin');
  await f.visible(f.guest, false);
});

test('a separate restricted invite remains available when a friend loses PIN access', timeout, async t => {
  const f = await board(t);
  const owner = await account(f, 'host@example.test', f.owner);
  const friend = await account(f, 'friend@example.test', f.guest);
  await f.api(owner.cookie, 'friends/' + friend.id, 'POST');
  await f.api(friend.cookie, 'friends/' + owner.id, 'PATCH');
  const list = () => f.api(friend.cookie, 'friends/' + owner.id + '/boards');
  const pinLink = await f.api(owner.cookie, f.invites, 'POST', { access: 'pin', role: 'editor' });
  assert.equal((await f.unlock(friend.cookie, pinLink.token, pinLink.pin)).status, 200);
  await f.joinBoard(f.id, friend.cookie, pinLink.token);
  await f.denied(f.guest, pinLink.token, 'pin');
  const restricted = await f.api(owner.cookie, f.invites, 'POST', { access: 'restricted', friendId: friend.id, role: 'viewer' });
  assert.ok((await list()).some(b => b.id === f.id && b.token === pinLink.token));
  await f.api(owner.cookie, f.invites + '/' + pinLink.token, 'PATCH', { resetPin: true });
  assert.ok((await list()).some(b => b.id === f.id && b.role === 'viewer' && b.token === restricted.token));
  assert.ok((await f.api(friend.cookie, 'shared')).some(b => b.id === f.id && b.role === 'viewer'));
});

test('a PIN grants one browser access to one link, and rotation disconnects it', timeout, async t => {
  const f = await board(t);
  const { token, pin } = await f.create({ access: 'pin', role: 'editor' });
  assert.ok(codeIsValid(pin));
  const invite = f.invites + '/' + token;
  const second = await f.create({ access: 'pin', role: 'viewer' });
  const otherBrowser = (await f.request('', 'session')).headers.get('set-cookie').split(';')[0];
  const list = await f.api(f.owner, f.path + '/share');
  assert.ok(list.invites.every(i => i.access === 'pin' && !Object.keys(i).some(k => /pin|salt|digest|hash/i.test(k))));
  const saved = await readFile(join(f.dir, 'sharing', f.id + '.json'), 'utf8');
  assert.ok(!saved.includes(JSON.stringify(pin)), 'Do not persist the plaintext PIN');
  assert.equal((await f.request(f.guest, invite, 'PATCH', { resetPin: true })).status, 403);

  await f.denied(f.guest, token, 'pin');
  const invalid = pin === '000000' ? '000001' : '000000';
  assert.equal((await f.unlock(f.guest, token, invalid)).status, 403);
  assert.equal((await f.unlock(f.guest, token, pin)).status, 200);
  assert.equal(await f.role(f.guest, token), 'editor');
  await f.denied(otherBrowser, token, 'pin');
  await f.denied(f.guest, second.token, 'pin');
  const { ws, messages } = await f.joinBoard(f.id, f.guest, token);
  assert.equal(messages[0].you.role, 'editor');
  await f.visible(f.guest, true);
  const disconnected = closed(ws);
  const rotated = await f.api(f.owner, invite, 'PATCH', { resetPin: true });
  assert.ok(codeIsValid(rotated.pin) && rotated.pin !== pin && rotated.token === token);
  assert.equal((await disconnected)[0], 4403);
  await f.denied(f.guest, token, 'pin');
  await f.visible(f.guest, false);
  assert.equal((await f.unlock(f.guest, token, pin)).status, 403);
  assert.equal((await f.unlock(f.guest, token, rotated.pin)).status, 200);

  await f.restart();
  await f.denied(f.guest, token, 'pin');
  assert.equal((await f.unlock(f.guest, token, rotated.pin)).status, 200);
  await f.api(f.owner, invite, 'DELETE');
  assert.equal((await f.unlock(f.guest, token, rotated.pin)).status, 403);
  await f.visible(f.guest, false);
});

test('PIN verification throttles repeated incorrect submissions', timeout, async t => {
  const f = await board(t);
  const { token, pin } = await f.create({ access: 'pin', role: 'viewer' });
  const invalid = pin === '111111' ? '222222' : '111111';
  let status = 0;
  for (let i = 0; i < 20 && status !== 429; i++) status = (await f.unlock(f.guest, token, invalid)).status;
  assert.equal(status, 429);
  const rotated = await f.api(f.owner, f.invites + '/' + token, 'PATCH', { resetPin: true });
  assert.equal((await f.unlock(f.guest, token, rotated.pin)).status, 200);
});
