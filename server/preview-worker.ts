// Runs only in the preview child. Never embed an original bitmap in a preview SVG.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { promises as fs } from 'node:fs';
import { exportBoard } from './export.ts';
import { COPIES_DIR, imageCopyPath, imageSize, readBoard, readImage, writeAtomic } from './store.ts';
import type { Job, Result } from './previews.ts';

async function makeCopies(id: string) {
  const sizes: (256 | 1024)[] = [];
  for (const size of [256, 1024] as const) {
    try { await fs.access(imageCopyPath(id, size)); } catch { sizes.push(size); }
  }
  if (!sizes.length) return;
  const original = await readImage(id);
  if (!original) return;
  const dims = imageSize(original.buf);
  // Bound native allocations before decoding. The browser can still load the
  // original for formats whose dimensions we cannot establish from the header.
  if (!dims || !dims.w || !dims.h || dims.w * dims.h > 40e6) return;
  const image = await loadImage(original.buf).catch(() => null);
  if (!image || !image.width || !image.height || image.width * image.height > 40e6) return;
  await fs.mkdir(COPIES_DIR, { recursive: true });
  for (const size of sizes) {
    const scale = Math.min(1, size / Math.max(image.width, image.height));
    const w = Math.max(1, Math.round(image.width * scale)), h = Math.max(1, Math.round(image.height * scale));
    const ctx = createCanvas(w, h).getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, w, h);
    await writeAtomic(imageCopyPath(id, size), ctx.canvas.toBuffer('image/png'));
  }
}

async function handle(job: Job): Promise<Result> {
  const { id, options } = job;
  if (!options) {
    await makeCopies(id);
    return {};
  }
  const board = await readBoard(id);
  if (!board || board.rev !== job.rev || board.updated !== job.updated) return { failed: true };
  let incomplete = false, bytes = 0, pixels = 0;
  const max = options.max!;
  const png = await exportBoard(board, 'png', {
    ...options,
    previewImage: async (blob, fraction) => {
      const size = max * fraction > 256 ? 1024 : 256;
      const file = imageCopyPath(blob, size);
      let buf = await fs.readFile(file).catch(() => null);
      if (!buf) {
        await makeCopies(blob);
        buf = await fs.readFile(file).catch(() => null);
      }
      const dims = buf && imageSize(buf);
      if (!buf || !dims) { incomplete = true; return null; }
      bytes += buf.length;
      pixels += dims.w * dims.h;
      if (bytes > 32 * 1024 * 1024 || pixels > 48e6) throw new Error('Preview too large');
      return { buf, mime: 'image/png' };
    },
  });
  return { png: Buffer.isBuffer(png) ? png : null, incomplete };
}

process.on('disconnect', () => process.exit());
process.on('message', async (job: Job) => {
  const result: Result = await handle(job).catch(() => ({ failed: true }));
  result.retire = process.memoryUsage.rss() > 256 * 1024 * 1024;
  process.send!(result);
});
