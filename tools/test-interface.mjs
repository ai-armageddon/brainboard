// Exercise the interface on a temporary board in the existing Chrome installation.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };
import { fixture, note } from './mcp-fixture.mjs';

test('tool and board selection stay aligned across themes, narrow layouts and reduced motion', { timeout: 40000 }, async t => {
  const f = await fixture(t, { vite: process.env.BRAINBOARD_TEST_BUILT !== '1' });
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce', colorScheme: 'dark' });
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', err => errors.push(err.name));
  await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== f.origin, route => route.abort());
  await page.addInitScript(version => {
    localStorage.setItem('bb-tour-done', '1');
    localStorage.setItem('bb-release-seen', version);
  }, releases[0].version);
  await page.goto(f.origin);
  await page.locator('#hint.show .welcome-mark').waitFor();
  const aligned = (bar, selected) => page.waitForFunction(([parent, child]) => {
    const el = document.querySelector(parent), active = el?.querySelector(child);
    if (!active?.offsetWidth) return false;
    const marker = getComputedStyle(el, '::before');
    return Math.abs(new DOMMatrix(marker.transform).m41 - active.offsetLeft) < 1 &&
      Math.abs(parseFloat(marker.width) - active.offsetWidth) < 1;
  }, [bar, selected]);
  for (const [width, height] of [[320, 640], [390, 844], [785, 680], [1024, 768], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await aligned('#toolbar', '[data-tool=select]');
    const collisions = await page.evaluate(() => {
      const visible = [...document.querySelectorAll('#toolbar,#undobar,#zoombar,#topbar,#collab,.hint-actions')]
        .filter(el => el.offsetWidth > 0);
      return visible.flatMap((el, i) => {
        const a = el.getBoundingClientRect();
        if (a.left < -1 || a.right > innerWidth + 1) return ['overflow ' + el.id];
        return visible.slice(i + 1).flatMap(next => {
          const b = next.getBoundingClientRect();
          return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom ? [el.id + '/' + next.id] : [];
        });
      });
    });
    assert.deepEqual(collisions, [], 'overlap at ' + width + 'px: ' + collisions.join(', '));
    await page.keyboard.press('p');
    await aligned('#toolbar', '[data-tool=pen]');
    assert.ok(await page.locator('#penbar').evaluate(pen => {
      const a = pen.getBoundingClientRect();
      const b = document.querySelector('#zoombar').getBoundingClientRect();
      return a.left >= 0 && a.right <= innerWidth && (a.bottom <= b.top || a.top >= b.bottom || a.right <= b.left);
    }), 'brush must clear zoom controls at ' + width + 'px');
    await page.locator('#toolbar [data-tool=select]').click();
    await aligned('#toolbar', '[data-tool=select]');
  }
  assert.equal(await page.evaluate(() => document.querySelector('#hint').getAnimations({ subtree: true }).length), 0);
  const ribbon = page.locator('.welcome-flow');
  const animationCount = () => ribbon.evaluate(el => el.getAnimations({ subtree: true }).length);
  const stillPath = await page.locator('.flow-lines').evaluate(el => getComputedStyle(el).d);
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' });
  await page.waitForFunction(() => document.querySelector('.flow-lines').getAnimations().length > 0);
  // Compare phases without depending on the browser's frame rate or mouse movement.
  const [first, later] = await ribbon.evaluate(el => {
    const loops = el.getAnimations({ subtree: true }).filter(a => a.effect.getTiming().iterations === Infinity);
    return [0, 1500].map(ms => {
      for (const loop of loops) loop.currentTime = ms;
      return {
        lines: getComputedStyle(el.querySelector('.flow-lines')).d,
        thread: getComputedStyle(el.querySelector('.flow-thread')).d,
        wash: getComputedStyle(el.querySelector('.flow-wash')).transform,
      };
    });
  });
  for (const part of ['lines', 'thread', 'wash']) assert.ok(first[part] !== later[part], part + ' should move');
  await page.mouse.move(350, 300);
  await page.waitForFunction(() => !!document.querySelector('.welcome-mark').style.getPropertyValue('--tilt-x'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await animationCount(), 0);
  assert.ok(await page.locator('.flow-lines').evaluate(el => getComputedStyle(el).d) === stillPath);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(() => document.querySelector('.flow-lines').getAnimations().length > 0);

  const res = await page.request.post(f.origin + '/api/boards', { data: { name: 'Review', items: [note('a', 'Agenda')] } });
  assert.ok(res.ok());
  await page.locator('#menu-btn').click();
  await page.locator('#menu [data-action=home]').click();
  await page.waitForFunction(() => document.querySelector('.home-recent img.preview-ready')?.naturalWidth > 0);
  await page.locator('.home-nav [data-page=friends]').click();
  await aligned('.home-nav', '[data-page=friends]');
  await page.locator('.home-nav [data-page=boards]').click();
  await aligned('.home-nav', '[data-page=boards]');
  await page.locator('.home-recent .home-card').click();
  await page.locator('#items .note').getByText('Agenda').waitFor();
  assert.ok(await page.locator('#hint').isHidden());
  assert.equal(await animationCount(), 0);
  assert.deepEqual(errors, []);
});
