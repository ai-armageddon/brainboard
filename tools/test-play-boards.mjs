// Run after npm run build, with Chrome installed. Exercise the actual editor on both game routes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

test('the games share the Brainboard editor, never personal boards', { timeout: 75000 }, async t => {
  const root = join(import.meta.dirname, '..');
  await access(join(root, 'dist/index.html'));
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-game-editor-'));
  const server = spawn(process.execPath, ['server/main.ts'], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: host, PORT: String(port), BRAINBOARD_DIR: dir, BRAINBOARD_PUBLIC_URL: origin },
  });
  let browser;
  t.after(async () => {
    await browser?.close();
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  browser = await chromium.launch({ channel: 'chrome' });
  const errors = [];
  async function visit(url, phone = false) {
    const p = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 866 }, hasTouch: phone,
    });
    p.setDefaultTimeout(9000);
    p.on('pageerror', e => errors.push(e.message));
    p.on('request', r => { if (new URL(r.url()).pathname.startsWith('/api/boards')) errors.push('Personal board request'); });
    await p.goto(url);
    await p.locator('#status-dot[data-status=live]').waitFor();
    await p.locator('#viewport #world #play-surface').waitFor();
    await p.locator('#splash').waitFor({ state: 'hidden' });
    return p;
  }
  const tool = (p, name) => p.locator('#toolbar [data-tool="' + name + '"]').click();
  async function write(p, peer, note) {
    await tool(p, 'note');
    await p.mouse.click(130, 350);
    await p.locator('#items .note .editing').waitFor();
    await p.keyboard.type(note);
    await p.keyboard.press('Escape');
    const remote = peer.getByText(note, { exact: true });
    await remote.waitFor();
    await p.locator('#undo-btn').click();
    await remote.waitFor({ state: 'detached' });
    await p.locator('#redo-btn').click();
    await remote.waitFor();
  }
  const kittens = origin + '/play/kittens-maxx/';
  const a = await visit(kittens);
  const b = await visit(kittens, true);
  await write(a, b, 'Draw 12 crowns');
  await tool(a, 'pen');
  await a.mouse.move(442, 356);
  await a.mouse.down();
  await a.mouse.move(556, 418, { steps: 9 });
  await b.locator('#live path.ink').first().waitFor({ state: 'attached' });
  await a.mouse.up();
  await b.locator('#items .stroke').nth(1).waitFor();
  assert.equal(await a.locator('#km-left').getAttribute('aria-pressed'), 'false');
  await tool(a, 'select');
  await b.locator('#km-right').tap();
  await a.waitForFunction(() => document.querySelector('#km-right b')?.textContent === '1');
  await a.locator('#km-stickers').click();
  await a.locator('#km-picker [data-sticker="4"]').click();
  await b.locator('#items .image[data-cat="4"]').waitFor();
  await a.context().close();
  await b.context().close();

  const tic = origin + '/play/tic-tac-toe/';
  const x = await visit(tic + '#new');
  const player = await x.locator('[data-link=opponent] input').inputValue();
  const watch = await x.locator('[data-link=spectator] input').inputValue();
  await x.keyboard.press('Escape');
  const o = await visit(player);
  const fan = await visit(watch, true);
  assert.equal(await fan.locator('#toolbar [data-tool=pen]').isVisible(), false);
  await write(x, fan, 'Private table 123');
  await x.locator('.ttt-grid button').first().click();
  await o.locator('.ttt-grid button[data-mark=X]').waitFor();
  await o.locator('.ttt-grid button').nth(4).click();
  await fan.locator('.ttt-grid button[data-mark=O]').waitFor();
  assert.equal(await fan.locator('.ttt-grid button:disabled').count(), 9);
  const publicBoard = await visit(tic);
  assert.equal(await publicBoard.getByText('Private table 123').count(), 0);
  assert.deepEqual(errors, []);
});
