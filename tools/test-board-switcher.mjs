// Disposable HTTP + WebSocket rooms. Run with npm run test:switcher and installed Chrome.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };

let temp, server, browser, origin;

before(async () => {
  temp = await mkdtemp(join(tmpdir(), 'brainboard-switch-'));
  Object.assign(process.env, {
    BRAINBOARD_DIR: join(temp, 'data'), BRAINBOARD_PUBLIC_URL: '', BRAINBOARD_ICE_SERVERS: '[]',
  });
  const { build, preview } = await import('vite');
  const config = { root: join(import.meta.dirname, '..'), build: { outDir: join(temp, 'dist') }, logLevel: 'error' };
  await build(config);
  server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ channel: 'chrome' });
});

after(async () => {
  await browser?.close();
  await server?.close();
  if (temp) await rm(temp, { recursive: true, force: true });
});

async function visitor(t, options = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const exceptions = [];
  page.on('pageerror', e => exceptions.push(e.message));
  t.after(async () => { await context.close(); assert.deepEqual(exceptions, []); });
  await context.addInitScript(version => {
    localStorage.setItem('bb-tour-done', '1');
    localStorage.setItem('bb-release-seen', version);
  }, releases[0].version);
  await page.request.get(origin + '/api/session');
  return page;
}

async function create(page, name) {
  const res = await page.request.post(origin + '/api/boards', { data: { name } });
  assert.ok(res.ok());
  return res.json();
}

async function active(page, board) {
  await page.waitForURL(url => url.hash === '#' + board.id);
  await page.locator('#status-dot[data-status=live]').waitFor({ state: 'attached' });
  await page.getByText(board.name, { exact: true }).and(page.locator('#board-name')).waitFor();
}

async function picker(page, key = 'q') {
  if (key) await page.keyboard.press(key);
  const dialog = page.getByRole('dialog', { name: 'Switch boards', exact: true });
  await dialog.waitFor();
  return dialog;
}

const options = dialog => dialog.getByRole('option');
const filter = dialog => dialog.getByRole('combobox', { name: 'Filter boards' });

async function choose(page, board) {
  const dialog = await picker(page);
  await filter(dialog).fill(board.name);
  await options(dialog).first().waitFor();
  await page.keyboard.press('Enter');
  await active(page, board);
}

test('recency wins over updates, filter by title only, alternate between boards and keep the camera', async t => {
  const p = await visitor(t);
  const a = await create(p, 'First sketch'), b = await create(p, 'Second sketch');
  const c = await create(p, 'Team notes');
  await p.goto(origin + '/#' + a.id);
  await active(p, a);
  await choose(p, b);
  await choose(p, c);
  await create(p, 'Newer but unopened');
  const special = await create(p, 'Sprint <b>4</b> & draft');
  const requests = [];
  p.on('request', req => requests.push(new URL(req.url()).pathname));
  const dialog = await picker(p);
  await options(dialog).nth(3).waitFor();
  assert.equal(await options(dialog).count(), 4);
  assert.deepEqual((await dialog.locator('[role=option] strong').allTextContents()).slice(0, 2), [b.name, a.name]);
  assert.match(await options(dialog).first().textContent(), /Previous/);
  assert.equal(await options(dialog).first().getAttribute('aria-selected'), 'true');
  await p.keyboard.press('ArrowUp');
  assert.equal(await filter(dialog).getAttribute('aria-activedescendant'), await options(dialog).last().getAttribute('id'));
  await p.keyboard.press('ArrowDown');
  await filter(dialog).fill('Draft SPRINT');
  assert.equal(await options(dialog).count(), 1);
  assert.equal(await dialog.locator('strong').textContent(), special.name);
  assert.equal(await dialog.locator('strong b').count(), 0);
  await filter(dialog).fill('no such board');
  await dialog.getByText('No matching boards').waitFor();
  await p.keyboard.press('Enter');
  assert.equal(await dialog.isVisible(), true);
  await p.keyboard.press('Escape');
  assert.equal(requests.filter(path => path === '/api/boards').length, 1);
  assert.equal(requests.filter(path => path === '/api/shared').length, 1);
  assert(!requests.some(path => path.includes('board-search')));
  await active(p, c);
  await p.getByRole('button', { name: 'Zoom in', exact: true }).click();
  // Wait for the animated zoom to finish, then leave before camera persistence debounces.
  await p.locator('#zoom-label').filter({ hasText: '125%' }).waitFor();
  await p.keyboard.press('Shift+q');
  await active(p, b);
  await p.keyboard.press('Shift+q');
  await active(p, c);
  assert.equal(await p.locator('#zoom-label').textContent(), '125%');
  await p.reload();
  await active(p, c);
  await p.keyboard.press('q');
  await p.keyboard.press('Enter');
  await active(p, b);
  await p.keyboard.press('Control+k');
  await p.getByRole('dialog', { name: 'Search Brainboard' }).waitFor();
  await p.keyboard.press('Escape');
  await p.locator('#switch-boards').click();
  await picker(p, '');
  await p.keyboard.press('Alt+b');
  await p.locator('#home').waitFor();
  await p.keyboard.press('Escape');
  await active(p, b);
  await p.locator('#menu-btn').click();
  const recent = p.locator('#board-list .board-row-name');
  await recent.nth(2).waitFor();
  const names = await recent.allTextContents();
  assert.equal(names.length, 3);
  assert.deepEqual(names.slice(0, 2), [c.name, a.name]);
  assert(!names.includes(b.name));
});

test('no auto-jump without history, no switching while writing or while another surface has focus', async t => {
  const p = await visitor(t);
  const a = await create(p, 'First board');
  await p.goto(origin + '/#' + a.id);
  await active(p, a);
  const dialog = await picker(p, 'Shift+q');
  await dialog.getByText('No other boards yet').waitFor();
  await p.keyboard.press('Escape');
  const b = await create(p, 'Another board');
  await picker(p, 'Shift+q');
  await options(dialog).first().waitFor();
  assert.equal(await options(dialog).first().locator('strong').textContent(), b.name);
  await p.keyboard.press('Escape');
  await p.locator('#board-name').dblclick();
  await p.locator('#board-name[contenteditable=true]').waitFor();
  await p.keyboard.press('q');
  await p.keyboard.press('Shift+q');
  assert.equal(await dialog.isVisible(), false);
  await p.keyboard.press('Escape');
  await p.locator('#viewport').dblclick({ position: { x: 210, y: 205 } });
  const text = p.locator('.txt.editing');
  await text.waitFor();
  await p.keyboard.press('q');
  await p.keyboard.press('Shift+Q');
  assert.equal(await text.textContent(), 'qQ');
  assert.equal(await dialog.isVisible(), false);
  await p.keyboard.press('Escape');
  await choose(p, b);
  await p.keyboard.press('Shift+q');
  await active(p, a);
  await p.locator('.txt').filter({ hasText: 'qQ' }).first().waitFor();
  await p.keyboard.press('Alt+b');
  await p.locator('#home').waitFor();
  await p.keyboard.press('q');
  assert.equal(await p.getByRole('searchbox', { name: 'Search boards', exact: true }).inputValue(), 'q');
  assert.equal(await dialog.isVisible(), false);
});

test('cancelling a delayed jump ignores late results, failures and archived boards', async t => {
  const p = await visitor(t);
  const a = await create(p, 'Past'), b = await create(p, 'Here');
  await p.goto(origin + '/#' + a.id);
  await active(p, a);
  await choose(p, b);
  const wait = Promise.withResolvers();
  const intercepted = p.waitForRequest(origin + '/api/shared');
  await p.route('**/api/shared', async route => {
    await wait.promise;
    await route.continue();
  }, { times: 1 });
  await p.keyboard.press('Shift+Q');
  await intercepted;
  await p.keyboard.press('Escape');
  wait.resolve();
  const dialog = await picker(p);
  await options(dialog).first().waitFor();
  await active(p, b);
  await p.keyboard.press('Escape');
  await p.route('**/api/shared', route => route.abort(), { times: 1 });
  await picker(p, 'Shift+Q');
  await dialog.getByText('Couldn’t load boards. Try again.').waitFor();
  assert.equal(await options(dialog).count(), 0);
  await p.keyboard.press('Escape');
  await active(p, b);
  assert.ok((await p.request.delete(origin + '/api/boards/' + a.id)).ok());
  await picker(p, 'Shift+Q');
  await dialog.getByText('No other boards yet').waitFor();
  await active(p, b);
});

test('a first edit is saved before the switcher replaces a blank draft', async t => {
  const p = await visitor(t);
  const saved = await create(p, 'Already saved');
  await p.goto(origin + '/');
  await p.locator('#status-dot[data-status=draft]').waitFor({ state: 'attached' });
  const release = Promise.withResolvers();
  await p.route('**/api/boards', async route => {
    if (route.request().method() === 'POST') await release.promise;
    await route.continue();
  });
  const creating = p.waitForRequest(r => r.method() === 'POST' && r.url() === origin + '/api/boards');
  await p.locator('#viewport').dblclick({ position: { x: 140, y: 162 } });
  await p.keyboard.type('keep this first edit');
  await p.keyboard.press('Escape');
  await creating;
  const dialog = await picker(p);
  await options(dialog).first().click();
  assert.equal(new URL(p.url()).hash, '');
  release.resolve();
  await active(p, saved);
  await p.keyboard.press('Shift+Q');
  await p.locator('.txt').filter({ hasText: 'keep this first edit' }).first().waitFor();
  assert.equal((await (await p.request.get(origin + '/api/boards')).json()).length, 2);
});

test('Shift-click and command search work with browser history storage disabled', async t => {
  const p = await visitor(t);
  const a = await create(p, 'Alpha'), b = await create(p, 'Beta');
  await p.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'bb-opened') throw new DOMException('No space', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await p.goto(origin + '/#' + a.id);
  await active(p, a);
  await choose(p, b);
  await p.locator('#switch-boards').click({ modifiers: ['Shift'] });
  await active(p, a);
  await p.keyboard.press('Control+k');
  await p.getByRole('combobox', { name: 'Search tools, boards and elements' }).fill('recent boards');
  await p.getByRole('option', { name: /Switch boards/ }).click();
  const dialog = await picker(p, '');
  await options(dialog).first().waitFor();
  assert.match(await options(dialog).first().textContent(), /Beta.*Previous/);
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#switch-boards').getAttribute('aria-expanded'), 'false');
  assert.equal(await p.locator('#search-results').textContent(), '');
});

test('returning to an older tab still lets the shortcut toggle the same two boards', async t => {
  const a = await visitor(t);
  const first = await create(a, 'Original'), middle = await create(a, 'Middle'), last = await create(a, 'Latest');
  await a.goto(origin + '/#' + first.id);
  await active(a, first);
  const b = await a.context().newPage();
  await b.goto(origin + '/#' + middle.id);
  await active(b, middle);
  await choose(b, last);
  await a.bringToFront();
  await a.keyboard.press('Shift+Q');
  await active(a, last);
  await a.keyboard.press('Shift+Q');
  await active(a, first);
  await active(b, last);
});

test('a shared board uses the right invite, private and revoked boards never come from history', async t => {
  const p = await visitor(t), owner = await visitor(t);
  const mine = await create(p, 'Mine');
  const hidden = await create(owner, 'Private elsewhere');
  const shared = await create(owner, 'Shared sketch');
  const invitePath = origin + '/api/boards/' + shared.id + '/invites';
  const invite = await owner.request.post(invitePath, { data: { role: 'viewer', label: 'Guest' } });
  assert.ok(invite.ok());
  const { token } = await invite.json();
  await p.goto(origin + '/#' + mine.id);
  await active(p, mine);
  const join = async () => {
    await p.getByRole('textbox', { name: 'Your name' }).fill('Alex');
    await p.getByRole('button', { name: 'Join board' }).click();
    await active(p, shared);
  };
  await p.goto(origin + '/?invite=' + token + '#' + shared.id);
  await join();
  await p.keyboard.press('Shift+q');
  await active(p, mine);
  assert.equal(new URL(p.url()).search, '');
  await p.evaluate(id => {
    const visits = JSON.parse(localStorage.getItem('bb-opened'));
    visits[id] = Date.now();
    localStorage.setItem('bb-opened', JSON.stringify(visits));
  }, hidden.id);
  const dialog = await picker(p);
  await options(dialog).first().waitFor();
  assert.equal(await options(dialog).count(), 1);
  assert.match(await options(dialog).first().textContent(), /Can view/);
  assert(!(await dialog.innerHTML()).includes(token));
  assert(!(await dialog.textContent()).includes(hidden.name));
  await options(dialog).first().click();
  await join();
  assert.equal(new URL(p.url()).searchParams.get('invite'), token);
  await p.keyboard.press('Shift+q');
  await active(p, mine);
  assert.ok((await owner.request.delete(invitePath + '/' + token)).ok());
  await picker(p);
  await dialog.getByText('No other boards yet').waitFor();
  assert.equal(await options(dialog).count(), 0);
});

test('switcher stays usable on a phone and a long title cannot cover it', async t => {
  const p = await visitor(t, { isMobile: true, hasTouch: true, viewport: { width: 375, height: 690 } });
  const a = await create(p, 'Very long design board '.repeat(3)), b = await create(p, 'Team notes');
  await p.goto(origin + '/#' + a.id);
  await active(p, a);
  const button = p.getByRole('button', { name: 'Switch boards', exact: true });
  await button.tap();
  const dialog = await picker(p, '');
  await options(dialog).first().waitFor();
  assert.equal(await filter(dialog).evaluate(el => el === document.activeElement), false);
  await options(dialog).first().tap();
  await active(p, b);
  await p.setViewportSize({ width: 785, height: 668 });
  await button.tap();
  await options(dialog).first().tap();
  await active(p, a);
  assert(await p.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect();
    return rect('topbar').right < rect('collab').left && rect('switch-boards').right < rect('collab').left;
  }));
  await picker(p);
  await options(dialog).first().waitFor();
  assert.equal(await filter(dialog).evaluate(el => el === document.activeElement), true);
});

test('a scratch tab stays open and keeps its unsaved work', async t => {
  const p = await visitor(t);
  const a = await create(p, 'Saved');
  await p.goto(origin + '/?scratch');
  await p.locator('#status-dot[data-status=draft]').waitFor({ state: 'attached' });
  await p.locator('#viewport').dblclick({ position: { x: 140, y: 162 } });
  await p.keyboard.type('scratch text');
  await p.keyboard.press('Escape');
  const dialog = await picker(p);
  const popup = p.waitForEvent('popup');
  await options(dialog).first().click();
  const next = await popup;
  await active(next, a);
  assert.equal(new URL(p.url()).search, '?scratch');
  assert.equal(await p.locator('.txt').first().textContent(), 'scratch text');
  assert.equal((await (await p.request.get(origin + '/api/boards')).json()).length, 1);
});
