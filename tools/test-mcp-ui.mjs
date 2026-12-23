// Real Chrome, disposable origins. The test intercepts clipboard writes so it cannot
// replace the user's clipboard or leak credentials in Playwright diagnostics.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };
import { fixture, read, success } from './mcp-fixture.mjs';

const byButton = (scope, name) => scope.getByRole('button', { name, exact: true });
async function visitor(t, browser, f, cookie, options = {}) {
  const context = await browser.newContext(options);
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: f.origin }]);
  await context.addInitScript(version => {
    localStorage.setItem('bb-tour-done', '1');
    localStorage.setItem('bb-release-seen', version);
    localStorage.setItem('bb-profile', JSON.stringify({ name: 'Tester', color: '#657690', chosen: true }));
    Object.defineProperty(navigator.clipboard, 'writeText', { value: async text => { window.testCopy = text; } });
  }, releases[0].version);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  return page;
}
async function open(page) {
  await byButton(page, 'Boards and menu').click();
  await byButton(page, 'Connect AI').click();
  const dialog = page.getByRole('dialog', { name: 'Connect AI', exact: true });
  await dialog.waitFor();
  await dialog.locator('[data-loading]').waitFor({ state: 'hidden' });
  return dialog;
}
const live = page => page.locator('#status-dot[data-status=live]').waitFor({ state: 'attached' });
const close = async (page, dialog) => {
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
};
const fits = async dialog => {
  const ok = await dialog.evaluate(el => {
    const body = el.querySelector('.agent-body');
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
      body.scrollWidth <= body.clientWidth + 1;
  });
  assert.ok(ok, 'Owner panel should fit without horizontal scrolling');
};

test('owner creates a scoped key, reviews a live proposal, undoes, and revokes it', { timeout: 50000 }, async t => {
  const f = await fixture(t, { vite: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await visitor(t, browser, f, f.owner);
  const peer = await visitor(t, browser, f, f.guest);
  const board = await f.create('Review draft');
  const { token: invite } = await f.api(f.owner, 'boards/' + board.id + '/invites', 'POST', { role: 'editor' });
  await page.goto(f.origin + '/#' + board.id);
  await live(page);
  const panel = await open(page);
  await fits(panel);
  assert.equal(await panel.getByLabel('Agent name').isVisible(), false);
  await panel.locator('summary').filter({ hasText: 'Codex' }).click();
  await byButton(panel, 'Copy Codex command').click();
  const command = await page.evaluate(() => window.testCopy);
  assert.equal(command, 'codex mcp add brainboard-remote --url ' + f.origin + '/mcp');
  await byButton(panel, 'Advanced · Create a manual key').click();
  assert.equal(await panel.getByLabel('Permission').inputValue(), 'viewer');
  assert.equal(await panel.getByLabel('Expires in').inputValue(), '7');
  await panel.getByLabel('Agent name').fill('Layout helper');
  await panel.getByLabel('Permission').selectOption('suggest');
  await panel.getByLabel('Expires in').selectOption('1');
  await byButton(panel, 'Create key').click();
  await byButton(panel, 'Copy key').click();
  const token = await page.evaluate(() => window.testCopy);
  assert.ok(token?.startsWith('bbmcp_'));
  assert.ok(!(await panel.getByLabel('Agent key').inputValue()).includes(token));
  await byButton(panel, 'Show').click();
  assert.ok((await panel.getByLabel('Agent key').inputValue()) === token);
  await byButton(panel, 'Hide').click();
  await byButton(panel, 'Done').click();
  await panel.getByText('Assign task', { exact: true }).click();
  await panel.getByLabel('Task for Layout helper').fill('Make an outline');
  await byButton(panel, 'Save task').click();
  await panel.getByText('Task · Assigned').waitFor();
  await byButton(panel, 'Pin to side').click();
  const side = page.getByRole('complementary', { name: 'Connect AI' });
  await side.waitFor();
  await fits(side);
  assert.ok((await side.boundingBox()).x > page.viewportSize().width / 2);
  await byButton(page, 'Boards and menu').click();
  await byButton(page, 'Connect AI').waitFor();
  const client = await f.connect(token);
  const task = JSON.parse((await success(client, 'read_task')).text);
  assert.equal(task.text, 'Make an outline');
  await success(client, 'report_progress', { id: task.id, status: 'working', note: 'Reading existing notes' });
  await side.getByText('Task · Working').waitFor();
  await byButton(page, 'Connect AI').click();
  await panel.getByText('Task · Working').click();
  await panel.getByText('Reading existing notes').waitFor();
  await close(page, panel);
  assert.ok(!(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.body.innerHTML, location.href]))).includes(token));
  await peer.goto(f.origin + '/?invite=' + invite + '#' + board.id);
  await byButton(peer, 'Join board').click();
  await live(peer);
  await byButton(peer, 'Boards and menu').click();
  assert.equal(await byButton(peer, 'Connect AI').count(), 0);
  await peer.keyboard.press('Escape');
  await success(client, 'add_items', { items: [{ type: 'note', text: 'Pending idea' }] });
  await page.locator('#share-btn.agent-pending').waitFor();
  await page.reload();
  await live(page);
  await page.locator('#share-btn.agent-pending').waitFor();
  assert.equal((await read(client)).items.length, 0);
  assert.equal(await peer.getByText('Pending idea').count(), 0);
  await byButton(page, 'Share').click();
  await page.locator('.agent-entry').click();
  await panel.getByText(/Awaiting review/).click();
  await panel.locator('.agent-diff').filter({ hasText: 'Pending idea' }).waitFor();
  await byButton(panel, 'Approve').click();
  await peer.getByText('Pending idea', { exact: true }).first().waitFor();
  await peer.locator('#cursors .cursor[data-peer="agent"]').getByText('AI · Layout helper').waitFor();
  await panel.getByText(/Layout helper · Applied/).waitFor();
  const undo = byButton(panel, 'Undo');
  if (!await undo.isVisible()) await panel.getByText(/Layout helper · Applied/).click();
  await undo.click();
  await peer.getByText('Pending idea', { exact: true }).first().waitFor({ state: 'hidden' });
  await panel.getByText('Changes undone.').waitFor();
  await success(client, 'add_items', { items: [{ type: 'text', text: 'Another suggestion' }] });
  await panel.getByText(/Awaiting review/).click();
  await byButton(panel, 'Reject').click();
  await panel.getByText('Suggestion rejected.').waitFor();
  assert.equal((await read(client)).items.length, 0);
  page.once('dialog', d => d.accept());
  await byButton(panel, 'Revoke').click();
  await panel.getByText('Key revoked.').waitFor();
  assert.equal((await f.rpc(token)).status, 401);
  await close(page, panel);
  await page.locator('#share').waitFor({ state: 'visible' });
});

test('a small dark screen can create and dismiss a key without leaking it on reopen', { timeout: 30000 }, async t => {
  const f = await fixture(t, { vite: true, local: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await visitor(t, browser, f, f.owner, { viewport: { width: 320, height: 610 }, colorScheme: 'dark' });
  await page.goto(f.origin);
  await page.locator('#status-dot[data-status=draft]').waitFor({ state: 'attached' });
  const dialog = await open(page);
  await fits(dialog);
  await byButton(dialog, 'Advanced · Create a manual key').click();
  await dialog.getByLabel('Agent name').fill('<img src=x onerror=alert(1)>');
  await byButton(dialog, 'Create key').click();
  await byButton(dialog, 'Copy key').waitFor();
  await dialog.getByText(/<img src=/).waitFor();
  assert.equal(await dialog.locator('img').count(), 0);
  await fits(dialog);
  await close(page, dialog);
  await open(page);
  await byButton(dialog, 'Revoke').waitFor();
  assert.equal(await byButton(dialog, 'Copy key').count(), 0);
  await fits(dialog);
  await close(page, dialog);
});
