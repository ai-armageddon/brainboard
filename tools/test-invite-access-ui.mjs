// Chrome on a disposable origin. Clipboard writes stay in the test page.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };
import { fixture, note } from './mcp-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const gate = (page, required) => page.locator(`#overlay .invite-gate[data-required="${required}"]`);
const content = 'Workshop agenda';
const title = 'Planning meeting';

function scenario(name, run) {
  test(name, { timeout: 45000 }, async t => {
    const f = await fixture(t, { vite: process.env.BRAINBOARD_TEST_BUILT !== '1' });
    const browser = await chromium.launch({ channel: 'chrome' });
    t.after(() => browser.close());
    async function visitor(options = {}) {
      const page = await browser.newPage(options); // a fresh browser context each time
      page.setDefaultTimeout(6500);
      await page.addInitScript(version => {
        localStorage.setItem('bb-tour-done', '1');
        localStorage.setItem('bb-release-seen', version);
        Object.defineProperty(navigator.clipboard, 'writeText', { value: async text => { window.testCopy = text; } });
      }, releases[0].version);
      return page;
    }
    try {
      const owner = await visitor();
      await signup(owner, f.origin, 'Owner');
      const res = await owner.request.post(f.origin + '/api/boards', {
        data: { name: title, items: [note('agenda', content)] },
      });
      assert.ok(res.ok());
      const { id } = await res.json();
      await owner.goto(f.origin + '/#' + id);
      await owner.locator('#items .note').getByText(content).waitFor();
      await button(owner, 'Share').click();
      const form = owner.locator('#share .invite-form');
      await form.waitFor();
      const access = mode => form.locator(`input[name=access][value=${mode}]`);
      const create = () => button(form, 'Create link').click();
      const link = async () => {
        await owner.waitForFunction(() => window.testCopy?.startsWith(location.origin + '/?invite='));
        const url = new URL(await owner.evaluate(() => window.testCopy));
        assert.ok(url.origin === f.origin && url.hash === '#' + id);
        assert.ok(url.searchParams.has('invite') && url.searchParams.size === 1);
        return url.href;
      };
      await run({ owner, form, access, create, link, visitor, f });
    } catch (error) {
      // Playwright call logs can include a navigation URL, input value or entire invite row.
      if (error instanceof assert.AssertionError) throw error;
      const line = error.stack?.match(/test-invite-access-ui\.mjs:(\d+)/)?.[1];
      throw new Error(`Invitation UI ${error.name} at line ${line ?? '?'}`);
    }
  });
}

async function signup(page, origin, name) {
  const user = { name, email: name.toLowerCase() + '@example.test', password: randomUUID() };
  const res = await page.request.post(origin + '/api/auth/signup', { data: user });
  assert.ok(res.ok());
  return { ...user, id: (await res.json()).user.id };
}

async function join(page, role) {
  const name = page.getByRole('textbox', { name: 'Your name' });
  await name.fill('Participant');
  await button(page, 'Join board').click();
  await page.locator('#items .note').getByText(content).waitFor();
  await page.locator('#role-badge').filter({ hasText: role }).waitFor();
}

scenario('restricted links require the invited account and resume after sign-in', async ({ owner, form, access, create, link, visitor, f }) => {
  const invited = await signup(await visitor(), f.origin, 'Avery');
  assert.ok(await access('restricted').isChecked());
  assert.equal(await form.locator('[name=role]').inputValue(), 'viewer');
  await form.locator('[name=recipient]').fill(invited.email);
  await create();
  const match = form.locator('[data-recipient-check]');
  await match.waitFor();
  assert.ok((await match.innerText()).includes(invited.id));
  assert.ok(!await owner.evaluate(() => window.testCopy), 'Email lookup must wait for confirmation');
  await button(form, 'Confirm account').click();
  const url = await link();

  const page = await visitor();
  await signup(page, f.origin, 'Blake');
  await page.goto(url);
  await gate(page, 'account').waitFor();
  const blocked = await page.locator('body').innerText();
  assert.ok(![title, content, invited.email, invited.name].some(s => blocked.includes(s)));
  await button(gate(page, 'account'), 'Sign out').click();
  await button(gate(page, 'signin'), 'Sign in').click();
  const login = page.locator('.auth-form');
  const email = button(login, 'Sign in with email');
  await email.click();
  assert.equal(await email.getAttribute('aria-expanded'), 'true');
  const address = login.getByLabel('Email', { exact: true });
  assert.ok(await address.evaluate(el => el === document.activeElement));
  await address.fill(invited.email);
  await login.getByLabel('Password').fill(invited.password);
  await button(login, 'Sign in').click();
  await join(page, 'View only');
});

scenario('PIN links separate the code from the URL and allow an anonymous editor to join', async ({ owner, form, access, create, link, visitor }) => {
  await access('pin').check();
  await form.locator('[name=role]').selectOption('editor');
  await create();
  const result = owner.locator('[data-pin-result]');
  const pin = await result.locator('code[data-pin]').innerText();
  assert.ok(/^\d{6}$/.test(pin));
  assert.ok(!await owner.evaluate(() => window.testCopy), 'The owner chooses which value to copy');
  await button(result, 'Copy PIN').click();
  assert.ok(await owner.evaluate(() => window.testCopy) === pin);
  await button(result, 'Copy link').click();
  const url = await link();
  await button(result, 'Done').click();
  await result.waitFor({ state: 'detached' });

  const page = await visitor({ colorScheme: 'dark', viewport: { width: 320, height: 640 } });
  await page.goto(url);
  const prompt = gate(page, 'pin');
  const field = prompt.getByLabel('Board PIN');
  await field.waitFor();
  assert.ok(await prompt.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.ok(!(await page.locator('body').innerText()).includes(content));
  await field.fill((pin[0] === '0' ? '1' : '0') + pin.slice(1));
  await button(prompt, 'Open board').click();
  await prompt.getByRole('alert').waitFor();
  await field.fill(pin);
  await field.press('Enter');
  await join(page, 'Can edit');
  assert.ok(page.url() === url);
  const fresh = await visitor();
  await fresh.goto(url);
  await gate(fresh, 'pin').waitFor();
  await owner.locator('#share .visitor .live-dot').waitFor();
  await button(owner, 'New PIN').click();
  await button(owner, 'Confirm new PIN').click();
  await result.waitFor();
  const next = await result.locator('code[data-pin]').innerText();
  assert.ok(/^\d{6}$/.test(next) && next !== pin);
  await owner.evaluate(() => { window.testCopy = null; });
  await button(result, 'Copy link').click();
  assert.ok(await link() === url);
  // Rotation should return the live editor to the prompt without a manual reload.
  await prompt.waitFor();
  assert.equal(await page.locator('#items .note').count(), 0);
  await field.fill(next);
  await button(prompt, 'Open board').click();
  await join(page, 'Can edit');
});

scenario('anyone with the link can join without an account or PIN', async ({ access, create, link, visitor }) => {
  await access('link').check();
  await create();
  const page = await visitor();
  await page.goto(await link());
  await join(page, 'View only');
  assert.ok(await page.locator('#account-state').textContent() === 'Not signed in');
});
