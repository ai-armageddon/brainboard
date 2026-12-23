// node --test tools/test-arrow-export.mjs
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { edgeGeom } from '../src/geometry.ts';
import { validOp } from '../src/ops.ts';

const dir = await mkdtemp(join(tmpdir(), 'brainboard-arrows-'));
after(() => rm(dir, { recursive: true, force: true }));
process.env.BRAINBOARD_DIR = dir;
const { exportBoard } = await import('../server/export.ts');
const { boardSvg, PALETTE } = await import('../server/render.ts');

const left = { type: 'shape', shape: 'rect', id: 'a', x: 0, y: 0, w: 60, h: 80, text: '', color: 'ink', fs: 16 };
const right = { ...left, id: 'b', x: 260 };
const edge = { type: 'edge', id: 'e', from: 'a', to: 'b', color: 'red', fs: 14, sw: 2, label: '' };

test('existing arrows keep their ink and gain the medium size without rewriting saved items', async () => {
  const legacy = Object.freeze({ ...edge, color: 'blue' });
  const g = edgeGeom(left, right, legacy);
  assert.deepEqual(g, edgeGeom(left, right, { ...legacy, arrowSize: 'medium' }));
  assert.ok(g.width > legacy.sw);
  const { svg } = await boardSvg({ items: [left, right, legacy] });
  assert.ok(svg.includes(`d="${g.arrow}" fill="${PALETTE.light.ink.blue}"`));
  const valid = style => validOp({ k: 'put', item: { ...legacy, ...style } });
  assert.ok(valid({}) && valid({ arrowSize: 'large', bothEnds: true, glow: true }));
  assert.ok(!valid({ arrowSize: 'other' }) && !valid({ bothEnds: 1 }) && !valid({ glow: 'false' }));
});

// Read the exported pixels at board scale. Including the 40-unit margins, the gap spans x=100…300.
async function measure(format, style) {
  const board = { items: [left, right, { ...edge, ...style }] };
  const bytes = await exportBoard(board, format, { scale: 1, theme: 'dark' });
  const ctx = createCanvas(400, 160).getContext('2d');
  if (format === 'png') {
    ctx.drawImage(await loadImage(bytes), 0, 0);
  } else {
    const task = getDocument({ data: new Uint8Array(bytes) });
    try {
      const page = await (await task.promise).getPage(1);
      assert.ok(!(await page.getOperatorList()).fnArray.includes(OPS.paintImageXObject));
      await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: 4 / 3 }) }).promise;
    } finally { await task.destroy(); }
  }
  const pixels = ctx.getImageData(0, 0, 400, 160).data;
  // Measure the vertical span of red ink, ignoring white shapes and the dark canvas.
  function span(start, end, threshold = 80) {
    const rows = new Set();
    for (let x = start; x < end; x++) for (let y = 0; y < 160; y++) {
      const i = (y * 400 + x) * 4;
      if (pixels[i] - pixels[i + 1] > threshold) rows.add(y);
    }
    return rows.size;
  }
  return { left: span(100, 150), right: span(250, 300), shaft: span(190, 210), halo: span(190, 210, 2) };
}

for (const format of ['png', 'pdf']) {
  test(`${format} preserves arrow size, direction and optional glow`, async () => {
    const plain = await measure(format, {});
    assert.ok(plain.shaft > 0 && plain.right > plain.shaft && plain.left === plain.shaft);
    const large = await measure(format, { arrowSize: 'large', bothEnds: true, glow: true });
    assert.ok(large.left > plain.right && large.right > plain.right);
    assert.ok(large.shaft > plain.shaft);
    assert.ok(large.halo > large.shaft * 2 && large.halo > plain.halo);
  });
}

test('full exports include labels beside a short vertical arrow while screenshots retain their crop', async t => {
  const board = { items: [left, { ...right, x: 0, y: 120 }, { ...edge, bothEnds: true, label: 'Send for review' }] };
  const { box } = await boardSvg(board);
  assert.ok(box.x + box.w > 170, 'leave room for the label to the right of the arrow');
  const frame = { x: 0, y: 0, w: 60, h: 200 };
  assert.deepEqual((await boardSvg(board, { frame })).box, frame);
  const task = getDocument({ data: new Uint8Array(await exportBoard(board, 'pdf')) });
  t.after(() => task.destroy());
  const page = await (await task.promise).getPage(1);
  assert.ok(Math.abs(page.view[2] - box.w * .75) <= 1);
});
