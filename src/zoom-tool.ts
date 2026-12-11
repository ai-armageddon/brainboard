// Zoom gestures use screen coordinates so the drag origin stays fixed as the board moves.
import { animateCam, MAX_Z, MIN_Z, screenToWorld, zoomAt } from './actions';
import { clamp } from './geometry';
import { applyCamera } from './render';
import { S } from './state';
import type { Camera, Pt } from './types';

export interface ZoomDrag {
  kind: 'zoom';
  start: Pt;
  initialZoom: number;
  box: boolean;
  out: boolean;
  moved: boolean;
}

const frame = document.getElementById('zoom-frame')!;
const lens = document.getElementById('zoom-lens')!;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let focusAnimation: Animation | null = null;

export function clearZoomEffects() {
  focusAnimation?.cancel();
  focusAnimation = null;
  frame.hidden = lens.hidden = true;
}

function showLens(at: Pt, scale = 1) {
  lens.style.left = at.x + 'px';
  lens.style.top = at.y + 'px';
  lens.style.transform = `scale(${scale})`;
  lens.hidden = false;
}

export function moveZoom(d: ZoomDrag, x: number, y: number) {
  if (d.box) { x = clamp(x, 0, innerWidth); y = clamp(y, 0, innerHeight); }
  const dx = x - d.start.x, dy = y - d.start.y;
  if (!d.moved && Math.hypot(dx, dy) < 4) return;
  d.moved = true;
  if (d.box) {
    Object.assign(frame.style, { left: Math.min(x, d.start.x) + 'px', top: Math.min(y, d.start.y) + 'px',
      width: Math.abs(dx) + 'px', height: Math.abs(dy) + 'px' });
    frame.hidden = false;
  } else {
    zoomAt(d.start.x, d.start.y, d.initialZoom * 2 ** (dx / 160));
    if (!reduced.matches) showLens(d.start, clamp((S.cam.z / d.initialZoom) ** 0.28, 0.65, 1.65));
  }
}

function focusZoom(to: Camera, origin: Pt, destination: Pt) {
  if (reduced.matches) {
    S.cam = to;
    applyCamera();
    return;
  }
  const inward = to.z >= S.cam.z;
  const duration = 390;
  showLens(origin);
  const dx = destination.x - origin.x, dy = destination.y - origin.y;
  focusAnimation = lens.animate([
    { opacity: 0.15, transform: `scale(${inward ? 0.65 : 1.5})` },
    { opacity: 0.8, offset: 0.32 },
    { opacity: 0, transform: `translate(${dx}px, ${dy}px) scale(${inward ? 1.65 : 0.6})` },
  ], { duration, easing: 'cubic-bezier(.22,.72,.22,1)' });
  focusAnimation.onfinish = () => { lens.hidden = true; focusAnimation = null; };
  animateCam(to, duration);
}

export function finishZoom(d: ZoomDrag, x: number, y: number) {
  if (d.box) { x = clamp(x, 0, innerWidth); y = clamp(y, 0, innerHeight); }
  moveZoom(d, x, y);
  clearZoomEffects();
  if (!d.box && d.moved) return;
  const w = Math.abs(x - d.start.x), h = Math.abs(y - d.start.y);
  if (d.box && (w < 6 || h < 6)) return;
  const origin = d.box ? { x: (x + d.start.x) / 2, y: (y + d.start.y) / 2 } : d.start;
  const destination = d.box ? { x: innerWidth / 2, y: innerHeight / 2 } : origin;
  const factor = d.box ? 0.90 * Math.min(innerWidth / w, innerHeight / h) : d.out ? 1 / 1.5 : 1.5;
  const z = clamp(S.cam.z * factor, MIN_Z, MAX_Z);
  const world = screenToWorld(origin.x, origin.y);
  focusZoom({ x: destination.x - world.x * z, y: destination.y - world.y * z, z }, origin, destination);
}
