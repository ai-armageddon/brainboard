import type { Box, EdgeItem, Pt, ShapeKind, StrokeItem } from './types';

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r2 = (n: number) => Math.round(n * 100) / 100;

export function unionBox(bs: Box[]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of bs) {
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const contains = (o: Box, i: Box) =>
  i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h;

export const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export function distToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Smooth freehand path through midpoints (quadratic Béziers). */
export function strokePath(p: number[]): string {
  const n = p.length;
  if (n < 2) return '';
  if (n <= 4) return `M${r2(p[0])} ${r2(p[1])}L${r2(p[n - 2])} ${r2(p[n - 1])}`;
  let d = `M${r2(p[0])} ${r2(p[1])}`;
  for (let i = 2; i < n - 2; i += 2) {
    const mx = (p[i] + p[i + 2]) / 2, my = (p[i + 1] + p[i + 3]) / 2;
    d += `Q${r2(p[i])} ${r2(p[i + 1])} ${r2(mx)} ${r2(my)}`;
  }
  return d + `L${r2(p[n - 2])} ${r2(p[n - 1])}`;
}

export function inkPath(stroke: StrokeItem): string {
  if (!stroke.outline) return strokePath(stroke.points);
  return stroke.outline.map(ring => `M${ring.map(r2).join(' ')}Z`).join('');
}

export function resizeStroke(target: StrokeItem, source: StrokeItem, sx: number, sy: number) {
  const scale = (coords: number[]) => coords.map((v, i) => v * (i % 2 ? sy : sx));
  target.points = scale(source.points);
  if (source.outline) target.outline = source.outline.map(scale);
}

function roundRect(w: number, h: number, r: number, i: number) {
  r = Math.max(0, Math.min(r, (w - 2 * i) / 2, (h - 2 * i) / 2));
  return `M${i + r} ${i}H${w - i - r}A${r} ${r} 0 0 1 ${w - i} ${i + r}V${h - i - r}A${r} ${r} 0 0 1 ${w - i - r} ${h - i}H${i + r}A${r} ${r} 0 0 1 ${i} ${h - i - r}V${i + r}A${r} ${r} 0 0 1 ${i + r} ${i}Z`;
}

export function shapePath(kind: ShapeKind, w: number, h: number, inset: number): string {
  const i = inset;
  switch (kind) {
    case 'ellipse': {
      const rx = Math.max(0, w / 2 - i), ry = Math.max(0, h / 2 - i);
      return `M${i} ${h / 2}A${rx} ${ry} 0 1 0 ${w - i} ${h / 2}A${rx} ${ry} 0 1 0 ${i} ${h / 2}Z`;
    }
    case 'pill':
      return roundRect(w, h, Math.min(w, h) / 2, i);
    case 'rect':
      return roundRect(w, h, Math.min(14, w / 5, h / 4) + i, i);
    case 'diamond':
      return `M${w / 2} ${i}L${w - i} ${h / 2}L${w / 2} ${h - i}L${i} ${h / 2}Z`;
  }
}

/** Both heads and the shaft use the same tangent at the facing sides of the nodes. */
export function edgeGeom(a: Box, b: Box, edge: EdgeItem) {
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const dx = bc.x - ac.x, dy = bc.y - ac.y;
  const horiz = Math.abs(dx) / ((a.w + b.w) / 2 || 1) >= Math.abs(dy) / ((a.h + b.h) / 2 || 1);
  const ux = horiz ? Math.sign(dx) || 1 : 0;
  const uy = horiz ? 0 : Math.sign(dy) || 1;
  const offset = (p: Pt, along: number, across = 0) => ({
    x: p.x + ux * along - uy * across, y: p.y + uy * along + ux * across,
  });
  const point = (p: Pt) => `${r2(p.x)} ${r2(p.y)}`;
  const start = offset(ac, (horiz ? a.w : a.h) / 2);
  const end = offset(bc, -(horiz ? b.w : b.h) / 2);
  const span = (end.x - start.x) * ux + (end.y - start.y) * uy;

  // Keep the existing board-space stroke as a scale reference, independent of label formatting.
  const sw = Number.isFinite(edge.sw) && edge.sw > 0 ? edge.sw : 2;
  const scale = edge.arrowSize === 'small' ? 0.65 : edge.arrowSize === 'large' ? 1.45 : 1;
  const both = edge.bothEnds === true;
  // In a short gap leave room for a visible shaft, even with two large arrowheads.
  const unit = Math.min(sw * scale, Math.max(0, span) / (both ? 28 : 15));
  const width = Math.min(sw * scale * 1.6, unit * 2.4);
  const gap = unit * 1.8, length = unit * 9.5, wing = unit * 5;
  function head(at: Pt, sign: number) {
    const tip = offset(at, -sign * gap);
    const corner = (side: number) => point(offset(tip, -sign * length, side * wing));
    const notch = point(offset(tip, -sign * length * 0.76));
    return `M${point(tip)}L${corner(1)}L${notch}L${corner(-1)}Z`;
  }
  const arrow = head(end, 1) + (both ? head(start, -1) : '');
  const inset = gap + length * 0.7;
  const p0 = both ? offset(start, inset) : start;
  const p3 = offset(end, -inset);
  const bend = Math.max(0, span - inset * (both ? 2 : 1)) / 2;
  const d = `M${point(p0)}C${point(offset(p0, bend))} ${point(offset(p3, -bend))} ${point(p3)}`;
  const mid = { x: (p0.x + p3.x) / 2, y: (p0.y + p3.y) / 2 };

  // A label on a short connection can otherwise hide the entire arrowhead.
  let w = 0, h = 0;
  if (edge.label && typeof edge.label === 'string' && Number.isFinite(edge.fs) && edge.fs > 0) {
    const lines = edge.label.split('\n');
    w = edge.fs * (lines.reduce((max, line) => Math.max(max, line.length), 0) * 0.56 + 1.1);
    h = edge.fs * (lines.length * 1.3 + 0.36);
    const room = span - (gap + length) - (both ? gap + length : 0);
    if (horiz && w > room && Math.abs(dy) < h + 2 * wing) mid.y -= h / 2 + wing + sw;
    if (!horiz && h > room && Math.abs(dx) < w + 2 * wing) mid.x += w / 2 + wing + sw;
  }
  const labelBox = { x: mid.x - w / 2, y: mid.y - h / 2, w, h };
  const bounds = unionBox([labelBox, {
    x: Math.min(start.x, end.x) - (horiz ? 0 : wing),
    y: Math.min(start.y, end.y) - (horiz ? wing : 0),
    w: Math.abs(start.x - end.x) + (horiz ? 0 : 2 * wing),
    h: Math.abs(start.y - end.y) + (horiz ? 2 * wing : 0),
  }]);
  const fromSide = horiz ? (ux > 0 ? 'e' : 'w') : (uy > 0 ? 's' : 'n');
  const toSide = horiz ? (ux > 0 ? 'w' : 'e') : (uy > 0 ? 'n' : 's');
  return { d, arrow, mid, width, labelBox, bounds, fromSide, toSide };
}
