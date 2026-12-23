// Synthetic images, separate browser identities and a disposable hosted fixture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on } from 'node:events';
import { test } from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { fixture } from './mcp-fixture.mjs';

const picture = blob => ({ id: 'photo', type: 'image', x: 0, y: 0, w: 100, h: 110, blob });
const invite = token => ({ 'x-invite': token });

async function putImage(client, blob) {
  const replies = on(client.ws, 'message', { signal: AbortSignal.timeout(4000) });
  client.send({ t: 'ops', seq: 1, ops: [{ k: 'put', item: picture(blob) }] });
  for await (const [data] of replies) if (JSON.parse(String(data)).t === 'ack') break;
}

async function withPhoto(t) {
  const f = await fixture(t);
  const png = createCanvas(400, 440).toBuffer('image/png');
  const upload = (cookie, token) => fetch(f.origin + '/api/images', {
    method: 'POST', headers: { cookie, 'content-type': 'image/png', ...(token ? invite(token) : {}) }, body: png,
  });
  const posted = await upload(f.owner);
  assert.equal(posted.status, 201);
  const { id: blob } = await posted.json();
  const load = (cookie, token, board, size) => {
    const q = new URLSearchParams();
    if (board) q.set('board', board);
    if (size) q.set('size', size);
    return f.request(cookie, 'images/' + blob + '?' + q, 'GET', undefined, token ? invite(token) : {});
  };
  assert.equal((await load(f.owner)).status, 200, 'pending upload');
  assert.equal((await load(f.guest)).status, 403);
  const { id } = await f.create('Album', [picture(blob)]);
  const path = 'boards/' + id;
  return { ...f, id, path, blob, load, upload };
}

test('image originals and scaled previews follow the invited account and board', async t => {
  const f = await withPhoto(t);
  const signup = await f.request(f.guest, 'auth/signup', 'POST', {
    name: 'Reader', email: 'reader@example.test', password: randomUUID(),
  });
  assert.ok(signup.ok);
  const { user } = await signup.json();
  const reader = [f.guest, ...signup.headers.getSetCookie().map(c => c.split(';')[0])].join('; ');
  const { token } = await f.api(f.owner, f.path + '/invites', 'POST', { access: 'restricted', accountId: user.id, role: 'viewer' });
  await f.restart(); // No temporary upload grant remains.
  assert.equal((await f.load(f.owner)).status, 200, 'old-style owner image URL');
  assert.equal((await f.load(f.guest, token, f.id)).status, 403);
  assert.equal((await f.load(f.guest, token)).status, 403);
  assert.equal((await f.load(f.guest, null, f.id)).status, 403);
  assert.equal((await f.load(reader, token)).status, 200, 'old-style invite image URL');
  const preview = await f.load(reader, token, f.id, '256');
  assert.equal(preview.status, 200);
  assert.match(preview.headers.get('cache-control'), /no-store/);
  const other = await f.create('Different board');
  const open = await f.api(f.owner, 'boards/' + other.id + '/invites', 'POST', { access: 'link', role: 'editor' });
  assert.equal((await f.load(f.guest, open.token, f.id)).status, 403);
  assert.equal((await f.load(f.guest, open.token, other.id)).status, 403);
  const copy = { items: [picture(f.blob)] };
  assert.equal((await f.request(f.guest, 'boards', 'POST', copy)).status, 403);
  const editor = await f.joinBoard(other.id, f.guest, open.token);
  await putImage(editor, f.blob);
  assert.equal((await f.api(f.owner, 'boards/' + other.id)).items.length, 0, 'cross-board paste requires source access');
  assert.equal((await f.request(reader, 'boards', 'POST', copy)).status, 201, 'paste from an authorized source');
  await f.api(f.owner, f.path + '/invites/' + token, 'DELETE');
  assert.equal((await f.load(reader, token, f.id, '256')).status, 403);
});

test('PIN access gates images and an authorized editor can upload a new live image', async t => {
  const f = await withPhoto(t);
  const { token, pin } = await f.api(f.owner, f.path + '/invites', 'POST', { access: 'pin', role: 'editor' });
  assert.equal((await f.load(f.guest, token, f.id)).status, 403);
  assert.equal((await f.upload(f.guest, token)).status, 403);
  await f.api(f.guest, f.path + '/unlock', 'POST', { pin }, invite(token));
  assert.equal((await f.load(f.guest, token, f.id)).status, 200);
  const editor = await f.joinBoard(f.id, f.guest, token);
  const posted = await f.upload(f.guest, token);
  assert.equal(posted.status, 201);
  const { id: blob } = await posted.json();
  await putImage(editor, blob);
  assert.equal((await f.request(f.owner, 'images/' + blob + '?board=' + f.id)).status, 200);
  assert.equal((await f.load(f.guest, token, f.id)).status, 403, 'replaced image is no longer on the board');
  await f.api(f.owner, f.path + '/invites/' + token, 'PATCH', { resetPin: true });
  assert.equal((await f.request(f.guest, 'images/' + blob + '?board=' + f.id, 'GET', undefined, invite(token))).status, 403);
});
