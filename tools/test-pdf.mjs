// Run with node --test tools/test-pdf.mjs. Use generated artwork and a private image store.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, after } from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

const dir = await mkdtemp(join(tmpdir(), 'brainboard-pdf-'));
after(() => rm(dir, { recursive: true, force: true }));
process.env.BRAINBOARD_DIR = dir;
const { putImage } = await import('../server/store.ts');
const { exportBoard } = await import('../server/export.ts');
const { documentFrames } = await import('../server/pdf.ts');
const source = createCanvas(918, 1188);
const ctx = source.getContext('2d');
ctx.fillStyle = 'white';
ctx.fillRect(0, 0, source.width, source.height);
ctx.fillStyle = 'black';
ctx.fillText('Small print', 24, 24);
const blob = await putImage(source.toBuffer('image/png'), 'image/png');
const sheets = Array.from({ length: 24 }, (_, i) => ({
  id: 'page' + i, type: 'image', blob, x: 0, y: 816 * i, w: 612, h: 792,
}));
const note = { id: 'side', type: 'text', x: -180, y: 70, w: 160, h: 28, fs: 16, color: 'ink', text: 'Margin note' };
const pen = { id: 'line', type: 'stroke', x: 20, y: 40, w: 110, h: 50, size: 3, color: 'blue', points: [0, 0, 110, 50] };
const board = { items: [...sheets, note, pen] };

async function open(t, opts) {
  const data = new Uint8Array(await exportBoard(board, 'pdf', opts));
  const task = getDocument({ data });
  t.after(() => task.destroy());
  return task.promise;
}

async function imageSizes(page) {
  const ops = await page.getOperatorList();
  return ops.argsArray.filter((_, i) => ops.fnArray[i] === OPS.paintImageXObject).map(args => args.slice(1));
}

test('legacy document keeps each source image, margin notes and the original page size', async t => {
  const pdf = await open(t, {});
  assert.equal(pdf.numPages, 24);
  const first = await pdf.getPage(1);
  assert.ok(first.view[2] >= 792);
  assert.equal((await first.getTextContent()).items.map(i => i.str).join(''), note.text);
  assert.deepEqual(await imageSizes(first), [[918, 1188]]);
  const last = await pdf.getPage(24);
  assert.deepEqual(last.view, [0, 0, 612, 792]);
  assert.deepEqual(await imageSizes(last), [[918, 1188]]);
});

test('one canvas still embeds each image at native resolution', async t => {
  const pdf = await open(t, { onePage: true });
  assert.equal(pdf.numPages, 1);
  const sizes = await imageSizes(await pdf.getPage(1));
  assert.equal(sizes.length, 24);
  assert.ok(sizes.every(([w, h]) => w === 918 && h === 1188));
});

test('an ordinary selection contains searchable text and vector ink without a bitmap', async t => {
  const pdf = await open(t, { ids: [note.id, pen.id] });
  const page = await pdf.getPage(1);
  assert.deepEqual(await imageSizes(page), []);
  assert.ok((await page.getOperatorList()).fnArray.includes(OPS.constructPath));
  assert.equal((await page.getTextContent()).items[0].str, note.text);
});

test('marked pages follow grid order and restore the point scale after fitting to the viewport', () => {
  const items = [3, 1, 2, 0].map(i => ({
    ...sheets[i], x: (i % 2) * 330, y: Math.floor(i / 2) * 420, w: 306, h: 396, pdfPage: { width: 612 },
  }));
  const frames = documentFrames({ items });
  assert.deepEqual(frames.map(f => [f.box.x, f.box.y, f.scale]), [[0, 0, 2], [330, 0, 2], [0, 420, 2], [330, 420, 2]]);
  items[0].x = 10;
  assert.deepEqual(documentFrames({ items }), []);
  assert.deepEqual(documentFrames({ items: sheets.map(it => ({ ...it, w: 792 })) }), []);
});
