// Run with node tools/test-browser.mjs. Requires installed dependencies and desktop Chrome.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };

const site = 'http://board-check.test';
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

// Each helper resolves the same URL to a different local fixture. A color change after
// takeover proves the incoming driver loaded its own page and published new frames.
function fixture(color) {
  return createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' });
    response.end(`<!doctype html><title>Browser test</title>
      <style>
        body { background: ${color}; }
        button, input, a { position: absolute; left: 20px; width: 160px; height: 40px; }
      </style>
      <button style="top:20px" onclick="document.body.style.background='red'">Click</button>
      <input style="top:80px" onkeydown="if(event.key==='Enter' && this.value==='live')document.body.style.background='yellow'">
      <a style="top:140px" target="_blank" href="/second?token=private#fragment">Next page</a>`);
  });
}

async function pair(page, code) {
  const dialog = page.getByRole('dialog', { name: 'Full browser' });
  await dialog.locator('summary').click();
  await dialog.getByLabel('Pairing code').fill(code);
  await button(dialog, 'Connect Chrome').click();
  await dialog.waitFor({ state: 'hidden' });
}

async function expectFrame(page, color) {
  // Sample the background rather than relying on WebRTC events or the presence of a video tag.
  await page.waitForFunction(expected => {
    const video = document.querySelector('#browse video');
    if (!video || video.hidden || video.readyState < 2 || !video.videoWidth) return false;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, video.videoWidth / 2, video.videoHeight / 2, 1, 1, 0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    if (expected === 'green') return g > r + 50 && g > b + 40;
    if (expected === 'blue') return b > g + 80 && b > r + 80;
    if (expected === 'red') return r > g + 100 && r > b + 100;
    return expected === 'yellow' && r > 160 && g > 160 && b < 80;
  }, color, { timeout: 15000 });
}

async function run() {
  const temp = await mkdtemp(join(tmpdir(), 'brainboard-browser-test-'));
  const helpers = [], sites = [], unexpected = [], pages = [];
  let board, browser;
  try {
    Object.assign(process.env, {
      BRAINBOARD_DIR: join(temp, 'data'), BRAINBOARD_BROWSER: '1', BRAINBOARD_PUBLIC_URL: '', BRAINBOARD_ICE_SERVERS: '[]',
    });
    const { build, preview } = await import('vite');
    const config = { root: join(import.meta.dirname, '..'), build: { outDir: join(temp, 'dist') }, logLevel: 'error' };
    await build(config);
    board = await preview({ ...config, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
    const origin = 'http://127.0.0.1:' + board.httpServer.address().port;
    // This isolated test uses only host ICE candidates. Avoid depending on the
    // network's multicast DNS service for four sessions on the same machine.
    browser = await chromium.launch({
      channel: 'chrome', args: [
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
      ],
    });

    async function driver(color) {
      const server = fixture(color);
      sites.push(server);
      const fixturePort = await listen(server);
      const reservation = createServer();
      const port = await listen(reservation);
      await new Promise(resolve => reservation.close(resolve));
      const code = randomBytes(16).toString('hex');
      const child = fork(import.meta.filename, ['--test-helper', String(fixturePort), '--port', String(port), '--origin', origin], {
        env: { ...process.env, BRAINBOARD_PAIR_CODE: code }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
      });
      helpers.push(child);
      const [start] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) });
      assert.match(String(start), /Brainboard local browser/);
      return { code, port };
    }

    async function participant(helper) {
      const page = await browser.newPage({ viewport: { width: 1160, height: 820 } });
      pages.push(page);
      page.setDefaultTimeout(25000);
      page.on('pageerror', error => unexpected.push(error.message));
      page.on('popup', popup => {
        if (new URL(popup.url()).pathname !== '/browser/') unexpected.push('Unexpected browser tab');
      });
      page.on('request', request => {
        if (request.url().startsWith(site) || new URL(request.url()).pathname === '/api/browse') {
          unexpected.push('Board loaded the fixture directly or used the relay');
        }
      });
      await page.addInitScript(({ port, version }) => {
        if (top !== window) return;
        localStorage.setItem('bb-tour-done', '1');
        localStorage.setItem('bb-release-seen', version);
        // Each isolated browser context models a different machine with its own loopback helper.
        if (port) window.WebSocket = class extends WebSocket {
          constructor(url, ...args) {
            super(String(url).replace('ws://127.0.0.1:5318/', 'ws://127.0.0.1:' + port + '/'), ...args);
          }
        };
      }, { port: helper?.port, version: releases[0].version });
      return page;
    }

    const first = await driver('green'), second = await driver('blue');
    const owner = await participant(first);
    // Set the owner cookie before creating a board. Don't let a concurrent blank draft reset the hash.
    assert.ok((await owner.request.get(origin + '/api/session')).ok());
    const post = async (url, data) => {
      const response = await owner.request.post(origin + url, { data });
      assert.ok(response.ok(), 'Failed to set up test board');
      return response.json();
    };
    const { id } = await post('/api/boards', { name: 'Browser test' });
    await owner.goto(origin + '/#' + id);
    await owner.locator('#status-dot[data-status=live]').waitFor({ state: 'attached' });

    async function joinGuest(role, helper) {
      const page = await participant(helper);
      const { token } = await post('/api/boards/' + id + '/invites', { role, label: role });
      await page.goto(origin + '/?invite=' + token + '#' + id);
      const name = page.getByRole('textbox', { name: 'Your name' });
      assert.equal(await name.inputValue(), '', 'Fresh guests must choose a name even on a labelled invite');
      await name.fill(role);
      await button(page, 'Join board').click();
      await page.locator('#status-dot[data-status=live]').waitFor({ state: 'attached' });
      return page;
    }
    const editor = await joinGuest('editor', second);
    const viewer = await joinGuest('viewer');
    await owner.bringToFront();
    await button(owner, 'Browse a site together').click();
    const setupPage = owner.context().waitForEvent('page', { timeout: 8000 });
    await button(owner, 'Full browser').click();
    const downloads = await setupPage;
    await downloads.waitForURL(origin + '/browser/');
    assert.equal(await downloads.evaluate(() => document.referrer), '');
    const release = await (await downloads.request.get(origin + '/downloads/release.json')).json();
    await downloads.locator('#terminal summary').click();
    for (const [os, file, install] of [
      ['Mac', '-source.tar.gz', '/bin/bash Brainboard-Browser-source/install-mac.sh'],
      ['Windows', '-Setup.exe', 'Start-Process'],
      ['Linux', '-amd64.deb', 'apt install'],
    ]) {
      await button(downloads, os).click();
      const name = 'Brainboard-Browser' + file;
      const command = await downloads.locator('#curl').textContent();
      assert.ok(command.includes(origin + '/downloads/' + name));
      assert.ok(command.includes(release.sha256[name]));
      assert.ok(command.includes(install));
      if (os === 'Mac' && !release.mac) {
        assert.equal(await downloads.locator('#get').getAttribute('href'), null);
        assert.ok(await button(downloads, 'Copy Mac install command').isVisible());
        assert.equal((await downloads.request.get(origin + '/downloads/Brainboard-Browser.dmg')).headers()['content-type'] === 'application/x-apple-diskimage', false);
      } else {
        const installer = os === 'Mac' ? 'Brainboard-Browser.dmg' : name;
        assert.equal(await downloads.locator('#get').evaluate(a => a.href), origin + '/downloads/' + installer);
      }
    }
    await downloads.close();
    await owner.bringToFront();
    await button(owner.getByRole('dialog', { name: 'Full browser' }), 'Cancel').click();
    await button(owner, 'Full browser').click();
    assert.equal(owner.context().pages().length, 1);
    await pair(owner, first.code);
    const address = owner.getByRole('textbox', { name: 'Address' });
    await address.fill(site + '/start');
    await address.press('Enter');
    await button(owner, 'Stop sharing').waitFor();
    await Promise.all([expectFrame(viewer, 'green'), expectFrame(editor, 'green')]);
    assert.equal(await button(viewer, 'Take control').isVisible(), false);

    const canvas = owner.locator('.bw-local');
    await canvas.click({ position: { x: 60, y: 40 } });
    await expectFrame(viewer, 'red');
    await canvas.click({ position: { x: 60, y: 100 } });
    await owner.keyboard.type('live');
    await owner.keyboard.press('Enter');
    await expectFrame(viewer, 'yellow');
    await canvas.click({ position: { x: 50, y: 150 } });
    await expectFrame(viewer, 'green');
    await viewer.waitForFunction(url => document.querySelector('.bw-address input').value === url, site + '/second');

    const late = await joinGuest('viewer');
    await expectFrame(late, 'green');
    await button(editor, 'Take control').click();
    assert.equal(await editor.getByLabel('Address to open').inputValue(), site + '/second');
    await button(editor, 'Cancel').click();
    await button(owner, 'Stop sharing').waitFor();
    // A rejected pairing must leave the current driver live and allow another attempt.
    await button(editor, 'Take control').click();
    await button(editor, 'Load and share live').click();
    const setup = editor.getByRole('dialog', { name: 'Full browser' });
    await setup.locator('summary').click();
    await setup.getByLabel('Pairing code').fill('incorrect');
    await button(setup, 'Connect Chrome').click();
    await setup.getByRole('status').filter({ hasText: /pairing|code/i }).waitFor();
    await button(setup, 'Cancel').click();
    await button(owner, 'Stop sharing').waitFor();
    await expectFrame(late, 'green');
    await button(editor, 'Take control').click();
    await button(editor, 'Load and share live').click();
    await pair(editor, second.code);
    await button(editor, 'Stop sharing').waitFor();
    await Promise.all([expectFrame(viewer, 'blue'), expectFrame(owner, 'blue'), expectFrame(late, 'blue')]);
    assert.equal(await canvas.count(), 0);
    await editor.locator('.bw-local').click({ position: { x: 60, y: 40 } });
    await expectFrame(viewer, 'red');

    // The first driver can reclaim control using its remembered local pairing.
    await button(owner, 'Take control').click();
    await button(owner, 'Load and share live').click();
    await button(owner, 'Stop sharing').waitFor();
    await Promise.all([expectFrame(editor, 'green'), expectFrame(viewer, 'green')]);
    await button(owner, 'Stop sharing').click();
    await viewer.locator('#browse').waitFor({ state: 'hidden' });
    assert.deepEqual(unexpected, []);
    console.log('Live browser passed: video, input, popup links, address filtering, late join, cancellation, rejected pairing, handoff in both directions and stop.');
  } catch (error) {
    for (const page of pages) {
      console.error(await page.evaluate(() => {
        const source = document.querySelector('canvas.bw-local') || document.querySelector('#browse video');
        if (!source) return 'No browser surface';
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        ctx.drawImage(source, 0, 0, 100, 100);
        return { color: Array.from(ctx.getImageData(50, 50, 1, 1).data), frames: source.webkitDecodedFrameCount };
      }).catch(() => 'No frame'));
      console.error(await page.evaluate(() => ({
        status: document.getElementById('status-dot')?.dataset.status,
        activity: document.querySelector('#browse')?.innerText.slice(0, 130),
        page: document.querySelector('.bw-address input')?.value,
        toast: document.getElementById('toast')?.innerText,
      })).catch(() => 'No page'));
    }
    if (unexpected.length) console.error(unexpected);
    throw error;
  } finally {
    await browser?.close();
    await Promise.all(helpers.map(async helper => {
      if (helper.exitCode !== null || helper.signalCode !== null) return;
      const exited = once(helper, 'exit');
      helper.kill();
      await exited;
    }));
    for (const site of sites) site.close();
    await board?.close();
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--test-helper') {
  // Override only test DNS, inside each child, before launching the production helper.
  const fixturePort = process.argv.splice(2, 2)[1];
  const launch = chromium.launch.bind(chromium);
  chromium.launch = options => launch({
    ...options, args: [...options.args, '--no-proxy-server', '--host-resolver-rules=MAP board-check.test 127.0.0.1:' + fixturePort],
  });
  await import('./local-browser.ts');
} else {
  await run();
  // The app's shared file watcher outlives the preview server.
  process.exit(0);
}
