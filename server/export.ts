// Board exports: PNG, PDF, SVG, Markdown and the re-importable brainboard file.
import { boardPdf, documentFrames } from './pdf.ts';
import type { Board } from './store.ts';
import { readImage } from './store.ts';
import { boardSvg, inlineInk, rasterize, type SvgOpts, type Theme } from './render.ts';
import { isEdge, isNode } from './agent.ts';
import { linkUrl, textSpans } from '../src/text-runs.ts';
import type { Box, Item, NodeItem, TextualItem, EdgeItem } from '../src/types.ts';

export type ExportFormat = 'png' | 'pdf' | 'svg' | 'md' | 'json';
export const EXPORT_TYPES: Record<ExportFormat, { mime: string; ext: string }> = {
  png: { mime: 'image/png', ext: 'png' },
  pdf: { mime: 'application/pdf', ext: 'pdf' },
  svg: { mime: 'image/svg+xml', ext: 'svg' },
  md: { mime: 'text/markdown; charset=utf-8', ext: 'md' },
  json: { mime: 'application/json', ext: 'brainboard.json' },
};

export interface ExportOpts {
  ids?: string[];
  theme?: Theme;
  /** false = transparent (PNG and SVG only) */
  background?: boolean;
  /** pixels per board unit for PNG (1–4) */
  scale?: number;
  /** fit the longest side into this many pixels instead (previews) */
  max?: number;
  onePage?: boolean;
  previewPage?: number;
  showIds?: boolean;
  previewImage?: SvgOpts['previewImage'];
}

const MAX_PX = 8000;

/** Only the selected items, plus arrows between them. */
function subset(b: Board, ids?: string[]): Board {
  if (!ids?.length) return b;
  const keep = new Set(ids);
  return { ...b, items: b.items.filter((i) => (isEdge(i) ? keep.has(i.from) && keep.has(i.to) : keep.has(i.id))) };
}

export async function exportBoard(b: Board, format: ExportFormat, opts: ExportOpts = {}): Promise<Buffer | string | null> {
  const board = subset(b, opts.ids);
  if (format === 'md') return markdown(board);
  if (format === 'json') return JSON.stringify(await brainboardFile(board));
  const theme = opts.theme ?? 'light';
  if (format === 'pdf') return boardPdf(board, theme, opts.onePage);
  const frame = opts.previewPage ? documentFrames(board)[opts.previewPage - 1]?.box : undefined;
  if (opts.previewImage && opts.previewPage && !frame) return null;
  const r = await boardSvg(board, { theme, frame, previewImage: opts.previewImage, background: opts.background !== false,
    showIds: opts.showIds, previewSize: opts.max });
  if (!r) return null;
  if (format === 'svg') return `<?xml version="1.0" encoding="UTF-8"?>\n${r.svg}`;
  const longest = Math.max(r.box.w, r.box.h);
  let scale = opts.max ? opts.max / longest : Math.min(Math.max(opts.scale ?? 2, 0.25), 4);
  scale = Math.min(scale, MAX_PX / longest);
  return rasterize(r.svg, r.box.w * scale, opts.previewImage ? r.box.h * scale : undefined).asPng();
}

// ---------------------------------------------------------------- Markdown outline

function readingOrder<T extends Box>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const ra = Math.round((a.y + a.h / 2) / 120), rb = Math.round((b.y + b.h / 2) / 120);
    return ra - rb || a.x - b.x;
  });
}

function markdownText(it: TextualItem | EdgeItem) {
  const text = it.type === 'edge' ? it.label : it.text;
  if (!it.runs?.length) return text.trim();
  let result = '';
  for (const { style, start, end } of textSpans(text, it.runs)) {
    let value = text.slice(start, end);
    const href = linkUrl(style.href);
    if (href) value = value.replace(/[\\[\]]/g, '\\$&').replaceAll('<', '&lt;');
    const color = inlineInk(style.color);
    if (color) value = `<span style="color:${color}">${value}</span>`;
    if (style.sizeScale && Number.isFinite(style.sizeScale) && style.sizeScale > 0) {
      value = `<span style="font-size:${style.sizeScale}em">${value}</span>`;
    }
    if (style.highlight) value = `<mark>${value}</mark>`;
    if (style.bold) value = `<strong>${value}</strong>`;
    if (style.underline) value = `<u>${value}</u>`;
    result += href ? `[${value}](<${href.replaceAll('>', '%3E').replaceAll('<', '%3C')}>)` : value;
  }
  return result.trim();
}

const textOf = (i: Item | undefined) => (i && 'text' in i ? markdownText(i) : i?.type === 'image' ? '(image)' : '');
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' / ');

export function markdown(b: Board): string {
  const L: string[] = [`# ${b.name}`, ''];
  const nodes = b.items.filter(isNode);
  const edges = b.items.filter(isEdge);
  const byId = new Map<string, Item>(b.items.map((i) => [i.id, i]));
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));

  // Text, notes and lone shapes, top to bottom.
  for (const it of readingOrder(nodes)) {
    if (linked.has(it.id)) continue;
    if (it.type === 'text') {
      const t = markdownText(it);
      if (!t || it.text.trim() === b.name.trim()) continue; // the board's own title is already the heading
      L.push(it.fs >= 28 ? `## ${oneLine(t)}` : t, '');
    } else if (it.type === 'note') {
      const t = markdownText(it);
      if (!t) continue;
      L.push(...t.split('\n').map((l) => `> ${l}`), '');
    } else if (it.type === 'shape' && it.text.trim()) {
      L.push(`- ${oneLine(markdownText(it))}`, '');
    }
  }

  if (edges.length) {
    L.push('## Flow', '');
    const out = new Map<string, EdgeItem[]>();
    const indeg = new Map<string, number>();
    for (const e of edges) {
      if (!byId.has(e.from) || !byId.has(e.to)) continue;
      if (!out.has(e.from)) out.set(e.from, []);
      out.get(e.from)!.push(e);
      indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
      if (!indeg.has(e.from)) indeg.set(e.from, 0);
    }
    const seen = new Set<string>();
    const walk = (id: string, depth: number, edge?: EdgeItem) => {
      const name = oneLine(textOf(byId.get(id))) || 'untitled';
      const label = edge && markdownText(edge);
      const line = `${'  '.repeat(depth)}- ${edge?.bothEnds === true ? '↔ ' : ''}${label ? `*${oneLine(label)}:* ` : ''}${name}`;
      if (seen.has(id)) { L.push(`${line} (back to it)`); return; }
      seen.add(id);
      L.push(line);
      for (const c of out.get(id) ?? []) walk(c.to, depth + 1, c);
    };
    const starts = readingOrder([...indeg.keys()].map((id) => byId.get(id) as NodeItem));
    for (const n of starts) if (!indeg.get(n.id)) walk(n.id, 0);
    for (const n of starts) if (!seen.has(n.id)) walk(n.id, 0);
    L.push('');
  }

  const images = nodes.filter((i) => i.type === 'image').length;
  const drawings = nodes.filter((i) => i.type === 'stroke').length;
  if (images || drawings) {
    L.push('---', '', `*Also on this board: ${[images && `${images} image${images === 1 ? '' : 's'}`, drawings && `${drawings} drawing${drawings === 1 ? '' : 's'}`].filter(Boolean).join(' and ')}. Export as PNG or PDF to see them.*`, '');
  }
  return L.join('\n').replace(/\n{3,}/g, '\n\n');
}

// ---------------------------------------------------------------- brainboard file (import it again later)

async function brainboardFile(b: Board) {
  const blobs: Record<string, string> = {};
  for (const it of b.items) {
    if (it.type !== 'image' || blobs[it.blob]) continue;
    const img = await readImage(it.blob);
    if (img) blobs[it.blob] = `data:${img.mime};base64,${img.buf.toString('base64')}`;
  }
  return { app: 'brainboard', version: 1, name: b.name, items: b.items, blobs };
}

