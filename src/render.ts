import { S, setRenderer, scheduleSave } from './state';
import { cornerRadius, type Box, type EdgeItem, type ImageItem, type Item, type NodeItem } from './types';
import { displaySize } from './image-display';
import { edgeGeom, shapePath, inkPath, unionBox } from './geometry';
import { renderContributorDots } from './contributor-dots';
import { drawText } from './format';
import { imageUrl, itemKey, noteMeasurement } from './net';

const q = <T extends Element>(sel: string) => document.querySelector(sel) as T;
export const viewport = q<HTMLDivElement>('#viewport');
export const world = q<HTMLDivElement>('#world');
export const marquee = q<HTMLDivElement>('#marquee');
const itemsLayer = q<HTMLDivElement>('#items');
const edgesSvg = q<SVGSVGElement>('#edges');
const labelsLayer = q<HTMLDivElement>('#labels');
const selbox = q<HTMLDivElement>('#selbox');
const resizeReadout = q<HTMLSpanElement>('#selbox .resize-readout');
const cornerHandle = q<HTMLDivElement>('#selbox .corner-handle');
export const live = {
  stroke: q<SVGPathElement>('#live .live-stroke'),
  edge: {
    g: q<SVGGElement>('#live .edge'),
    line: q<SVGPathElement>('#live .line'),
    arrow: q<SVGPathElement>('#live .arrow'),
  },
};

/** UI hooks so render doesn't import the UI module. */
export const hooks = { afterRender: () => {}, afterCamera: () => {} };
/** World-space bounds of the current selection (for the context toolbar). */
export let selBounds: Box | null = null;

const SVGNS = 'http://www.w3.org/2000/svg';
function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}

type NodeEl = HTMLDivElement & { _k?: unknown; _txt?: HTMLDivElement };
const els = new Map<string, NodeEl>();
interface EdgeEls { g: SVGGElement; hit: SVGPathElement; line: SVGPathElement; arrow: SVGPathElement; label: HTMLDivElement; txt: HTMLDivElement; bounds?: Box }
const edgeEls = new Map<string, EdgeEls>();

const images = new Map<HTMLImageElement, ImageItem>();
let cameraTimer = 0, imageFrame = 0;
function refreshImages() {
  if (!images.size) return;
  const { innerWidth, innerHeight, devicePixelRatio } = window;
  for (const [img, it] of images) {
    const size = displaySize(it, S.cam, innerWidth, innerHeight, devicePixelRatio);
    const current = img.getAttribute('src');
    if (size === null) {
      if (current) img.removeAttribute('src');
      continue;
    }
    // Avoid loading originals as the initial zoom-to-fit animation passes through 100%.
    if (cameraTimer && current) continue;
    const src = imageUrl(it.blob, cameraTimer ? 256 : size);
    if (current !== src) img.src = src;
  }
}

export const textElOf = (id: string): HTMLDivElement | null =>
  els.get(id)?._txt ?? edgeEls.get(id)?.txt ?? null;
export const edgeElsOf = (id: string) => edgeEls.get(id);
export const nodeElOf = (id: string) => els.get(id);

function makeTxt(): HTMLDivElement {
  const t = document.createElement('div');
  t.className = 'txt';
  t.spellcheck = false;
  return t;
}

function createNodeEl(it: NodeItem): NodeEl {
  const el = document.createElement('div') as NodeEl;
  el.className = `item ${it.type}`;
  el.dataset.id = it.id;
  el.dataset.type = it.type;
  if (it.type === 'image') {
    const img = document.createElement('img');
    img.draggable = false;
    img.decoding = 'async';
    // A paste can render just before the server sees the new image reference.
    // Scaled images may also need another try if the resize queue was full.
    let retries = 0;
    img.onload = () => { retries = 0; };
    img.onerror = () => {
      const src = img.getAttribute('src');
      if (!src?.startsWith('/api/images/')) return;
      const delay = (src.includes('size=') ? [250, 2000, 4000] : [250, 1500])[retries++];
      if (!delay) return;
      window.setTimeout(() => {
        if (images.has(img) && img.getAttribute('src') === src && !img.naturalWidth) img.src = src;
      }, delay);
    };
    img.alt = '';
    el.append(img);
  } else if (it.type === 'stroke') {
    const svg = svgEl('svg');
    svg.append(svgEl('path', { class: 'hit' }), svgEl('path', { class: 'ink' }));
    el.append(svg);
  } else {
    if (it.type === 'shape') {
      const svg = svgEl('svg', { class: 'bg' });
      svg.append(svgEl('path'));
      el.append(svg);
    }
    el._txt = makeTxt();
    el.append(el._txt);
  }
  if (it.type !== 'stroke') {
    for (const side of ['n', 'e', 's', 'w']) {
      const p = document.createElement('div');
      p.className = 'port';
      p.dataset.side = side;
      el.append(p);
    }
  }
  return el;
}

function updateNodeEl(el: NodeEl, it: NodeItem, z: number) {
  const st = el.style;
  st.transform = `translate(${it.x}px,${it.y}px)`;
  st.zIndex = String(z);
  const sel = S.selected.has(it.id);
  el.classList.toggle('selected', sel);
  el.classList.toggle('solo', sel && S.selected.size === 1);
  if ('color' in it) {
    st.setProperty('--f', `var(--f-${it.color})`);
    st.setProperty('--s', it.type === 'text' && it.color === 'ink' ? 'var(--text-ink)' : `var(--s-${it.color})`);
  }
  if ('fs' in it) st.fontSize = `${it.fs}px`;

  switch (it.type) {
    case 'text':
      el.classList.toggle('boxed', !!it.boxed);
      st.width = it.boxed ? `${it.w}px` : '';
      st.minHeight = it.boxed ? `${it.h}px` : '';
      break;
    case 'note':
      st.width = `${it.w}px`;
      st.minHeight = `${it.h}px`;
      break;
    case 'shape': {
      st.width = `${it.w}px`;
      st.height = `${it.h}px`;
      el.dataset.shape = it.shape;
      const sw = it.fs / 8;
      const key = `${it.shape}|${it.w}|${it.h}|${sw}`;
      if (el._k !== key) {
        el._k = key;
        const path = el.firstElementChild!.firstElementChild as SVGPathElement;
        path.setAttribute('d', shapePath(it.shape, it.w, it.h, sw / 2));
        path.style.strokeWidth = `${sw}px`;
      }
      break;
    }
    case 'image': {
      st.width = `${it.w}px`;
      st.height = `${it.h}px`;
      st.borderRadius = it.round ? `${cornerRadius(it)}px` : '';
      images.set(el.firstElementChild as HTMLImageElement, it);
      break;
    }
    case 'stroke': {
      st.width = `${it.w}px`;
      st.height = `${it.h}px`;
      const svg = el.firstElementChild as SVGSVGElement;
      const hit = svg.firstElementChild as SVGPathElement;
      const ink = svg.lastElementChild as SVGPathElement;
      const geometry = it.outline ?? it.points;
      if (el._k !== geometry) {
        el._k = geometry;
        el.classList.toggle('clipped', !!it.outline);
        const d = inkPath(it);
        hit.setAttribute('d', d);
        ink.setAttribute('d', d);
      }
      ink.style.strokeWidth = `${it.size}px`;
      hit.style.strokeWidth = `calc(${it.size}px + 14px * var(--iz))`;
      break;
    }
  }

  if (el._txt && 'text' in it) {
    const editing = S.editing === it.id;
    el.classList.toggle('editing', editing);
    if (!editing) drawText(el._txt, it.text, it.runs);
  }
}

function createEdgeEls(id: string): EdgeEls {
  const g = svgEl('g', { class: 'edge' });
  g.dataset.id = id;
  const hit = svgEl('path', { class: 'hit' });
  const line = svgEl('path', { class: 'line' });
  const arrow = svgEl('path', { class: 'arrow' });
  g.append(hit, line, arrow);
  edgesSvg.append(g);
  const label = document.createElement('div');
  label.className = 'edge-label';
  label.dataset.id = id;
  const txt = makeTxt();
  label.append(txt);
  labelsLayer.append(label);
  return { g, hit, line, arrow, label, txt };
}

const edgeMids = new Map<string, { x: number; y: number }>();

/** The drag preview uses the same geometry, theme ink and emphasis as the finished arrow. */
export function drawEdge(el: Pick<EdgeEls, 'g' | 'line' | 'arrow'>, a: Box, b: Box, edge: EdgeItem) {
  const g = edgeGeom(a, b, edge);
  el.line.setAttribute('d', g.d);
  el.arrow.setAttribute('d', g.arrow);
  el.g.style.setProperty('--weight', `${g.width}px`);
  el.g.style.setProperty('--s', `var(--s-${edge.color})`);
  el.g.classList.toggle('glow', edge.glow === true);
  return g;
}

function renderEdges(map: Map<string, Item>) {
  const seen = new Set<string>();
  const heads = new Map<string, string>();
  edgeMids.clear();
  for (const it of S.items) {
    if (it.type !== 'edge') continue;
    const a = map.get(it.from), b = map.get(it.to);
    if (!a || !b || a.type === 'edge' || b.type === 'edge') continue;
    seen.add(it.id);
    let e = edgeEls.get(it.id);
    if (!e) { e = createEdgeEls(it.id); edgeEls.set(it.id, e); }
    const g = drawEdge(e, a, b, it);
    // Leave the linked items in view while changing direction. For oversized
    // items keep the toolbar within reach of the arrow itself.
    const pad = 120 / S.cam.z;
    const top = Math.max(g.bounds.y - pad, Math.min(g.bounds.y, a.y, b.y));
    const bottom = g.bounds.y + g.bounds.h;
    e.bounds = { ...g.bounds, y: top, h: Math.min(bottom + pad, Math.max(bottom, a.y + a.h, b.y + b.h)) - top };
    heads.set(b.id, (heads.get(b.id) ?? '') + g.toSide);
    if (it.bothEnds) heads.set(a.id, (heads.get(a.id) ?? '') + g.fromSide);
    edgeMids.set(it.id, g.mid);
    e.hit.setAttribute('d', g.d + g.arrow);
    e.label.style.setProperty('--s', `var(--s-${it.color})`);
    const sel = S.selected.has(it.id);
    e.g.classList.toggle('selected', sel);
    e.label.classList.toggle('selected', sel);
    const editing = S.editing === it.id;
    const show = editing || it.label.length > 0;
    e.label.style.display = show ? '' : 'none';
    e.label.classList.toggle('editing', editing);
    if (show) {
      e.label.style.transform = `translate(${g.mid.x}px,${g.mid.y}px) translate(-50%,-50%)`;
      e.label.style.fontSize = `${it.fs}px`;
      if (!editing) drawText(e.txt, it.label, it.runs);
    }
  }
  for (const [id, e] of edgeEls) {
    if (!seen.has(id)) { e.g.remove(); e.label.remove(); edgeEls.delete(id); }
  }
  // A port normally sits directly over the arrowhead and intercepts the click.
  for (const [id, el] of els) {
    const sides = heads.get(id);
    if (el.dataset.heads === sides) continue;
    if (sides) el.dataset.heads = sides;
    else delete el.dataset.heads;
  }
}

function renderSelection(map: Map<string, Item>) {
  const nodes: NodeItem[] = [];
  const edges: Box[] = [];
  for (const id of S.selected) {
    const it = map.get(id);
    if (!it) continue;
    if (it.type === 'edge') {
      const bounds = edgeEls.get(id)?.bounds;
      if (bounds) edges.push(bounds);
    } else nodes.push(it);
  }
  if (nodes.length) {
    const b = unionBox(nodes);
    selBounds = b;
    if (selbox.classList.contains('resizing')) resizeReadout.textContent = `${Math.round(b.w)} × ${Math.round(b.h)}`;
    selbox.style.display = 'block';
    selbox.style.transform = `translate(${b.x}px,${b.y}px)`;
    selbox.style.width = `${b.w}px`;
    selbox.style.height = `${b.h}px`;
    selbox.classList.toggle('multi', nodes.length > 1);
    selbox.classList.toggle('no-handles', S.editing !== null);
    // One image: a handle inside its top-left corner sets how round the corners are, and the outline follows them.
    const img = nodes.length === 1 && nodes[0].type === 'image' ? nodes[0] : null;
    const z = S.cam.z;
    cornerHandle.hidden = !img || Math.min(img.w, img.h) * z < 48;
    selbox.style.borderRadius = img?.round ? `${cornerRadius(img) + 4 / z}px` : '';
    if (img && !cornerHandle.hidden) {
      const inset = Math.max(cornerRadius(img), 14 / z);
      cornerHandle.style.transform = `translate(${inset}px,${inset}px)`;
    }
  } else {
    selbox.style.display = 'none';
    selBounds = edges.length ? unionBox(edges) : null;
  }
}

export function render() {
  images.clear();
  const map = new Map<string, Item>();
  for (const it of S.items) map.set(it.id, it);

  const seen = new Set<string>();
  S.items.forEach((it, i) => {
    if (it.type === 'edge') return;
    seen.add(it.id);
    let el = els.get(it.id);
    if (!el || el.dataset.type !== it.type) {
      el?.remove();
      el = createNodeEl(it);
      els.set(it.id, el);
      itemsLayer.append(el);
    }
    updateNodeEl(el, it, i + 1);
  });
  for (const [id, el] of els) if (!seen.has(id)) { el.remove(); els.delete(id); }
  refreshImages();

  // Notes grow with their content; text items size to their content.
  let resized = false;
  for (const it of S.items) {
    if (it.type !== 'note' && it.type !== 'text') continue;
    const el = els.get(it.id)!;
    const w = el.offsetWidth, h = el.offsetHeight;
    const widthChanged = it.type === 'text' && !it.boxed && w && Math.abs(w - it.w) > 0.5;
    const heightChanged = h && Math.abs(h - it.h) > 0.5;
    if (widthChanged || heightChanged) {
      const before = itemKey(it);
      if (widthChanged) it.w = w;
      if (heightChanged) it.h = h;
      noteMeasurement(it, before);
      resized = true;
    }
  }
  if (resized) scheduleSave();

  renderEdges(map);
  renderContributorDots(edgeMids);
  renderSelection(map);
  hooks.afterRender();
}
setRenderer(render);

export function applyCamera() {
  const { x, y, z } = S.cam;
  world.style.transform = `translate(${x}px,${y}px) scale(${z})`;
  world.style.setProperty('--iz', String(1 / z));
  viewport.style.setProperty('--board-zoom', String(z));
  let g = 24 * z;
  while (g < 14) g *= 4;
  while (g > 56) g /= 4;
  viewport.style.backgroundSize = `${g}px ${g}px`;
  viewport.style.backgroundPosition = `${x}px ${y}px`;
  // Panning/zooming transforms the world without running render().
  clearTimeout(cameraTimer);
  cameraTimer = window.setTimeout(() => { cameraTimer = 0; refreshImages(); }, 100);
  if (images.size && !imageFrame) imageFrame = requestAnimationFrame(() => { imageFrame = 0; refreshImages(); });
  hooks.afterCamera();
}
