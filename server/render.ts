// Render a board (or part of it) to PNG so multimodal agents can see what the user sees.
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { linkUrl, textSpans } from '../src/text-runs.ts';
import { FONTS, TEXT_HIGHLIGHT, cornerRadius, type Box, type ColorKey, type Item, type NodeItem, type TextualItem, type EdgeItem } from '../src/types.ts';
import { edgeGeom, shapePath, inkPath, unionBox } from '../src/geometry.ts';
import { imageSize, readImage, type Board } from './store.ts';
import { SHAPE_TEXT_W, isEdge, isNode, wrapLines } from './agent.ts';

export type Theme = 'light' | 'dark';

// Concentric strokes (width multiplier, opacity) keep the halo vector-based in both SVG and PDF.
export const ARROW_GLOW = [[6, .03], [5, .05], [4, .07], [3, .11], [2, .16]] as const;

/** Colours match the app's light and dark themes. */
export const PALETTE: Record<Theme, { fill: Record<ColorKey, string>; ink: Record<ColorKey, string>; bg: string; text: string; label: string; placeholder: string; noteEdge: string; dot: string }> = {
  light: {
    fill: { ink: '#ffffff', black: '#ffffff', white: '#ffffff', gray: '#f0f0f0', red: '#ffe1e3', orange: '#ffe7cf', yellow: '#fff2a8', green: '#d8f5e1', blue: '#dbecff', purple: '#ece2ff' },
    ink: { ink: '#0a0a0a', black: '#000000', white: '#ffffff', gray: '#8a8a8a', red: '#e5484d', orange: '#f0701f', yellow: '#cf9d00', green: '#2f9e5e', blue: '#1a82f0', purple: '#8b4fd0' },
    bg: '#fafafa', text: '#0a0a0a', label: '#525252', placeholder: '#e8e8e8', noteEdge: 'rgba(0,0,0,0.07)', dot: '#d6d6d6',
  },
  dark: {
    fill: { ink: '#141414', black: '#141414', white: '#141414', gray: '#262626', red: '#47252a', orange: '#48301f', yellow: '#463d1c', green: '#1e3c2a', blue: '#1b334f', purple: '#33294b' },
    ink: { ink: '#fafafa', black: '#000000', white: '#ffffff', gray: '#9a9a9a', red: '#ff6b70', orange: '#ff8d45', yellow: '#f2c84b', green: '#4cc38a', blue: '#5aaeff', purple: '#b48cf2' },
    bg: '#0a0a0a', text: '#fafafa', label: '#a3a3a3', placeholder: '#262626', noteEdge: 'rgba(255,255,255,0.08)', dot: '#262626',
  },
};
export function inlineInk(color: ColorKey | undefined, palette = PALETTE.light) {
  if (!color || !Object.hasOwn(palette.ink, color)) return undefined;
  return color === 'ink' ? (palette === PALETTE.dark ? palette.ink.white : palette.ink.black) : palette.ink[color];
}

const FONT = "'Geist Variable', Geist, Inter, 'Helvetica Neue', Helvetica, Arial, sans-serif";

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v: number) => Math.round(v * 100) / 100;

// SVG text spans have no background paint. Measure the styled advances to place highlights behind each line.
let metrics: SKRSContext2D | undefined;
function textWidth(text: string, face: string, size: number, weight: number) {
  metrics ??= createCanvas(1, 1).getContext('2d');
  metrics.font = `${weight} ${size}px ${face || FONT}`;
  return metrics.measureText(text).width;
}

function textBlock(lines: string[], x: number, y: number, fs: number, lh: number, fill: string, anchor: 'start' | 'middle', weight = 400, item?: TextualItem | EdgeItem, palette = PALETTE.light) {
  const text = item?.type === 'edge' ? item.label : item?.text ?? '';
  const pieces = item?.runs?.length ? [...textSpans(text, item.runs)] : [];
  const hasHighlights = pieces.some(p => p.style.highlight);
  let offset = 0, piece = 0;
  const rows = lines.map(line => {
    let content = '', width = 0, maxSize = fs;
    const marks: { at: number; w: number; size: number }[] = [];
    const start = text.indexOf(line, offset);
    if (!pieces.length || !line || start < 0) return { content: esc(line) || ' ', width, maxSize, marks };
    offset = start + line.length;
    while (piece < pieces.length) {
      const { start: a, end: b, style } = pieces[piece];
      if (a >= offset) break;
      if (b > start) {
        const part = text.slice(Math.max(a, start), Math.min(b, offset));
        const face = style.font && Object.hasOwn(FONTS, style.font) ? FONTS[style.font][1] : '';
        const size = style.sizeScale && Number.isFinite(style.sizeScale) && style.sizeScale > 0 ? fs * style.sizeScale : fs;
        maxSize = Math.max(size, maxSize);
        if (hasHighlights) {
          const advance = textWidth(part, face, size, style.bold ? 700 : weight);
          if (style.highlight) marks.push({ at: width, w: advance, size });
          width += advance;
        }
        const color = inlineInk(style.color, palette);
        content += `<tspan${color ? ` fill="${color}"` : ''}${face ? ` font-family="${esc(face)}"` : ''}${size !== fs ? ` font-size="${n(size)}"` : ''}${style.bold ? ' font-weight="700"' : ''}${style.underline || linkUrl(style.href) ? ' text-decoration="underline"' : ''}>${esc(part)}</tspan>`;
      }
      if (b > offset) break;
      piece++;
    }
    return { content, width, maxSize, marks };
  });
  const backgrounds: string[] = [];
  const extraHeight = rows.reduce((total, row) => total + (row.maxSize / fs - 1) * lh, 0);
  let top = y - fs - (anchor === 'middle' ? extraHeight / 2 : 0);
  const spans = rows.map(row => {
    const baseline = top + row.maxSize;
    top += lh * row.maxSize / fs;
    const left = anchor === 'middle' ? x - row.width / 2 : x;
    for (const mark of row.marks) {
      backgrounds.push(`<rect x="${n(left + mark.at)}" y="${n(baseline - mark.size)}" width="${n(mark.w)}" height="${n(mark.size * 1.2)}" fill="${TEXT_HIGHLIGHT}"/>`);
    }
    return `<tspan x="${n(x)}" y="${n(baseline)}">${row.content}</tspan>`;
  }).join('');
  return backgrounds.join('') + `<text x="${n(x)}" y="${n(y)}" font-family="${esc(FONT)}" font-size="${n(fs)}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" xml:space="preserve">${spans}</text>`;
}

async function nodeSvg(it: NodeItem, P: (typeof PALETTE)[Theme], image: typeof readImage): Promise<string> {
  switch (it.type) {
    case 'note': {
      const fs = it.fs, padX = fs * 1.05, padY = fs * 0.95, lh = fs * 1.38;
      const lines = wrapLines(it.text, fs, it.w - padX * 2);
      const h = Math.max(it.h, lines.length * lh + padY * 2);
      return `<rect x="${n(it.x)}" y="${n(it.y)}" width="${n(it.w)}" height="${n(h)}" rx="${n(fs * 0.08)}" fill="${P.fill[it.color]}" stroke="${P.noteEdge}"/>` +
        textBlock(lines, it.x + padX, it.y + padY + fs * 1.0, fs, lh, P.text, 'start', 400, it, P);
    }
    case 'text': {
      const lh = it.fs * 1.25;
      const lines = it.boxed ? wrapLines(it.text, it.fs, it.w - it.fs * 0.3) : it.text.split('\n');
      const ink = inlineInk(it.color, P) ?? P.text;
      return textBlock(lines, it.x + it.fs * 0.15, it.y + it.fs * 1.0, it.fs, lh, ink, 'start', 500, it, P);
    }
    case 'shape': {
      const sw = it.fs / 8, lh = it.fs * 1.38;
      const lines = wrapLines(it.text, it.fs, it.w * SHAPE_TEXT_W[it.shape] - it.fs * 1.4);
      const top = it.y + it.h / 2 - (lines.length * lh) / 2 + it.fs * 0.98;
      return `<path transform="translate(${n(it.x)} ${n(it.y)})" d="${shapePath(it.shape, it.w, it.h, sw / 2)}" fill="${P.fill[it.color]}" stroke="${P.ink[it.color]}" stroke-width="${n(sw)}" stroke-linejoin="round"/>` +
        textBlock(lines, it.x + it.w / 2, top, it.fs, lh, P.text, 'middle', 500, it, P);
    }
    case 'image': {
      const img = await image(it.blob);
      const r = cornerRadius(it);
      const box = `x="${n(it.x)}" y="${n(it.y)}" width="${n(it.w)}" height="${n(it.h)}"`;
      const ph = `<rect ${box} rx="${n(r || 2)}" fill="${P.placeholder}"/>`;
      if (!img) return ph;
      const clip = r ? `<clipPath id="corners-${it.id}"><rect ${box} rx="${n(r)}"/></clipPath>` : '';
      return ph + clip + `<image ${box}${r ? ` clip-path="url(#corners-${it.id})"` : ''} preserveAspectRatio="xMidYMid slice" href="data:${img.mime};base64,${img.buf.toString('base64')}"/>`;
    }
    case 'stroke':
      if (it.outline) return `<path transform="translate(${n(it.x)} ${n(it.y)})" d="${inkPath(it)}" fill="${P.ink[it.color]}" fill-rule="evenodd"/>`;
      return `<path transform="translate(${n(it.x)} ${n(it.y)})" d="${inkPath(it)}" fill="none" stroke="${P.ink[it.color]}" stroke-width="${n(it.size)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
}

export interface SvgOpts {
  /** Only a preview may substitute smaller sources. The fraction is the item's share of the long side. */
  previewImage?: (blob: string, fraction: number) => ReturnType<typeof readImage>;
  ids?: string[];
  showIds?: boolean;
  theme?: Theme;
  /** paint the theme background (default) or leave it transparent */
  background?: boolean;
  /** id-tag size depends on the final pixel scale */
  idScale?: number;
  previewSize?: number;
  /** draw exactly this area of the board (a screenshot), instead of fitting the content */
  frame?: Box;
  /** the canvas dot grid behind the content, spaced as it looks at this zoom on screen (only with `frame`) */
  grid?: { zoom: number };
}

const touches = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Short connectors can place their labels outside the two nodes. Fit them into uncropped exports. */
export function exportBounds(content: Box[]): Box {
  const raw = unionBox(content);
  const pad = Math.max(40, Math.max(raw.w, raw.h) * .03);
  return { x: raw.x - pad, y: raw.y - pad, w: raw.w + pad * 2, h: raw.h + pad * 2 };
}

/** The board (or some of its items) as a standalone SVG document, or null when there's nothing to draw. */
export async function boardSvg(b: Board, opts: SvgOpts = {}): Promise<{ svg: string; box: Box } | null> {
  const P = PALETTE[opts.theme ?? 'light'];
  const want = opts.ids?.length ? new Set(opts.ids) : null;
  const frame = opts.frame;
  const byId = new Map<string, Item>(b.items.map((i) => [i.id, i]));
  let nodes: NodeItem[], edges: EdgeItem[];
  if (frame) {
    // Everything that reaches into the frame (a little slack for ink width and text overflow); the viewBox crops it.
    const slack = { x: frame.x - 40, y: frame.y - 40, w: frame.w + 80, h: frame.h + 80 };
    const all = b.items.filter(isNode);
    const near = new Set(all.filter((i) => touches(i, slack)).map((i) => i.id));
    edges = b.items.filter(isEdge).filter((e) => {
      const a = byId.get(e.from), c = byId.get(e.to);
      return !!a && !!c && isNode(a) && isNode(c) && touches(unionBox([a, c]), slack);
    });
    // Arrows need both ends drawn under them; shapes outside the frame are cropped away anyway.
    for (const e of edges) { near.add(e.from); near.add(e.to); }
    nodes = all.filter((i) => near.has(i.id));
  } else {
    nodes = b.items.filter((i): i is NodeItem => isNode(i) && (!want || want.has(i.id)));
    if (!nodes.length) return null;
    const ids = new Set(nodes.map((x) => x.id));
    edges = b.items.filter(isEdge).filter((e) => ids.has(e.from) && ids.has(e.to));
  }

  const parts: string[] = [];
  const labels = new Map<EdgeItem, Box>();
  for (const e of edges) {
    const a = byId.get(e.from) as NodeItem, c = byId.get(e.to) as NodeItem;
    const g = edgeGeom(a, c, e);
    if (g.labelBox.w || opts.showIds) labels.set(e, g.labelBox);
    if (!g.width) continue;
    const ink = P.ink[e.color];
    if (e.glow === true) {
      parts.push(`<g fill="none" stroke="${ink}" stroke-linecap="round" stroke-linejoin="round">`);
      for (const [scale, alpha] of ARROW_GLOW) {
        parts.push(`<path d="${g.d}${g.arrow}" stroke-width="${n(g.width * scale)}" stroke-opacity="${alpha}"/>`);
      }
      parts.push('</g>');
    }
    parts.push(`<path d="${g.d}" fill="none" stroke="${ink}" stroke-width="${n(g.width)}" stroke-linecap="round"/><path d="${g.arrow}" fill="${ink}"/>`);
  }
  const box = frame ?? exportBounds([...nodes, ...labels.values()]);
  for (const it of nodes) {
    const preview = opts.previewImage;
    const image = preview ? (blob: string) => preview(blob, Math.max(it.w, it.h) / Math.max(box.w, box.h)) : readImage;
    parts.push(await nodeSvg(it, P, image));
  }
  for (const [e, { x, y, w, h }] of labels) {
    if (!w) continue;
    parts.push(`<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(e.fs * 0.25)}" fill="${P.bg}"/>` +
      textBlock(e.label.split('\n'), x + w / 2, y + e.fs * 1.12, e.fs, e.fs * 1.3, P.label, 'middle', 500, e, P));
  }
  if (opts.showIds) {
    const fs = 11 / (opts.idScale ?? (opts.previewSize ? opts.previewSize / Math.max(box.w, box.h) : 1));
    for (const it of [...nodes, ...edges]) {
      const bounds = isEdge(it) ? labels.get(it)! : it;
      const at = isEdge(it)
        ? { x: bounds.x + bounds.w / 2 - it.id.length * fs * 0.31, y: bounds.y + bounds.h / 2 + it.fs * 0.9 }
        : { x: bounds.x, y: bounds.y - fs * 1.6 };
      const w = it.id.length * fs * 0.62 + fs;
      parts.push(`<rect x="${n(at.x)}" y="${n(at.y)}" width="${n(w)}" height="${n(fs * 1.45)}" rx="${n(fs * 0.3)}" fill="#4f6bff"/>` +
        textBlock([it.id], at.x + fs * 0.5, at.y + fs * 1.08, fs, fs, '#ffffff', 'start', 600));
    }
  }
  let bg = opts.background === false ? '' : `<rect x="${n(box.x)}" y="${n(box.y)}" width="${n(box.w)}" height="${n(box.h)}" fill="${P.bg}"/>`;
  if (frame && opts.grid && opts.background !== false) {
    // The canvas dots: 24 units apart at 100%, regrouped so they stay 14–56 px apart on screen, like the app.
    const z = Math.min(Math.max(opts.grid.zoom, 0.02), 8);
    let g = 24 * z;
    while (g < 14) g *= 4;
    while (g > 56) g /= 4;
    const step = g / z, r = 1.15 / z;
    bg += `<pattern id="bb-dots" patternUnits="userSpaceOnUse" x="0" y="0" width="${n(step)}" height="${n(step)}"><circle cx="${n(step / 2)}" cy="${n(step / 2)}" r="${n(r)}" fill="${P.dot}"/></pattern>` +
      `<rect x="${n(box.x)}" y="${n(box.y)}" width="${n(box.w)}" height="${n(box.h)}" fill="url(#bb-dots)"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(box.x)} ${n(box.y)} ${n(box.w)} ${n(box.h)}" width="${n(box.w)}" height="${n(box.h)}">${bg}${parts.join('')}</svg>`;
  return { svg, box };
}

// Reuse the PDF viewer's bundled faces for plain previews. Scanning every system
// font for a tiny PNG can cost more memory than all the resized images together.
const previewFonts = ['Regular', 'Bold'].map(face =>
  fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/LiberationSans-' + face + '.ttf', import.meta.url)));

export function rasterize(svg: string, width: number, previewHeight?: number) {
  const tall = previewHeight !== undefined && previewHeight > width;
  const plain = previewHeight !== undefined && !/[^\x00-\x7f]|<tspan[^>]*font-family=/.test(svg);
  return new Resvg(svg, {
    fitTo: { mode: tall ? 'height' : 'width', value: Math.max(1, Math.round(tall ? previewHeight : width)) },
    font: plain
      ? { loadSystemFonts: false, fontFiles: previewFonts, defaultFontFamily: 'Liberation Sans', sansSerifFamily: 'Liberation Sans' }
      : { loadSystemFonts: true, defaultFontFamily: 'Helvetica' },
  }).render();
}

export interface RenderOpts {
  ids?: string[];
  maxSize?: number;
  showIds?: boolean;
}

/** PNG for agents (light theme), or null when there is nothing to draw. */
export async function renderBoard(b: Board, opts: RenderOpts = {}): Promise<{ png: Buffer; box: Box; scale: number } | null> {
  const probe = await boardSvg(b, { ids: opts.ids });
  if (!probe) return null;
  const maxSize = Math.min(Math.max(opts.maxSize ?? 1600, 256), 4096);
  const scale = Math.min(maxSize / Math.max(probe.box.w, probe.box.h), 2);
  const out = opts.showIds ? (await boardSvg(b, { ids: opts.ids, showIds: true, idScale: scale }))! : probe;
  return { png: rasterize(out.svg, out.box.w * scale).asPng(), box: out.box, scale };
}

/** Image bytes suitable for handing to a model: large or exotic images are re-encoded smaller. */
export async function imageForModel(blob: string, maxSize = 1568): Promise<{ data: Buffer; mime: string } | null> {
  const img = await readImage(blob);
  if (!img) return null;
  const size = imageSize(img.buf);
  const friendly = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(img.mime);
  if (friendly && img.buf.length < 3_500_000 && size && Math.max(size.w, size.h) <= 2400) return { data: img.buf, mime: img.mime };
  const w = size?.w ?? 1200, h = size?.h ?? 900;
  const href = `data:${img.mime};base64,${img.buf.toString('base64')}`;
  const svg = img.mime === 'image/svg+xml'
    ? img.buf.toString('utf8')
    : `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image width="${w}" height="${h}" href="${href}"/></svg>`;
  const k = Math.min(1, maxSize / Math.max(w, h));
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: Math.max(1, Math.round(w * k)) } }).render().asPng();
  return { data: png, mime: 'image/png' };
}
