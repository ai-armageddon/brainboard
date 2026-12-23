// Run after npm run build with desktop Chrome installed. Only test captures are trashed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };

test('Media selects only visible captures, exports originals and keeps failed deletes selected', { timeout: 45000 }, async t => {
  const root = join(import.meta.dirname, '..');
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-media-'));
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, ['server/main.ts'], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), BRAINBOARD_DIR: dir, BRAINBOARD_PUBLIC_URL: origin },
  });
  t.after(async () => {
    if (server.exitCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 780 } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(version => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
    localStorage.setItem('bb-tour-done', '1');
    localStorage.setItem('bb-release-seen', version);
  }, releases[0].version);
  const api = origin + '/api/';
  const media = api + 'media';
  const items = async () => (await page.request.get(media)).json();
  await page.request.get(api + 'session');
  const create = async name => (await page.request.post(api + 'boards', { data: { name } })).json();
  const here = await create('Current'), other = await create('Elsewhere');
  const png = createCanvas(24, 24).toBuffer('image/png');
  const video = await readFile(join(root, 'public/guides/dot-demo.mp4'));
  async function capture(board, name, data) {
    const result = await page.request.post(media, {
      params: { board: board.id, name, w: 24, h: 24 },
      headers: { 'content-type': data === png ? 'image/png' : 'video/mp4' }, data,
    });
    assert.equal(result.status(), 201);
    return (await result.json()).id;
  }
  const movie = await capture(other, 'Demo', video);
  const shot = await capture(here, 'Design', png);
  await capture(here, 'Design', png);

  await page.goto(origin + '/#' + here.id);
  await page.locator('#splash').waitFor({ state: 'hidden' });
  const key = value => page.keyboard.press(value);
  await key('Alt+m');
  const card = page.locator('.media-card');
  const selected = card.locator('.mtile-check[aria-checked=true]');
  await card.locator('.mtile-check').first().click();
  await card.locator('.mtile').nth(1).click({ modifiers: ['Shift'] });
  assert.equal(await selected.count(), 2);
  await key('Meta+a');
  assert.equal(await selected.count(), 3);
  assert.equal(await card.locator('[data-bulk=place]').isVisible(), false);
  const downloading = page.waitForEvent('download');
  await card.getByText('Export ZIP').click();
  const zip = unzipSync(await readFile(await (await downloading).path()));
  assert.deepEqual(Object.keys(zip).sort(), ['Demo.mp4', 'Design (2).png', 'Design.png']);
  for (const [name, bytes] of Object.entries(zip)) assert.ok(Buffer.from(bytes).equals(name.endsWith('.mp4') ? video : png));

  await card.getByText('This board').click();
  assert.equal(await selected.count(), 0);
  await key('Control+a');
  assert.equal(await selected.count(), 2);
  await key('Delete');
  await page.locator('.media-confirm').getByText('Cancel').click();
  assert.equal((await items()).length, 3);
  await key('Escape');
  await card.locator('.mtile').first().click();
  const name = card.locator('[name=name]');
  await name.focus();
  await key('ControlOrMeta+a');
  assert.ok(await name.evaluate(input => input.selectionEnd - input.selectionStart === input.value.length));
  await key('Escape');
  await key('Control+a');
  assert.equal(await selected.count(), 2);
  const url = media + '/' + shot;
  await page.route(url, route => route.fulfill({ status: 503, json: { error: 'test' } }));
  await card.locator('[data-bulk=delete]').click();
  await page.locator('.media-confirm [value=trash]').click();
  await card.getByText(/^1 selected/).waitFor();
  assert.equal(await card.locator('.mtile[aria-pressed=true]').getAttribute('data-id'), shot);
  await page.unroute(url);
  await key('Backspace');
  await page.locator('.media-confirm [value=trash]').click();
  await card.getByText('Nothing captured on this board yet').waitFor();
  assert.deepEqual((await items()).map(it => it.id), [movie]);
  assert.equal((await readdir(join(dir, 'trash/media'))).length, 2);
});
