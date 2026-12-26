// Two independent Chrome sessions on a disposable board. No real mic, speaker or STUN server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };
import { fixture } from './mcp-fixture.mjs';

const click = (page, action) => page.locator(`#voice [data-voice="${action}"]`).click();
const count = (page, total) => page.locator('#voice-details-count').filter({ hasText: `${total} in call` }).waitFor();

async function caller(page, name, muted) {
  const row = page.locator(`#voice-roster [data-muted="${muted}"]:not([data-caller="me"])`);
  await row.getByText(name, { exact: true }).waitFor();
  const state = muted ? '.voice-muted' : ':not(.voice-muted)';
  await page.locator(`#peer-avatars [aria-label="${name}"].in-voice${state}`).waitFor();
}

test('a guest joining, muting, leaving and reconnecting updates the open board and call', { timeout: 40000 }, async t => {
  const { origin } = await fixture(t, { vite: process.env.BRAINBOARD_TEST_BUILT !== '1' });
  const browser = await chromium.launch({ channel: 'chrome', args: [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio',
  ] });
  t.after(() => browser.close());
  const owner = await browser.newPage(), guest = await browser.newPage();
  for (const page of [owner, guest]) {
    page.setDefaultTimeout(6000);
    await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== origin, route => route.abort());
    await page.addInitScript(({ version, owner }) => {
      localStorage.setItem('bb-tour-done', '1');
      localStorage.setItem('bb-release-seen', version);
      if (owner) localStorage.setItem('bb-profile', JSON.stringify({ name: 'Alex', color: '#657690', chosen: true }));
      window.RTCPeerConnection = class extends RTCPeerConnection {
        constructor(options) { super({ ...options, iceServers: [] }); }
      };
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args);
          if (new URL(this.url).pathname === '/ws') window.boardSocket = this;
        }
      };
    }, { version: releases[0].version, owner: page === owner });
  }

  try {
    await owner.request.get(origin + '/api/session');
    const board = await owner.request.post(origin + '/api/boards', { data: { name: 'Workshop' } });
    assert.ok(board.ok());
    const { id } = await board.json();
    const invite = await owner.request.post(origin + '/api/boards/' + id + '/invites', { data: { access: 'link', role: 'viewer' } });
    assert.ok(invite.ok());
    const { token } = await invite.json();
    await owner.goto(origin + '/#' + id);
    await click(owner, 'details');
    await owner.locator('#voice-empty').waitFor();
    await guest.goto(origin + '/?invite=' + token + '#' + id);
    await guest.getByRole('textbox', { name: 'Your name' }).fill('Jo');
    await guest.getByRole('button', { name: 'Join board' }).click();
    const avatar = owner.locator('#peer-avatars [aria-label="Jo"]');
    await avatar.waitFor();

    // The owner can see the call start and end without joining or reopening the panel.
    await click(guest, 'join');
    await owner.locator('#voice-count').filter({ hasText: '1 in call' }).waitFor();
    await caller(owner, 'Jo', false);
    await click(guest, 'mic');
    await caller(owner, 'Jo', true);
    await click(guest, 'leave');
    await owner.locator('#voice-empty').waitFor();
    assert.ok(await owner.locator('#voice-count').isHidden());
    assert.ok(await avatar.evaluate(el => !el.classList.contains('in-voice')));

    await click(owner, 'join');
    await count(owner, 1);
    await click(guest, 'join');
    const both = async muted => {
      await Promise.all([count(owner, 2), count(guest, 2), caller(owner, 'Jo', muted), caller(guest, 'Alex', false)]);
    };
    await both(false);
    await click(guest, 'mic');
    await both(true);

    // A fresh server peer ID proves we did not read the old roster before reconnect.
    const old = await avatar.getAttribute('data-peer');
    await guest.evaluate(() => window.boardSocket.close());
    await owner.locator(`#peer-avatars [data-peer="${old}"]`).waitFor({ state: 'detached' });
    await both(true);
    await click(guest, 'leave');
    await count(owner, 1);

    // If the joiner's outbound connection goes silent, their local mic can
    // start even though nobody else has seen their join. Neither tab reloads.
    await guest.evaluate(() => {
      window.stuckSocket = window.boardSocket;
      window.stuckSocket.send = () => {};
    });
    await click(guest, 'join');
    await guest.waitForFunction(() => window.stuckSocket && window.boardSocket !== window.stuckSocket, null, { timeout: 10000 });
    await both(false);
    await click(guest, 'leave');
    await count(owner, 1);
    await click(owner, 'leave');
  } catch (error) {
    // Playwright navigation errors can include a private board or invite URL.
    if (error instanceof assert.AssertionError) throw error;
    const line = error.stack?.match(/test-voice-presence\.mjs:(\d+)/)?.[1];
    throw new Error(`Voice presence ${error.name} at line ${line ?? '?'}`);
  }
});
