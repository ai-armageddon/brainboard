import type { Box, ImageItem, Item } from './types.ts';

const right = (b: Box) => b.x + b.w;
const bottom = (b: Box) => b.y + b.h;

/** Old imports did not mark their pages. Only infer a run of regularly spaced, equal paper sheets. */
function legacyPages(images: ImageItem[]) {
  const groups = new Map<string, ImageItem[]>();
  for (const image of images) {
    const ratio = Math.min(image.w, image.h) / Math.max(image.w, image.h);
    if (![612 / 792, 1 / Math.SQRT2, 612 / 1008].some(r => Math.abs(r - ratio) < .002)) continue;
    const key = image.w + ':' + image.h;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(image);
  }
  const pages = [...groups.values()].sort((a, b) => b.length - a.length)[0];
  if (!pages || pages.length < 3) return [];
  const a = pages[0];
  const gaps: number[] = [];
  for (let i = 1; i < pages.length; i++) {
    const p = pages[i], prev = pages[i - 1];
    if (p.y === prev.y) gaps.push(p.x - right(prev));
    else if (p.x === a.x) gaps.push(p.y - bottom(prev));
    else return [];
  }
  return gaps.every(gap => gap > 0 && gap < a.h / 5 && Math.abs(gap - gaps[0]) < .01) ? pages : [];
}

/** Keep export settings and the server's page breaks in the same reading order. */
export function documentRows(items: Item[]) {
  const images = items.filter((it): it is ImageItem => it.type === 'image' && it.w > 0 && it.h > 0);
  const marked = images.filter(it => it.pdfPage);
  const pages = marked.length ? marked : legacyPages(images);
  if (!pages.length) return [];

  const rows: { y: number; end: number; pages: ImageItem[] }[] = [];
  for (const p of pages.sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.at(-1);
    if (!row || p.y >= row.end) rows.push({ y: p.y, end: bottom(p), pages: [p] });
    else if (p.y === row.y && p.x >= right(row.pages.at(-1)!)) {
      row.pages.push(p);
      row.end = Math.max(row.end, bottom(p));
    } else return []; // Freely rearranged or overlapping pages are safer as one board.
  }

  return rows;
}
