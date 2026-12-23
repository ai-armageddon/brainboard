import { loadImage, Path2D, PDFDocument, type SKRSContext2D } from '@napi-rs/canvas';
import { edgeGeom, inkPath, intersects, shapePath, unionBox } from '../src/geometry.ts';
import { documentRows } from '../src/pdf-pages.ts';
import { linkUrl, textSpans } from '../src/text-runs.ts';
import { cornerRadius, FONTS, TEXT_HIGHLIGHT, type Box, type EdgeItem, type NodeItem, type TextualItem } from '../src/types.ts';
import { isEdge, isNode, SHAPE_TEXT_W, wrapLines } from './agent.ts';
import { ARROW_GLOW, exportBounds, inlineInk, PALETTE, type Theme } from './render.ts';
import { readImage, type Board } from './store.ts';

interface PdfFrame { box: Box; scale: number }
const right = (b: Box) => b.x + b.w;
const bottom = (b: Box) => b.y + b.h;

/** Split at the gutters, extending pages to keep side notes, extra images and crossing ink. */
export function documentFrames(board: Board): PdfFrame[] {
  const rows = documentRows(board.items);
  if (!rows.length) return [];
  const nodes = board.items.filter(isNode);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const content: Box[] = [...nodes];
  for (const item of board.items) {
    if (item.type !== 'edge') continue;
    const a = byId.get(item.from), b = byId.get(item.to);
    if (!a || !b) continue;
    content.push(unionBox([a, b]));
    if (item.label) content.push(edgeGeom(a, b, item).labelBox);
  }
  const bounds = unionBox(content);
  const frames: PdfFrame[] = [];
  let top = bounds.y - 40;
  for (const [i, row] of rows.entries()) {
    const stop = rows[i + 1] ? (row.end + rows[i + 1].y) / 2 : bottom(bounds) + 40;
    let left = bounds.x - 40;
    for (const [j, page] of row.pages.entries()) {
      const next = row.pages[j + 1];
      const end = next ? (right(page) + next.x) / 2 : right(bounds) + 40;
      const cell = { x: left, y: top, w: end - left, h: stop - top };
      const area = unionBox(content.filter(n => intersects(n, cell)));
      const pad = page.h * .025;
      const x = area.x < page.x ? Math.max(left, area.x - pad) : page.x;
      const y = area.y < page.y ? Math.max(top, area.y - pad) : page.y;
      const x2 = right(area) > right(page) ? Math.min(end, right(area) + pad) : right(page);
      const y2 = bottom(area) > bottom(page) ? Math.min(stop, bottom(area) + pad) : bottom(page);
      const width = page.pdfPage?.width;
      const scale = width && Number.isFinite(width) && width > 0 ? width / page.w : 1;
      frames.push({ box: { x, y, w: x2 - x, h: y2 - y }, scale });
      left = end;
    }
    top = stop;
  }
  return frames;
}

// Prefer static faces so PDF readers can extract the embedded glyphs reliably.
const FONT = 'Helvetica, Arial, "DejaVu Sans", sans-serif';
type Palette = typeof PALETTE[Theme];

// Measure styled fragments before centering each line. Keep actual text in the PDF so it
// stays sharp, searchable and selectable independently of the images behind it.
function drawText(ctx: SKRSContext2D, item: TextualItem | EdgeItem, box: Box, palette: Palette) {
  const { fs } = item;
  const text = item.type === 'edge' ? item.label : item.text;
  if (!text || !(fs > 0)) return;
  const centered = item.type === 'shape' || item.type === 'edge';
  const pad = item.type === 'note' ? 1.05 * fs : .15 * fs;
  const width = item.type === 'shape' ? box.w * SHAPE_TEXT_W[item.shape] - 1.4 * fs : box.w - 2 * pad;
  const lines = item.type === 'edge' || (item.type === 'text' && !item.boxed) ? text.split('\n') : wrapLines(text, fs, width);
  const spans = [...textSpans(text, item.runs)];
  const spacing = item.type === 'text' ? 1.25 : item.type === 'edge' ? 1.3 : 1.38;
  const ink = item.type === 'text' ? inlineInk(item.color, palette) : item.type === 'edge' ? palette.label : palette.text;
  let offset = 0;
  const rows = lines.map(line => {
    const start = text.indexOf(line, offset), end = start + line.length;
    offset = text[end] === '\n' ? end + 1 : end;
    let length = 0, height = fs;
    const pieces = [];
    for (const span of spans) {
      if (span.start >= end) break;
      if (span.end <= start) continue;
      const value = text.slice(Math.max(start, span.start), Math.min(end, span.end));
      const run = span.style;
      const size = run.sizeScale && Number.isFinite(run.sizeScale) && run.sizeScale > 0 ? fs * run.sizeScale : fs;
      const face = run.font && run.font !== 'geist' && Object.hasOwn(FONTS, run.font) ? FONTS[run.font][1] : FONT;
      ctx.font = `${run.bold ? 700 : item.type === 'note' ? 400 : 500} ${size}px ${face}`;
      const advance = ctx.measureText(value).width;
      const href = linkUrl(run.href);
      pieces.push({ value, run, href, size, font: ctx.font, advance });
      length += advance;
      height = Math.max(height, size);
    }
    return { pieces, length, height };
  });
  const total = rows.reduce((h, row) => h + row.height * spacing, 0);
  const lineStep = item.type === 'text' && item.boxed && box.h > 0 ? Math.min(spacing, box.h * spacing / total) : spacing;
  let y = box.y + (centered ? (box.h - total) / 2 : item.type === 'note' ? fs * .95 : 0);
  for (const row of rows) {
    const fit = Math.min(1, Math.max(1, width) / (row.length || 1));
    let x = box.x + (centered ? (box.w - row.length * fit) / 2 : pad);
    const baseline = y + row.height;
    for (const { value, run, href, size, font, advance } of row.pieces) {
      const w = advance * fit;
      if (run.highlight) {
        ctx.fillStyle = TEXT_HIGHLIGHT;
        ctx.fillRect(x, baseline - size, w, size * 1.2);
      }
      ctx.font = font;
      ctx.fillStyle = inlineInk(run.color, palette) ?? (href ? palette.ink.blue : ink ?? palette.text);
      ctx.fillText(value, x, baseline, w);
      if (run.underline || href) ctx.fillRect(x, baseline + size * .1, w, size * .06);
      if (href) ctx.annotateLinkUrl(x, baseline - size, x + w, baseline + size * .2, href);
      x += w;
    }
    y += row.height * lineStep;
  }
}

async function drawNode(ctx: SKRSContext2D, it: NodeItem, p: Palette) {
  ctx.save();
  ctx.translate(it.x, it.y);
  switch (it.type) {
    case 'image': {
      const image = await readImage(it.blob);
      ctx.beginPath();
      ctx.roundRect(0, 0, it.w, it.h, cornerRadius(it));
      ctx.clip();
      ctx.fillStyle = p.placeholder;
      ctx.fillRect(0, 0, it.w, it.h);
      if (image) {
        const source = await loadImage(image.buf);
        const factor = Math.max(it.w / source.width, it.h / source.height);
        const w = source.width * factor, h = source.height * factor;
        ctx.drawImage(source, (it.w - w) / 2, (it.h - h) / 2, w, h);
      }
      break;
    }
    case 'stroke': {
      const path = new Path2D(inkPath(it));
      if (it.outline) {
        ctx.fillStyle = p.ink[it.color];
        ctx.fill(path, 'evenodd');
      } else {
        ctx.strokeStyle = p.ink[it.color];
        ctx.lineWidth = it.size;
        ctx.stroke(path);
      }
      break;
    }
    case 'shape': {
      ctx.lineWidth = it.fs / 8;
      const path = new Path2D(shapePath(it.shape, it.w, it.h, ctx.lineWidth / 2));
      ctx.fillStyle = p.fill[it.color];
      ctx.strokeStyle = p.ink[it.color];
      ctx.fill(path);
      ctx.stroke(path);
      break;
    }
    case 'note':
      ctx.beginPath();
      ctx.roundRect(0, 0, it.w, it.h, it.fs * .08);
      ctx.fillStyle = p.fill[it.color];
      ctx.lineWidth = 1;
      ctx.strokeStyle = p.noteEdge;
      ctx.fill();
      ctx.stroke();
      break;
  }
  ctx.restore();
  if (it.type !== 'image' && it.type !== 'stroke') drawText(ctx, it, it, p);
}

/** Draw in board coordinates. The PDF page limit changes only the transform, never the
 * resolution of a placed image. No board-sized bitmap is allocated. */
export async function boardPdf(board: Board, theme: Theme, onePage = false) {
  const nodes = board.items.filter(isNode);
  if (!nodes.length) return null;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges = board.items.filter(isEdge).flatMap(e => {
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) return [];
    const g = edgeGeom(a, b, e);
    return [{ e, g, bounds: unionBox([a, b, g.labelBox]) }];
  });
  const frames = onePage ? [] : documentFrames(board);
  if (!frames.length) {
    frames.push({ box: exportBounds([...nodes, ...edges.map(edge => edge.bounds)]), scale: .75 });
  }
  const p = PALETTE[theme];
  const doc = new PDFDocument({ producer: 'brainboard', encodingQuality: 101 });
  for (const { box, scale } of frames) {
    const k = Math.min(scale, 14400 / Math.max(box.w, box.h));
    const ctx = doc.beginPage(Math.max(1, box.w * k), Math.max(1, box.h * k)) as SKRSContext2D;
    ctx.scale(k, k);
    ctx.translate(-box.x, -box.y);
    ctx.fillStyle = p.bg;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const labels: [EdgeItem, Box][] = [];
    for (const { e, g, bounds } of edges) {
      if (!intersects(box, bounds)) continue;
      if (g.labelBox.w) labels.push([e, g.labelBox]);
      if (!g.width) continue;
      ctx.strokeStyle = ctx.fillStyle = p.ink[e.color];
      if (e.glow === true) {
        const halo = new Path2D(g.d + g.arrow);
        ctx.save();
        for (const [scale, alpha] of ARROW_GLOW) {
          ctx.globalAlpha = alpha;
          ctx.lineWidth = g.width * scale;
          ctx.stroke(halo);
        }
        ctx.restore();
      }
      ctx.lineWidth = g.width;
      ctx.stroke(new Path2D(g.d));
      ctx.fill(new Path2D(g.arrow));
    }
    for (const it of nodes) if (intersects(it, box)) await drawNode(ctx, it, p);
    for (const [edge, label] of labels) {
      ctx.fillStyle = p.bg;
      ctx.fillRect(label.x, label.y, label.w, label.h);
      drawText(ctx, edge, label, p);
    }
    doc.endPage();
  }
  return doc.close();
}
