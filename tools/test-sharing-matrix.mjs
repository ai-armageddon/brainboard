// Every invitation mode and role, checked by what a guest can actually change.
// Chrome runs on a disposable origin. Clipboard writes stay in the test page.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };
import { fixture, note } from './mcp-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const noteEl = (page, id) => page.locator(`#items .note[data-id="${id}"]`);
const notes = page => page.locator('#items .note');
const badge = (page, text) => page.locator('#role-badge').getByText(text, { exact: true }).waitFor();
const content = 'Workshop agenda';
// Digits are not canvas shortcuts, so a viewer typing them cannot trigger another tool.
const edited = '24680', added = '13579', refused = '99999';
const settle = 1500; // Clients send edits after 40 ms.

async function signup(page, origin, name) {
  const user = { name, email: name.toLowerCase() + '@example.test', password: randomUUID() };
  const res = await page.request.post(origin + '/api/auth/signup', { data: user });
  assert.ok(res.ok());
  return user;
}

async function eventually(check, message) {
  for (const end = Date.now() + 6500; Date.now() < end; await delay(50)) if (await check()) return;
  assert.fail(message);
}

/** World coordinates, so panning or zooming does not count as an edit. */
const canvas = page => page.locator('#items .item').evaluateAll(els => els.map(el => ({
  id: el.dataset.id, text: el.querySelector('.txt')?.textContent,
  transform: el.style.transform, width: el.style.width, height: el.style.minHeight,
})));

// The same gestures are used for editors and viewers. Editors prove that they work.
async function typeInto(page, id, text) {
  await noteEl(page, id).dblclick();
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
}

async function drag(page, id) {
  const box = await noteEl(page, id).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 70, y - 50, { steps: 5 });
  await page.mouse.up();
}

async function addNote(page, text) {
  const box = await noteEl(page, 'agenda').boundingBox();
  await page.keyboard.press('n');
  await page.mouse.click(box.x + box.width * 2, box.y + box.height / 2);
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
}

async function remove(page, id) {
  await noteEl(page, id).click();
  await page.locator(`#items .note.selected[data-id="${id}"]`).waitFor();
  await page.keyboard.press('Delete');
}

function scenario(mode, role) {
  test(`${mode} access, ${role}`, { timeout: 90000 }, async t => {
    const f = await fixture(t);
    const browser = await chromium.launch({
      channel: 'chrome', args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
    t.after(() => browser.close());
    let step = 'setup', pageErrors = 0;
    async function visitor() {
      const page = await browser.newPage(); // a fresh browser context each time
      page.setDefaultTimeout(6500);
      page.on('pageerror', () => { pageErrors++; });
      await page.addInitScript(version => {
        localStorage.setItem('bb-tour-done', '1');
        localStorage.setItem('bb-release-seen', version);
        Object.defineProperty(navigator.clipboard, 'writeText', { value: async text => { window.testCopy = text; } });
      }, releases[0].version);
      return page;
    }
    try {
      const owner = await visitor(), guest = await visitor();
      await signup(owner, f.origin, 'Owner');
      const created = await owner.request.post(f.origin + '/api/boards', {
        data: { name: 'Planning meeting', items: [note('agenda', content)] },
      });
      assert.ok(created.ok());
      const { id } = await created.json();
      const stored = async () => {
        const res = await owner.request.get(f.origin + '/api/boards/' + id);
        assert.ok(res.ok());
        return (await res.json()).items;
      };
      const textOf = async item => (await stored()).find(i => i.id === item)?.text;
      const showsText = (page, item, text) => noteEl(page, item).getByText(text, { exact: true }).waitFor();
      const join = async (text, label) => {
        await guest.getByRole('textbox', { name: 'Your name' }).fill('Participant');
        await button(guest, 'Join board').click();
        await showsText(guest, 'agenda', text);
        await badge(guest, label);
      };
      await owner.goto(f.origin + '/#' + id);
      await showsText(owner, 'agenda', content);

      step = 'owner shares';
      const invited = mode === 'restricted' ? await signup(guest, f.origin, 'Avery') : null;
      await button(owner, 'Share').click();
      const form = owner.locator('#share .invite-form');
      await form.locator(`input[name=access][value=${mode}]`).check();
      await form.locator('[name=role]').selectOption(role);
      if (invited) await form.locator('[name=recipient]').fill(invited.email);
      await button(form, 'Create link').click();
      if (invited) await button(form, 'Confirm account').click();
      let pin;
      if (mode === 'pin') {
        const result = owner.locator('[data-pin-result]');
        pin = await result.locator('code[data-pin]').innerText();
        await button(result, 'Copy link').click();
        await button(result, 'Done').click();
      }
      await owner.waitForFunction(() => window.testCopy?.startsWith(location.origin + '/?invite='));
      const url = await owner.evaluate(() => window.testCopy);
      const closeShare = async () => {
        await owner.locator('#share .close').first().click();
        await owner.locator('#share').waitFor({ state: 'hidden' });
      };
      await closeShare();

      step = 'guest joins';
      await guest.goto(url);
      if (pin) {
        const gate = guest.locator('#overlay .invite-gate[data-required="pin"]');
        await gate.getByLabel('Board PIN').fill(pin);
        await button(gate, 'Open board').click();
      }
      await join(content, role === 'editor' ? 'Can edit' : 'View only');
      if (!invited) assert.ok(await guest.locator('#account-state').textContent() === 'Not signed in');

      /** Try every gesture as a viewer, then check that the connection was live throughout. */
      async function cannotEdit(ownerText) {
        await delay(settle); // Let any earlier edits and measurements finish.
        const before = { server: await stored(), owner: await canvas(owner), guest: await canvas(guest) };
        await typeInto(guest, 'agenda', refused);
        await drag(guest, 'agenda');
        await addNote(guest, refused);
        await remove(guest, 'agenda');
        await delay(settle);
        assert.deepEqual(await canvas(guest), before.guest, 'Guest canvas changed');
        assert.deepEqual(await canvas(owner), before.owner, 'Owner canvas changed');
        assert.deepEqual(await stored(), before.server, 'Server board changed');
        await typeInto(owner, 'agenda', ownerText);
        await showsText(guest, 'agenda', ownerText);
        await eventually(async () => await textOf('agenda') === ownerText, 'Owner edit was not stored');
        assert.equal(await notes(owner).count(), 1);
        assert.equal(await notes(guest).count(), 1);
      }

      let current = content;
      if (role === 'viewer') {
        step = 'viewer attempts edits';
        await cannotEdit(current = '11111');
        step = 'viewer reloads';
        await guest.reload();
        await join(current, 'View only');
      } else {
        step = 'editor changes text';
        await typeInto(guest, 'agenda', edited);
        await showsText(owner, 'agenda', edited);
        await eventually(async () => await textOf('agenda') === edited, 'Edited text was not stored');

        step = 'editor moves a note';
        const start = (await stored()).find(i => i.id === 'agenda');
        await drag(guest, 'agenda');
        let moved;
        await eventually(async () => {
          moved = (await stored()).find(i => i.id === 'agenda');
          return moved.x < start.x && moved.y < start.y;
        }, 'The move was not stored');

        step = 'editor adds a note';
        await addNote(guest, added);
        await notes(owner).getByText(added, { exact: true }).waitFor();
        await eventually(async () => (await stored()).some(i => i.text === added), 'The new note was not stored');
        const extra = (await stored()).find(i => i.text === added).id;

        step = 'both reload';
        await delay(settle);
        const saved = await canvas(owner);
        await owner.reload();
        await showsText(owner, 'agenda', edited);
        await showsText(owner, extra, added);
        assert.deepEqual(await canvas(owner), saved, 'Owner canvas changed after reload');
        await guest.reload();
        await join(edited, 'Can edit');
        await showsText(guest, extra, added);
        assert.deepEqual(await canvas(guest), saved, 'Guest canvas differs after reload');

        step = 'editor deletes a note';
        await remove(guest, extra);
        await noteEl(owner, extra).waitFor({ state: 'detached' });
        await eventually(async () => !(await stored()).some(i => i.id === extra), 'The deletion was not stored');

        step = 'owner downgrades the live editor';
        await button(owner, 'Share').click();
        await owner.locator('#share .invite-link [data-act=role]').selectOption('viewer');
        await badge(guest, 'View only');
        await closeShare();
        step = 'downgraded editor attempts edits';
        await cannotEdit(current = '22222');
      }

      step = 'owner revokes the live link';
      const beforeRevoke = await stored();
      await button(owner, 'Share').click();
      const row = owner.locator('#share .invite-link');
      await row.getByText('1 here now', { exact: true }).waitFor();
      await button(row, 'Revoke link').click();
      await button(row, 'Confirm').click();
      await guest.locator('#overlay .notice').getByRole('heading', { name: 'Your invite was revoked.', exact: true }).waitFor();
      await row.waitFor({ state: 'detached' });
      step = 'revoked guest reloads';
      await guest.reload();
      await guest.locator('#overlay .notice').getByRole('heading', { name: 'This invite link doesn’t work', exact: true }).waitFor();
      assert.equal(await notes(guest).count(), 0);
      assert.ok(!(await guest.locator('body').innerText()).includes(current), 'Revoked guest can still read the board');

      step = 'server restarts';
      await f.restart();
      assert.deepEqual(await stored(), beforeRevoke, 'Board changed across a server restart');
      assert.equal(pageErrors, 0, 'Uncaught browser errors');
    } catch (error) {
      // Playwright call logs can include a navigation URL, input value or entire invite row.
      if (error instanceof assert.AssertionError) throw error;
      const line = error.stack?.match(/test-sharing-matrix\.mjs:(\d+)/)?.[1];
      throw new Error(`Sharing matrix ${error.name} at line ${line ?? '?'} (${step})`);
    }
  });
}

// Cases share nothing: each has its own server, data directory and Chrome process.
describe('sharing matrix', { concurrency: 3 }, () => {
  for (const mode of ['restricted', 'pin', 'link']) for (const role of ['viewer', 'editor']) scenario(mode, role);
});
