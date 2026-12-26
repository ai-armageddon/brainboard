// Local Chrome and an isolated live board. Simulate missed updates without
// changing the host network or using a real microphone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };
import { fixture, note } from './mcp-fixture.mjs';

async function setup(t) {
  const f = await fixture(t, { vite: process.env.BRAINBOARD_TEST_BUILT !== '1' });
  const { id } = await f.create('Voice check', [note('start', 'First draft')]);
  const { token } = await f.api(f.owner, 'boards/' + id + '/invites', 'POST', { role: 'editor', access: 'link' });
  const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== f.origin, route => route.abort());
  const [name, value] = f.owner.split('=');
  await page.context().addCookies([{ name, value, url: f.origin }]);
  await page.addInitScript(version => {
    localStorage.setItem('bb-tour-done', '1');
    localStorage.setItem('bb-release-seen', version);
    localStorage.setItem('bb-profile', JSON.stringify({ name: 'Owner', color: '#657690', chosen: true }));
    window.connections = 0;
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        if (new URL(this.url).pathname !== '/ws') return;
        this.number = ++window.connections;
        window.boardSocket = this;
        this.addEventListener('message', event => {
          if (window.stalled === this.number || window.inboundStall === this.number) {
            event.stopImmediatePropagation();
          } else if (window.missPeer && JSON.parse(event.data).t === 'peer') {
            event.stopImmediatePropagation();
            window.missPeer = false;
          } else if (JSON.parse(event.data).t === 'voice-sync') {
            window.rosterChecked = true;
          }
        });
      }
      send(data) {
        if (window.stalled === this.number) return;
        super.send(data);
      }
    };
  }, releases[0].version);
  await page.goto(f.origin + '/#' + id).catch(() => assert.fail('Could not open the local voice test board'));
  await page.locator('#status-dot[data-status=live]').waitFor({ state: 'attached' });
  const guest = await f.joinBoard(id, f.guest, token);
  await page.locator('#peer-avatars .avatar').waitFor();
  const voice = async (on, muted = true) => {
    guest.messages.length = 0;
    guest.send({ t: 'voice', on, muted });
    await t.waitFor(() => assert.ok(guest.messages.some(m => m.t === 'peer' && !!m.peer.voice === on)));
  };
  return { page, voice, f, id, guest };
}

test('returning to the tab repairs a stale call roster and muted state without a reload', async t => {
  const { page, voice } = await setup(t);
  await page.getByRole('button', { name: 'Voice chat details' }).click();
  await page.waitForFunction(() => window.rosterChecked);
  await page.evaluate(() => { window.missPeer = true; });
  await voice(true);
  await page.waitForFunction(() => !window.missPeer);
  assert.ok(await page.locator('#voice-count').isHidden());
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('#voice-count').filter({ hasText: '1 in call' }).waitFor();
  await page.locator('#voice-roster li[data-muted=true]').waitFor();
  await page.evaluate(() => { window.missPeer = true; });
  await voice(false);
  await page.waitForFunction(() => !window.missPeer);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('#voice-empty').waitFor();
  assert.equal(await page.evaluate(() => window.connections), 1);
});

test('the open board catches a missed join even without a click or focus change', async t => {
  const { page, voice } = await setup(t);
  await page.evaluate(() => { window.missPeer = true; });
  await voice(true, false);
  await page.waitForFunction(() => !window.missPeer);
  assert.ok(await page.locator('#voice-count').isHidden());
  await page.locator('#voice-count').filter({ hasText: '1 in call' }).waitFor({ timeout: 14000 });
  assert.equal(await page.evaluate(() => window.connections), 1);
});

test('Share updates the visitor and moderation control while the dialog stays open', async t => {
  const { page, voice } = await setup(t);
  await page.locator('#share-btn').click();
  const label = page.locator('#share .visitor [data-call-peers]');
  const mute = page.locator('#share [data-mute-all]');
  await label.filter({ hasText: 'Here now' }).waitFor();
  assert.ok(await mute.isHidden());
  await voice(true, false);
  await label.filter({ hasText: 'In call' }).waitFor();
  await mute.waitFor();
  await voice(true, true);
  await mute.waitFor({ state: 'hidden' });
  assert.equal(await label.innerText(), 'In call');
  await voice(false);
  await label.filter({ hasText: 'Here now' }).waitFor();
});

async function editNote(page) {
  await page.locator('#items .note').dblclick();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Offline draft');
  await page.keyboard.press('Escape');
  await page.locator('#items').getByText('Offline draft', { exact: true }).waitFor();
}

test('a lost acknowledgement does not replay an edit over a newer one', async t => {
  const { page, guest } = await setup(t);
  await page.evaluate(() => { window.inboundStall = 1; });
  await editNote(page);
  await t.waitFor(() => assert.ok(guest.messages.some(m => m.t === 'ops' && m.ops.some(op => op.item?.text === 'Offline draft'))));
  guest.send({ t: 'ops', seq: 1, ops: [{ k: 'put', item: note('start', 'Newer guest edit') }] });
  await t.waitFor(() => assert.ok(guest.messages.some(m => m.t === 'ack')));
  await page.evaluate(() => window.boardSocket.close());
  await page.locator('#items').getByText('Newer guest edit').waitFor();
});

test('an unresponsive board connection recovers with the new caller and both people’s edits', { timeout: 30000 }, async t => {
  const { page, voice, f, id, guest } = await setup(t);
  await page.evaluate(() => { window.stalled = 1; });
  await voice(true);
  assert.ok(await page.locator('#voice-count').isHidden());
  await editNote(page);
  guest.send({ t: 'ops', seq: 1, ops: [{ k: 'put', item: { ...note('extra', 'Guest note'), x: 280 } }] });
  await t.waitFor(() => assert.ok(guest.messages.some(m => m.t === 'ack')));
  await page.getByRole('button', { name: 'Voice chat details' }).click();
  await page.locator('#voice-roster li[data-muted=true]').waitFor({ timeout: 13000 });
  await page.locator('#items').getByText('Guest note').waitFor();
  assert.ok(await page.evaluate(() => window.connections > 1));
  await t.waitFor(async () => {
    const board = await f.api(f.owner, 'boards/' + id);
    assert.deepEqual(board.items.map(i => i.text).sort(), ['Guest note', 'Offline draft']);
  });
});
