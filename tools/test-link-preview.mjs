// Run after npm run build: node --test tools/test-link-preview.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';

function meta(html, key) {
  const tag = html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`));
  assert.ok(tag, 'Missing ' + key);
  return tag[1].replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

function checkCard(html, title) {
  for (const field of ['title', 'description', 'image', 'image:alt']) {
    assert.equal(meta(html, 'og:' + field), meta(html, 'twitter:' + field), field);
  }
  assert.ok(meta(html, 'og:title').includes(title));
  assert.ok(meta(html, 'og:image:alt').includes(title));
  assert.equal(meta(html, 'og:image:width'), '1200');
  assert.equal(meta(html, 'og:image:height'), '630');
  assert.match(meta(html, 'robots'), /noindex/);
  assert.doesNotMatch(html, /PrivateRecipient|recipient@example\.test|<Draft>|<Field>/i);
}

async function checkPng(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^image\/png\b/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), 1200);
  assert.equal(bytes.readUInt32BE(20), 630);
  return bytes;
}

test('only a live invite exposes the board preview, and only owners can change it', { timeout: 30000 }, async t => {
  const root = join(import.meta.dirname, '..');
  await access(join(root, 'dist/index.html'));
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = `http://${host}:${port}`;
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-preview-'));
  const server = spawn(process.execPath, ['server/main.ts'], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: host, PORT: String(port), BRAINBOARD_DIR: dir, BRAINBOARD_PUBLIC_URL: origin },
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const request = (path, method = 'GET', cookie = '', body) => {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin, 'Preview requests must stay local');
    return fetch(url, { method, redirect: 'error', headers: { cookie, 'content-type': 'application/json' },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  };
  const identity = async () => (await request('/api/session')).headers.get('set-cookie').split(';')[0];
  const owner = await identity(), guest = await identity();
  assert.notEqual(owner, guest);
  const name = 'March "Walk" & <Draft>';
  const { id } = await (await request('/api/boards', 'POST', owner, { name })).json();
  const board = '/api/boards/' + id;
  const share = async () => (await request(board + '/share', 'GET', owner)).json();
  const preview = board + '/share/preview';
  async function inviteEditor(label, email) {
    const res = await request(board + '/invites', 'POST', owner, { role: 'editor', from: 'Sam', label, email });
    assert.equal(res.status, 201);
    const { token } = await res.json();
    assert.ok(token);
    return token;
  }
  const token = await inviteEditor('PrivateRecipient', 'recipient@example.test');
  const link = '/?invite=' + token;
  const generic = await (await request('/')).text();
  const genericImage = meta(generic, 'og:image');
  await checkPng(await request(genericImage));
  async function checkGeneric(path) {
    const html = await (await request(path)).text();
    for (const key of ['og:title', 'og:description', 'og:image', 'twitter:image']) assert.equal(meta(html, key), meta(generic, key));
  }
  await checkGeneric('/#' + id);
  await checkGeneric('/?invite=invalid');
  const initial = await (await request(link)).text();
  checkCard(initial, name);
  const image = meta(initial, 'og:image');
  assert.notEqual(image, genericImage);
  assert.ok(!image.includes(token), 'The PNG link must not grant board access');
  assert.equal((await request(image, 'HEAD')).headers.get('set-cookie'), null);
  assert.equal((await share()).invites[0].seen, undefined);
  const original = await checkPng(await request(image));
  const otherToken = await inviteEditor('Another reader', 'other@example.test');
  const other = await (await request('/?invite=' + otherToken)).text();
  const otherPng = await checkPng(await request(meta(other, 'og:image')));
  assert.ok(original.equals(otherPng), 'Changing the recipient must not change the invitation artwork');
  const draft = { title: 'New "Walk" & <Draft>', description: 'A <Field> guide & map', theme: 'dark', author: 'name', cover: '', from: 'Sam' };
  for (const method of ['POST', 'PUT']) {
    const denied = await request(preview + '?invite=' + token, method, guest, draft);
    assert.equal(denied.status, 403, method + ' by editor');
  }
  const before = (await share()).preview;
  const rendered = await checkPng(await request(preview, 'POST', owner, draft));
  assert.deepEqual((await share()).preview, before, 'Previewing must leave owner settings intact');
  assert.ok((await request(preview, 'PUT', owner, draft)).ok);
  const saved = (await share()).preview;
  for (const key of ['title', 'description', 'theme', 'author']) assert.equal(saved[key], draft[key]);
  const customized = await (await request(link)).text();
  checkCard(customized, draft.title);
  assert.ok(meta(customized, 'og:description').includes(draft.description));
  const updatedImage = meta(customized, 'og:image');
  assert.equal((await request(image)).status, 404);
  const updated = await checkPng(await request(updatedImage));
  assert.ok(!original.equals(updated), 'Custom settings should change the rendered PNG');
  assert.ok(updated.equals(rendered), 'The owner preview should match the published artwork');
  const head = await request(updatedImage, 'HEAD');
  assert.equal(head.status, 200);
  assert.match(head.headers.get('content-type'), /^image\/png\b/);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.ok((await request(board + '/invites/' + token, 'DELETE', owner)).ok);
  await checkGeneric(link);
  checkCard(await (await request('/?invite=' + otherToken)).text(), draft.title);
  for (const stale of new Set([image, updatedImage])) {
    for (const method of ['GET', 'HEAD']) assert.equal((await request(stale, method)).status, 404);
  }

  // Give the owner a distinctive local avatar and claim their board.
  const avatar = createCanvas(100, 100);
  const ctx = avatar.getContext('2d');
  ctx.fillStyle = '#00ff00';
  ctx.fillRect(0, 0, 100, 100);
  const signup = await request('/api/auth/signup', 'POST', owner, {
    name: 'Alex Rivera', email: 'alex@example.test', password: 'temporary-preview-test',
    picture: avatar.toDataURL('image/jpeg'),
  });
  assert.ok(signup.ok);
  const signed = signup.headers.getSetCookie().find(c => c.startsWith('bb_session=')).split(';')[0];
  const visibility = enabled => request(board + '/visibility', 'PUT', signed, { enabled });
  const { publicToken } = await (await visibility(true)).json();
  assert.ok(publicToken);
  const publicLink = '/?invite=' + publicToken;
  const html = async () => (await request(publicLink)).text();
  const save = author => request(preview, 'PUT', signed, { ...draft, author, title: '', description: '' });
  assert.ok((await save('name')).ok);
  const noPhoto = await html();
  checkCard(noPhoto, name);
  assert.match(meta(noPhoto, 'og:description'), /Alex Rivera/);
  const firstImage = meta(noPhoto, 'og:image');
  assert.ok((await save('photo')).ok);
  const withPhoto = meta(await html(), 'og:image');
  assert.notEqual(withPhoto, firstImage);
  const pixels = createCanvas(1200, 630).getContext('2d');
  pixels.drawImage(await loadImage(await checkPng(await request(withPhoto))), 0, 0);
  const data = pixels.getImageData(0, 500, 1200, 130).data;
  assert.ok(data.some((v, i) => i % 4 === 1 && v > 245 && data[i - 1] < 10 && data[i + 1] < 10), 'Expected the green photo');
  assert.ok((await save('none')).ok);
  const anonymous = await html();
  assert.doesNotMatch(anonymous, /Alex Rivera|alex@example\.test/);
  assert.equal((await request(withPhoto)).status, 404);
  assert.ok((await visibility(false)).ok);
  await checkGeneric(publicLink);
  assert.equal((await request(meta(anonymous, 'og:image'))).status, 404);
});
