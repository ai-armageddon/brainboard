// node --test tools/test-arrows-ui.mjs · real Chrome with a disposable board.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };
import { fixture, note } from './mcp-fixture.mjs';

test('arrowheads are selectable, can change size and direction, and retain their style after reload', async t => {
  const f = await fixture(t, { vite: true });
  const board = await f.create('Connectors', [note('left', 'Start'), { ...note('right', 'End'), x: 440 }]);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const [name, value] = f.owner.split('=');
  await page.context().addCookies([{ name, value, url: f.origin }]);
  await page.addInitScript(version => {
    localStorage.setItem('bb-tour-done', '1');
    localStorage.setItem('bb-release-seen', version);
  }, releases[0].version);
  await page.goto(f.origin + '/#' + board.id);
  await page.locator('#status-dot[data-status=live]').waitFor({ state: 'attached' });
  await page.keyboard.press('c');
  await page.locator('#items [data-id=left]').dragTo(page.locator('#items [data-id=right]'));
  await page.locator('#ctxbar.show.arrow-tools').waitFor();
  await page.keyboard.press('Escape');

  const arrow = page.locator('#edges .edge .arrow');
  const bar = page.locator('#ctxbar');
  const width = await arrow.evaluate(el => el.getBBox().width);
  await arrow.click();
  await bar.locator('[data-color=red][aria-pressed=true]').waitFor();
  await page.keyboard.press('-');
  await bar.locator('[data-arrow-size=small][aria-pressed=true]').waitFor();
  await page.keyboard.press('Tab');
  await bar.locator('[data-arrow-size=small]:focus').waitFor();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await bar.locator('[data-arrow-size=medium][aria-pressed=true]').waitFor();
  await bar.locator('[data-arrow-size=large]').click();
  await page.waitForFunction(before => document.querySelector('#edges .arrow').getBBox().width > before, width);
  await bar.locator('[data-act=glow]').click();
  await page.locator('#edges .edge.glow').waitFor();
  assert.notEqual(await page.locator('#edges .edge').evaluate(el => getComputedStyle(el).filter), 'none');

  // In board coordinates the two notes leave a gap from x=200 to x=440.
  const direction = right => page.waitForFunction(right => {
    const head = document.querySelector('#edges .arrow').getBBox();
    return right ? head.x > 320 : head.x + head.width < 320;
  }, right);
  await direction(true);
  await bar.locator('[data-act=reverse]').click();
  await direction(false);
  await page.keyboard.press('Control+z');
  await direction(true);
  await page.keyboard.press('Control+Shift+z');
  await direction(false);

  await bar.locator('[data-act=both-ends]').click();
  await bar.locator('[data-act=reverse]:disabled').waitFor();
  // Wait for the client's debounced edit to reach the live room before leaving.
  let edge;
  for (let i = 0; i < 60; i++) {
    const { items } = await f.api(f.owner, 'boards/' + board.id);
    edge = items.find(item => item.type === 'edge');
    if (edge?.bothEnds) break;
    await delay(50);
  }
  assert.ok(edge?.bothEnds);
  assert.deepEqual([edge.from, edge.to, edge.color, edge.arrowSize], ['right', 'left', 'red', 'large']);
  await page.reload();
  await page.locator('#edges .edge.glow').waitFor();
  assert.ok(await arrow.evaluate(el => el.getBBox().width > 200), 'An arrowhead at each end spans the gap');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 320, height: 620 });
  await page.keyboard.press('Shift+1');
  await page.locator('#edges .hit').click();
  await bar.locator('[data-act=glow][aria-pressed=true]').waitFor();
  assert.ok(await bar.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth;
  }), 'Arrow controls fit on a phone');
  await bar.locator('[data-act=both-ends]').click();
  await bar.locator('[data-act=reverse]:enabled').waitFor();
  await bar.locator('[data-act=glow]').click();
  await page.locator('#edges .edge.glow').waitFor({ state: 'detached' });
});
