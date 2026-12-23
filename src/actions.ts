import { S, changed, checkpoint, expandGroups, getItem, requestRender, savePrefs, scheduleSave } from './state';
import type { ArrowSize, Box, Camera, ColorKey, EdgeItem, ImageItem, Item, NodeItem, Pt, ShapeKind, TextualItem, Tool } from './types';
import { applyCamera, render, textElOf, viewport } from './render';
import { addBoardImage, api, canEdit, missingScratchImage, session } from './net';
import { textColorAt } from './text-contrast';
import { preparingImages, showUploading } from './uploading';
import { ARROW_SIZES, isCameraTool, FONTS, TEXT_HIGHLIGHT, type FontKey, type TextRun } from './types';
import { appendStyle, drawText, editorFont, forgetDrawnText, readEditor, formatEditorRange, sameStyle, selectionHighlighted } from './format';
import { clamp, intersects, resizeStroke, unionBox } from './geometry';
import { dismissWelcomeBoards } from './home';
import { toast, updateToolUI } from './ui';
import { keyLabel } from './keys';
import { prepareEditor } from './writing';

export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
export const isNode = (it: Item | undefined): it is NodeItem => !!it && it.type !== 'edge';
export const isTextual = (it: Item | undefined): it is TextualItem =>
  !!it && (it.type === 'note' || it.type === 'text' || it.type === 'shape');
export const canEditText = (it: Item | undefined) => isTextual(it) || it?.type === 'edge';

// ---------------------------------------------------------------- tools & selection

export function setTool(t: Tool) {
  const navigation = t === 'select' || isCameraTool(t);
  if (!canEdit() && !navigation) return;
  dismissWelcomeBoards();
  if (S.editing) stopEditing();
  if (t !== S.tool) {
    if (t === 'zoom') toast('Drag right to zoom in, left to zoom out');
    if (t === 'zoom-box') toast('Drag a box around the area to zoom into');
  }
  S.tool = t;
  if (!navigation) S.selected.clear();
  viewport.dataset.tool = t;
  updateToolUI();
  requestRender();
}

export function selectIds(ids: Iterable<string>) {
  S.selected = expandGroups(new Set(ids));
  requestRender();
}

export function selectAll() {
  selectIds(S.items.filter(isNode).map((i) => i.id));
}

/** Selected nodes plus every edge whose both ends are selected (or that is itself selected and attached). */
export function selectionItems(): Item[] {
  const ids = S.selected;
  return S.items.filter((it) => (it.type === 'edge' ? ids.has(it.from) && ids.has(it.to) : ids.has(it.id)));
}

export function deleteSelection() {
  if (!canEdit()) return;
  if (!S.selected.size) return;
  stopEditing();
  checkpoint();
  const del = new Set(S.selected);
  S.items = S.items.filter((it) => !del.has(it.id) && !(it.type === 'edge' && (del.has(it.from) || del.has(it.to))));
  S.selected.clear();
  changed();
}

export function groupSelection(ungroup = false) {
  if (!canEdit()) return;
  if (S.editing) stopEditing();
  expandGroups(S.selected);
  const nodes = S.items.filter((it): it is NodeItem => isNode(it) && S.selected.has(it.id));
  if (ungroup) {
    if (!nodes.some(n => n.groupId)) return toast('Select a group to ungroup');
    checkpoint();
    for (const n of nodes) delete n.groupId;
    toast('Ungrouped');
  } else {
    if (nodes.length < 2) return toast('Select at least two items to group');
    if (nodes[0].groupId && nodes.every(n => n.groupId === nodes[0].groupId)) return toast('Already grouped');
    checkpoint();
    const groupId = uid();
    for (const n of nodes) n.groupId = groupId;
    toast(`Grouped ${nodes.length} items`);
  }
  changed();
}

export function cloneItems(src: Item[], dx: number, dy: number): Item[] {
  const ids = new Map<string, string>();
  const groups = new Map<string, string>();
  const out: Item[] = [];
  for (const it of src) {
    if (it.type === 'edge') continue;
    const n = structuredClone(it);
    n.id = uid();
    if (n.groupId) {
      const copy = groups.get(n.groupId) ?? uid();
      groups.set(n.groupId, copy);
      n.groupId = copy;
    }
    n.x += dx;
    n.y += dy;
    ids.set(it.id, n.id);
    out.push(n);
  }
  for (const it of src) {
    if (it.type !== 'edge' || !ids.has(it.from) || !ids.has(it.to)) continue;
    out.push({ ...structuredClone(it), id: uid(), from: ids.get(it.from)!, to: ids.get(it.to)! });
  }
  return out;
}

/** Caller is responsible for checkpoint(). */
export function duplicateSelection(offset: number) {
  if (!canEdit()) return;
  stopEditing();
  const out = cloneItems(selectionItems(), offset, offset);
  if (!out.length) return;
  S.items.push(...out);
  S.selected = new Set(out.filter(isNode).map((i) => i.id));
  changed();
}

export function pasteItems(items: Item[], at: { x: number; y: number }) {
  if (!canEdit()) return;
  const nodes = items.filter(isNode);
  if (!nodes.length) return;
  if (nodes.some(it => it.type === 'image' && missingScratchImage(it.blob))) {
    return toast('That picture is temporary. Save the scratch board before copying it to another board.');
  }
  const b = unionBox(nodes);
  const out = cloneItems(items, at.x - (b.x + b.w / 2), at.y - (b.y + b.h / 2));
  checkpoint();
  S.items.push(...out);
  S.selected = new Set(out.filter(isNode).map((i) => i.id));
  if (S.tool !== 'select') setTool('select');
  changed();
}

export function reorder(front: boolean) {
  if (!canEdit()) return;
  if (!S.selected.size) return;
  checkpoint();
  const sel = S.items.filter((i) => S.selected.has(i.id));
  const rest = S.items.filter((i) => !S.selected.has(i.id));
  S.items = front ? [...rest, ...sel] : [...sel, ...rest];
  changed();
}

export function nudge(dx: number, dy: number) {
  if (!canEdit()) return;
  const nodes = S.items.filter((i): i is NodeItem => isNode(i) && S.selected.has(i.id));
  if (!nodes.length) return;
  checkpoint();
  for (const n of nodes) { n.x += dx; n.y += dy; }
  changed();
}

// ---------------------------------------------------------------- style

export function setColor(c: ColorKey) {
  if (!canEdit()) return;
  const editor = S.editing ? textElOf(S.editing) : null;
  if (editor && formatEditorRange(editor, style => ({ ...style, color: c }))) {
    liveText();
    requestRender();
    return;
  }
  const its = S.items.filter((i) => S.selected.has(i.id) && 'color' in i) as (Item & { color: ColorKey })[];
  if (!its.length) return;
  checkpoint();
  for (const it of its) {
    it.color = c;
    if (it.type === 'text' && it.runs?.some(run => run.color)) {
      const runs: TextRun[] = [];
      for (const { at, color, ...other } of it.runs) appendStyle(runs, at, other);
      if (runs.length) it.runs = runs;
      else delete it.runs;
      editor?.querySelectorAll<HTMLElement>('[data-text-color]').forEach(span => {
        delete span.dataset.textColor;
        span.style.removeProperty('color');
      });
    }
    if (it.type === 'note' || it.type === 'shape' || it.type === 'edge') S.last[it.type] = c;
  }
  if (its.some(it => it.type === 'edge')) savePrefs();
  changed();
}

export function styleArrows(action: ArrowSize | 'reverse' | 'glow' | 'both-ends') {
  if (!canEdit()) return;
  const edges = S.items.filter((it): it is EdgeItem => it.type === 'edge' && S.selected.has(it.id));
  if (!edges.length) return;
  if (action === 'reverse') {
    if (edges.every(e => e.bothEnds)) return;
    checkpoint();
    for (const e of edges) if (!e.bothEnds) [e.from, e.to] = [e.to, e.from];
  } else if (action === 'both-ends' || action === 'glow') {
    const key = action === 'both-ends' ? 'bothEnds' : 'glow';
    const enable = !edges.every(e => e[key]);
    checkpoint();
    for (const e of edges) {
      if (enable) e[key] = true;
      else delete e[key];
    }
    if (key === 'glow') { S.arrow.glow = enable; savePrefs(); }
  } else {
    S.arrow.size = action;
    savePrefs();
    if (edges.every(e => (e.arrowSize ?? 'medium') === action)) return;
    checkpoint();
    for (const e of edges) e.arrowSize = action;
  }
  changed();
}

export function setCorners(round: number) {
  if (!canEdit()) return;
  const its = S.items.filter((i) => S.selected.has(i.id) && i.type === 'image');
  if (!its.length) return;
  checkpoint();
  for (const it of its) {
    if (it.type !== 'image') continue;
    if (round) it.round = round; else delete it.round;
  }
  changed();
}

export function setShape(kind: ShapeKind) {
  if (!canEdit()) return;
  const its = S.items.filter((i) => S.selected.has(i.id) && i.type === 'shape');
  if (!its.length) return;
  checkpoint();
  for (const it of its) if (it.type === 'shape') it.shape = kind;
  changed();
}

type Format = 'bold' | 'underline' | 'highlight' | 'font';
function stylesFromStart(it: TextualItem | EdgeItem): TextRun[] {
  const runs = it.runs ?? [];
  return runs[0]?.at === 0 ? runs : [{ at: 0 }, ...runs];
}

export function currentTextStyle(items: (TextualItem | EdgeItem)[]) {
  if (S.editing) return {
    bold: document.queryCommandState('bold'), underline: document.queryCommandState('underline'),
    highlight: selectionHighlighted(), font: editorFont(),
  };
  const styles = items.flatMap(stylesFromStart);
  const font = styles[0]?.font ?? 'geist';
  return {
    bold: styles.every((s) => s.bold), underline: styles.every((s) => s.underline),
    highlight: styles.every(s => s.highlight),
    font: styles.every((s) => (s.font ?? 'geist') === font) ? font : null,
  };
}

export function formatSelection(key: Format, font: FontKey = 'geist') {
  if (!canEdit()) return false;
  const items = S.items.filter((it) => S.selected.has(it.id)).filter(canEditText);
  if (!items.length) return false;
  if (S.editing) {
    if (key === 'highlight') {
      document.execCommand('hiliteColor', false, currentTextStyle(items).highlight ? 'transparent' : TEXT_HIGHLIGHT);
    } else document.execCommand(key === 'font' ? 'fontName' : key, false, key === 'font' ? FONTS[font][1] : undefined);
    liveText();
    requestRender();
    return true;
  }
  const enable = key !== 'font' && !currentTextStyle(items)[key];
  checkpoint();
  for (const it of items) {
    const runs: TextRun[] = [];
    for (const { at, ...style } of stylesFromStart(it)) {
      if (key === 'font') style.font = font === 'geist' ? undefined : font;
      else style[key] = enable || undefined;
      appendStyle(runs, at, style);
    }
    if (runs.length) it.runs = runs;
    else delete it.runs;
  }
  changed();
  return true;
}

export function stepSelectionSize(direction: 'larger' | 'smaller', includeImages = false) {
  if (!canEdit() || !S.selected.size) return false;
  const selected = S.items.filter(it => S.selected.has(it.id));
  if (!S.editing && selected.length && selected.every(it => it.type === 'edge')) {
    const grow = direction === 'larger';
    const indices = selected.map(e => ARROW_SIZES.indexOf(e.arrowSize ?? 'medium'));
    const limit = indices.reduce((n, i) => grow ? Math.max(n, i) : Math.min(n, i));
    styleArrows(ARROW_SIZES[clamp(limit + (grow ? 1 : -1), 0, ARROW_SIZES.length - 1)]);
    return true;
  }
  const factor = direction === 'larger' ? 1.2 : 1 / 1.2;
  if (S.editing) {
    const editor = textElOf(S.editing), item = getItem(S.editing);
    if (editor && canEditText(item) && formatEditorRange(editor, style => {
      const size = clamp(item.fs * (style.sizeScale ?? 1) * factor, 2, 4000);
      const scale = Number((size / item.fs).toFixed(6));
      return { ...style, sizeScale: scale === 1 ? undefined : scale };
    })) {
      liveText();
      requestRender();
      return true;
    }
  }
  const images = includeImages ? selected.filter(it => it.type === 'image') : [];
  const textItems = selected.filter(canEditText);
  if (!textItems.length && !images.length) return false;
  checkpoint();
  // Keep any annotations grouped with a picture in place as the picture changes size.
  const groups = new Set(images.flatMap(it => it.groupId ? [it.groupId] : []));
  for (const it of textItems) {
    if (isNode(it) && it.groupId && groups.has(it.groupId)) continue;
    it.fs = clamp(it.fs * factor, 2, 4000);
  }
  const units = new Map<string, NodeItem[]>();
  for (const it of selected) {
    if (!isNode(it)) continue;
    const inImageGroup = it.groupId && groups.has(it.groupId);
    if (!inImageGroup && !(includeImages && it.type === 'image')) continue;
    const key = it.groupId ? `group:${it.groupId}` : it.id;
    const members = units.get(key);
    if (members) members.push(it);
    else units.set(key, [it]);
  }
  for (const members of units.values()) {
    const box = unionBox(members);
    const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
    const side = Math.max(box.w, box.h);
    if (!side) continue;
    const scale = clamp(side * factor, 1, 1e7) / side;
    for (const it of members) {
      it.x = cx + (it.x - cx) * scale;
      it.y = cy + (it.y - cy) * scale;
      it.w *= scale;
      it.h *= scale;
      if ('fs' in it) it.fs = clamp(it.fs * scale, 2, 4000);
      if (it.type === 'stroke') { resizeStroke(it, it, scale, scale); it.size *= scale; }
    }
  }
  changed();
  return true;
}

// ---------------------------------------------------------------- creating things

export function defaultSize(kind: 'note' | 'text' | ShapeKind) {
  const k = 1 / S.cam.z;
  switch (kind) {
    case 'note': return { w: 200 * k, h: 200 * k };
    case 'ellipse': return { w: 170 * k, h: 100 * k };
    case 'pill': return { w: 180 * k, h: 72 * k };
    case 'rect': return { w: 170 * k, h: 90 * k };
    case 'diamond': return { w: 150 * k, h: 120 * k };
    default: return { w: 0, h: 0 };
  }
}

/** Caller is responsible for checkpoint(). */
export function createNode(kind: 'note' | 'text' | ShapeKind, box: Box, placement: Pt = box): TextualItem {
  const k = 1 / S.cam.z;
  const { x, y, w, h } = box;
  let it: TextualItem;
  if (kind === 'note') it = { id: uid(), type: 'note', x, y, w, h, text: '', color: S.last.note, fs: 16 * k };
  else if (kind === 'text') it = { id: uid(), type: 'text', x, y, w, h, text: '', color: textColorAt(placement), fs: 22 * k };
  else it = { id: uid(), type: 'shape', shape: kind, x, y, w, h, text: '', color: S.last.shape, fs: 16 * k };
  S.items.push(it);
  return it;
}

export function makeEdge(from: string, to: string): EdgeItem {
  const src = getItem(from);
  const sw = src && (src.type === 'shape' || src.type === 'note') ? src.fs / 8 : 2 / S.cam.z;
  return {
    id: uid(), type: 'edge', from, to, label: '', color: S.last.edge, fs: sw * 7, sw,
    arrowSize: S.arrow.size, ...(S.arrow.glow && { glow: true }),
  };
}

/** A blank node shaped like `src` (used for "add connected bubble"). Not yet added to the board. */
export function siblingOf(src: NodeItem): NodeItem {
  if (src.type === 'shape' || src.type === 'note') {
    const sibling = { ...structuredClone(src), id: uid(), text: '' };
    delete sibling.groupId;
    return sibling;
  }
  const sz = defaultSize('ellipse');
  return { id: uid(), type: 'shape', shape: 'ellipse', x: 0, y: 0, w: sz.w, h: sz.h, text: '', color: S.last.shape, fs: 16 / S.cam.z };
}

export type Side = 'n' | 'e' | 's' | 'w';

export function createSibling(id: string, side: Side = 'e') {
  if (!canEdit()) return;
  const src = getItem(id);
  if (!isNode(src) || src.type === 'stroke') return;
  stopEditing();
  const n = siblingOf(src);
  const gap = Math.max(src.w, src.h) * 0.35 + 24 / S.cam.z;
  const cx = src.x + src.w / 2, cy = src.y + src.h / 2;
  if (side === 'e') { n.x = src.x + src.w + gap; n.y = cy - n.h / 2; }
  else if (side === 'w') { n.x = src.x - gap - n.w; n.y = cy - n.h / 2; }
  else if (side === 's') { n.y = src.y + src.h + gap; n.x = cx - n.w / 2; }
  else { n.y = src.y - gap - n.h; n.x = cx - n.w / 2; }

  // Step sideways until there's free space so siblings fan out instead of stacking.
  const others = S.items.filter(isNode);
  const pad = gap * 0.25;
  for (let i = 0; i < 60; i++) {
    const probe = { x: n.x - pad, y: n.y - pad, w: n.w + pad * 2, h: n.h + pad * 2 };
    if (!others.some((o) => intersects(probe, o))) break;
    if (side === 'e' || side === 'w') n.y += n.h + gap * 0.4;
    else n.x += n.w + gap * 0.4;
  }

  checkpoint();
  S.items.push(n, makeEdge(src.id, n.id));
  S.selected = new Set([n.id]);
  changed();
  if (isTextual(n)) startEditing(n.id);
  else panIntoView(n);
}

export function panIntoView(b: Box) {
  const { x, y, z } = S.cam;
  const L = b.x * z + x, T = b.y * z + y, R = L + b.w * z, B = T + b.h * z;
  const m = 80;
  let dx = 0, dy = 0;
  if (R > innerWidth - m) dx = innerWidth - m - R;
  if (L + dx < m) dx = m - L;
  if (B > innerHeight - m) dy = innerHeight - m - B;
  if (T + dy < m) dy = m - T;
  if (dx || dy) animateCam({ x: x + dx, y: y + dy, z });
}

// ---------------------------------------------------------------- text editing

/** One undo step per editing session, taken at the first keystroke. */
let liveSession = false;

export function startEditing(id: string) {
  if (!canEdit()) return;
  const it = getItem(id);
  if (!canEditText(it)) return;
  if (S.editing && S.editing !== id) stopEditing();
  S.editing = id;
  liveSession = false;
  S.selected = new Set([id]);
  render();
  const t = textElOf(id);
  if (!t) return;
  const text = it.type === 'edge' ? it.label : it.text;
  drawText(t, text, it.runs);
  prepareEditor(t);
  t.contentEditable = 'true';
  t.classList.add('editing');
  t.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(t);
  const sel = getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  if (!text && it.runs?.[0]) {
    const style = it.runs[0];
    if (style.font && Object.hasOwn(FONTS, style.font)) document.execCommand('fontName', false, FONTS[style.font][1]);
    if (style.bold) document.execCommand('bold');
    if (style.underline) document.execCommand('underline');
    if (style.highlight) document.execCommand('hiliteColor', false, TEXT_HIGHLIGHT);
  }
  if (isNode(it)) panIntoView(it);
}

/** While typing: copy the text into the board so collaborators see it keystroke by keystroke. */
export function liveText() {
  const id = S.editing;
  if (!id) return;
  const it = getItem(id);
  const t = textElOf(id);
  if (!canEditText(it) || !t) return;
  const { text, runs } = readEditor(t);
  const prev = it.runs ?? [];
  const sameRuns = prev.length === runs.length && runs.every((r, i) => r.at === prev[i].at && sameStyle(r, prev[i]));
  if (text === (it.type === 'edge' ? it.label : it.text) && (sameRuns || !text)) return;
  if (!liveSession) { checkpoint(); liveSession = true; }
  if (it.type === 'edge') it.label = text;
  else it.text = text;
  if (runs.length) it.runs = runs;
  else delete it.runs;
  scheduleSave();
}

export function stopEditing() {
  const id = S.editing;
  if (!id) return;
  liveText();
  S.editing = null;
  const t = textElOf(id);
  const it = getItem(id);
  if (t) {
    t.contentEditable = 'false';
    t.classList.remove('editing');
    forgetDrawnText(t);
  }
  if (it?.type === 'text' && !it.text.trim()) {
    S.items = S.items.filter((i) => i !== it && !(i.type === 'edge' && (i.from === it.id || i.to === it.id)));
    S.selected.delete(it.id);
  }
  liveSession = false;
  expandGroups(S.selected);
  getSelection()?.removeAllRanges();
  changed();
}

// ---------------------------------------------------------------- images

function loadImage(url: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 400, h: img.naturalHeight || 300 });
    img.onerror = () => resolve({ w: 400, h: 300 });
    img.src = url;
  });
}

export async function addImages(files: File[], at: { x: number; y: number }) {
  if (!canEdit()) return;
  const imgs = files.filter((f) => f.type.startsWith('image/'));
  if (!imgs.length) return;
  const k = 1 / S.cam.z;
  const board = session.boardId;
  // Show each picture straight away, where it will land, while it uploads.
  const pending = await preparingImages(() => Promise.all(imgs.map(async (f, i) => {
    const url = URL.createObjectURL(f);
    const dims = await loadImage(url);
    const s = Math.min(1, 520 / Math.max(dims.w, dims.h));
    const w = dims.w * s * k, h = dims.h * s * k;
    const box = { x: at.x - w / 2 + i * 24 * k, y: at.y - h / 2 + i * 24 * k, w, h };
    if (session.scratch) URL.revokeObjectURL(url);
    return { f, box, ghost: session.scratch ? null : showUploading(url, box) };
  })));
  const results = await Promise.all(pending.map(async ({ f, box, ghost }) => {
    try {
      const blob = await addBoardImage(f, (p) => ghost?.progress(p));
      return { item: { id: uid(), type: 'image', blob, ...box } satisfies ImageItem, ghost };
    } catch {
      ghost?.fail();
      return null;
    }
  }));
  const ok = results.filter((r) => r !== null);
  if (ok.length < results.length) toast(results.length > 1 ? 'Some images could not be uploaded' : 'Could not upload that image');
  // Switched to another board while uploading: don't drop the images onto that one.
  if (board && session.boardId !== board) { ok.forEach((r) => r.ghost?.fail()); return; }
  if (!ok.length) return;
  const created = ok.map((r) => r.item);
  placeImages(created);
  for (const r of ok) r.ghost?.done(r.item.id);
}

/** Add a set of uploaded images as one board edit. */
export function placeImages(created: ImageItem[]) {
  stopEditing();
  checkpoint();
  S.items.push(...created);
  if (S.tool !== 'select') setTool('select');
  S.selected = new Set(created.map((c) => c.id));
  changed();
}

// ---------------------------------------------------------------- camera

export const screenToWorld = (cx: number, cy: number) => ({ x: (cx - S.cam.x) / S.cam.z, y: (cy - S.cam.y) / S.cam.z });
export const viewCenter = () => screenToWorld(innerWidth / 2, innerHeight / 2);

export const MIN_Z = 0.03, MAX_Z = 8;

let anim = 0;
export function stopCamAnim() { cancelAnimationFrame(anim); anim = 0; }

export function zoomAt(cx: number, cy: number, nz: number) {
  stopCamAnim();
  nz = clamp(nz, MIN_Z, MAX_Z);
  const { x, y, z } = S.cam;
  const wx = (cx - x) / z, wy = (cy - y) / z;
  S.cam = { x: cx - wx * nz, y: cy - wy * nz, z: nz };
  applyCamera();
}

export function animateCam(to: Camera, ms = 260) {
  stopCamAnim();
  const vw = innerWidth / 2, vh = innerHeight / 2;
  const from = { ...S.cam };
  const c0 = { x: (vw - from.x) / from.z, y: (vh - from.y) / from.z };
  const c1 = { x: (vw - to.x) / to.z, y: (vh - to.y) / to.z };
  const t0 = performance.now();
  const step = (t: number) => {
    const p = Math.min(1, (t - t0) / ms);
    const e = 1 - Math.pow(1 - p, 3);
    const z = Math.exp(Math.log(from.z) + (Math.log(to.z) - Math.log(from.z)) * e);
    const cx = c0.x + (c1.x - c0.x) * e, cy = c0.y + (c1.y - c0.y) * e;
    S.cam = { x: vw - cx * z, y: vh - cy * z, z };
    applyCamera();
    anim = p < 1 ? requestAnimationFrame(step) : 0;
  };
  anim = requestAnimationFrame(step);
}

export function zoomBy(f: number) {
  const nz = clamp(S.cam.z * f, MIN_Z, MAX_Z);
  setZoom(nz);
}

export function setZoom(nz: number) {
  const c = viewCenter();
  animateCam({ x: innerWidth / 2 - c.x * nz, y: innerHeight / 2 - c.y * nz, z: nz });
}

export function zoomToFit() {
  const ns = S.items.filter(isNode);
  if (!ns.length) {
    animateCam({ x: innerWidth / 2, y: innerHeight / 2, z: 1 });
    return;
  }
  const b = unionBox(ns);
  const pad = 96;
  const z = clamp(Math.min((innerWidth - pad * 2) / (b.w || 1), (innerHeight - pad * 2) / (b.h || 1)), MIN_Z, 1.5);
  animateCam({ x: innerWidth / 2 - (b.x + b.w / 2) * z, y: innerHeight / 2 - (b.y + b.h / 2) * z, z });
}

// ---------------------------------------------------------------- board files

/** Import an exported .json as a new board (never overwrites the current one). */
export async function importBoard(file: File) {
  if (session.scratch) return toast('Import a board file from a regular board.');
  try {
    const data = JSON.parse(await file.text());
    if (data?.app !== 'brainboard' || !Array.isArray(data.items)) throw new Error('not a board');
    toast('Importing…');
    // The server assigns fresh image IDs. Imported IDs belong to the source board.
    const images = new Map<string, string>();
    for (const [id, url] of Object.entries(data.blobs ?? {})) {
      const b = await (await fetch(String(url))).blob();
      images.set(id, await api.uploadImage(b));
    }
    for (const item of data.items) if (item.type === 'image') item.blob = images.get(item.blob) ?? item.blob;
    const name = String(data.name ?? file.name.replace(/\.json$/i, '').replace(/^brainboard-/, 'Imported ')).slice(0, 80);
    const meta = await api.createBoard(name, data.items);
    location.hash = meta.id;
    toast(`Imported as “${meta.name}”`);
  } catch {
    toast('That file isn’t a brainboard export');
  }
}

export function clearBoard() {
  if (!canEdit()) return;
  if (!S.items.length) return;
  stopEditing();
  checkpoint();
  S.items = [];
  S.selected.clear();
  changed();
  toast(keyLabel('Board cleared · ⌘Z to undo'));
}
