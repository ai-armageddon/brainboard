// Real Chrome, a disposable account and tabs sharing the same browser session.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };
import { fixture } from './mcp-fixture.mjs';

test('the board and Connect AI distinguish a guest profile from a signed-in account', { timeout: 40000 }, async t => {
  const f = await fixture(t, { vite: true });
  const user = { name: 'Avery <b>Stone</b> & Co', email: 'avery@example.test', password: randomUUID() };
  await f.api(f.owner, 'auth/signup', 'POST', user);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 320, height: 640 } });
  context.setDefaultTimeout(6500);
  await context.addInitScript(version => {
    localStorage.setItem('bb-tour-done', '1');
    localStorage.setItem('bb-release-seen', version);
    localStorage.setItem('bb-profile', JSON.stringify({ name: 'Guest name', color: '#657690', chosen: true }));
  }, releases[0].version);
  const setup = await context.newPage();
  await setup.goto(f.origin + '/connect/');
  const account = setup.locator('#account');
  const link = setup.getByRole('link', { name: 'Sign in', exact: true });
  await account.filter({ hasText: 'Not signed in' }).waitFor();
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), '/?signin=1');

  const other = await context.newPage();
  await other.goto(f.origin);
  const otherState = other.locator('#account-state');
  await otherState.filter({ hasText: 'Not signed in' }).waitFor();
  const page = await context.newPage();
  await page.goto(f.origin);
  const bar = page.locator('#collab');
  const status = bar.locator('#account-state');
  const signIn = bar.getByRole('button', { name: 'Sign in', exact: true });
  const fits = () => bar.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1;
  });
  await status.filter({ hasText: 'Not signed in' }).waitFor();
  assert.equal(await bar.locator('#account-name').textContent(), 'Guest name');
  assert.ok(await fits(), 'Guest controls fit on a phone');
  await page.getByRole('button', { name: 'Pen', exact: true }).click();
  await page.locator('#penbar').waitFor();
  assert.ok(await page.locator('#penbar').evaluate(el =>
    el.getBoundingClientRect().bottom <= document.querySelector('#collab').getBoundingClientRect().top));
  await page.keyboard.press('Escape');
  await signIn.click();
  const form = page.locator('.auth-form');
  const useEmail = form.locator('[data-act=email]');
  if (await useEmail.isVisible()) await useEmail.click();
  await form.getByLabel('Email').fill(user.email);
  await form.getByLabel('Password').fill(user.password);
  await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  await status.filter({ hasText: /^Signed in$/ }).waitFor();
  assert.ok(await fits(), 'Signed-in controls fit on a phone');
  assert.ok(!await signIn.isVisible());
  await other.evaluate(() => window.dispatchEvent(new Event('focus')));
  await otherState.filter({ hasText: /^Signed in$/ }).waitFor();
  assert.equal(await other.locator('#account-name').textContent(), user.name);

  await page.setViewportSize({ width: 1280, height: 760 });
  await page.reload();
  await status.filter({ hasText: /^Signed in$/ }).waitFor();
  assert.equal(await bar.locator('#account-name').textContent(), user.name);
  assert.ok(!(await bar.textContent()).includes(user.email));
  await bar.getByRole('button', { name: 'Edit your profile' }).click();
  await page.locator('#peer-pop').getByText('Signed in as ' + user.name, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Boards and menu' }).click();
  await page.getByRole('button', { name: 'Connect AI', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Connect AI', exact: true });
  await panel.getByText('Signed in as ' + user.name, { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Sign in' }).count(), 0);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  await setup.evaluate(() => window.dispatchEvent(new Event('focus')));
  await account.filter({ hasText: 'Signed in as ' + user.name }).waitFor();
  assert.ok(!await link.isVisible());
  assert.equal(await account.locator('b').count(), 0, 'The display name is plain text');

  await page.getByRole('button', { name: 'Boards and menu' }).click();
  assert.equal(await page.locator('#menu-account').textContent(), 'Signed in as ' + user.name);
  await page.locator('#menu [data-action=account]').filter({ hasText: 'Sign out' }).click();
  // This is now a saved account board. Preserve its URL behind the sign-in
  // prompt until the visitor explicitly chooses a blank board.
  const notice = page.locator('#overlay .private-board');
  await notice.getByText('Not signed in', { exact: true }).waitFor();
  await notice.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
  await notice.getByRole('button', { name: 'Start a new board instead' }).click();
  await status.filter({ hasText: 'Not signed in' }).waitFor();
  await signIn.waitFor();
  await setup.evaluate(() => window.dispatchEvent(new Event('focus')));
  await account.filter({ hasText: 'Not signed in' }).waitFor();
  await link.waitFor();
  await other.evaluate(() => window.dispatchEvent(new Event('focus')));
  await otherState.filter({ hasText: 'Not signed in' }).waitFor();
  assert.equal(await other.locator('#account-name').textContent(), 'Guest name');
});
