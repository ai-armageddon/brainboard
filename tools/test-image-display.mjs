import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displaySize } from '../src/image-display.ts';

const page = { x: 0, y: 0, w: 612, h: 792 };
const size = (z, ratio = 1, box = page, x = 0, y = 0) => displaySize(box, { x, y, z }, 1280, 800, ratio);

test('fit, reading and close zoom choose copies by physical pixels', () => {
  assert.equal(size(0.03, 3), 256);
  assert.equal(size(0.25), 256);
  assert.equal(size(0.25, 2), 1024);
  assert.equal(size(1), 1024);
  assert.equal(size(1, 2), undefined);
  assert.equal(size(2), undefined);
  assert.equal(size(1, 2, { ...page, w: 512, h: 100 }), 1024);
});

test('panning releases distant images and preloads near the viewport', () => {
  const distant = { ...page, y: 18000 };
  assert.equal(size(1, 1, distant), null);
  assert.equal(size(1, 1, distant, 0, -17100), 1024);
  assert.equal(size(1, 1, page, 0, -17100), null);
  assert.equal(size(0.03, 2, distant), 256);
  assert.equal(size(1, 1, page, -1000), null);
  assert.equal(size(1, 1, page, 1600), null);
});
