import { inkPath, intersects, shapePath } from './geometry';
import { nodeElOf, viewport } from './render';
import { S } from './state';
import type { Pt } from './types';

// A small patch avoids choosing white just because the click landed on a thin printed line.
const SIDE = 9;
function linear(channel: number) {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function textColorAt(at: Pt): 'ink' | 'white' | 'black' {
  const size = SIDE / S.cam.z;
  const patch = { x: at.x - size / 2, y: at.y - size / 2, w: size, h: size };
  const surfaces = S.items.filter(it => it.type !== 'edge' && it.type !== 'text' && intersects(patch, it));
  if (!surfaces.length) return 'ink'; // The bare canvas follows each viewer's theme.

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIDE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return 'ink';
  ctx.fillStyle = getComputedStyle(viewport).backgroundColor;
  ctx.fillRect(0, 0, SIDE, SIDE);
  for (const item of surfaces) {
    if (item.type === 'edge' || item.type === 'text') continue;
    const el = nodeElOf(item.id);
    if (!el) continue;
    const style = getComputedStyle(el);
    ctx.save();
    ctx.setTransform(S.cam.z, 0, 0, S.cam.z, (item.x - patch.x) * S.cam.z, (item.y - patch.y) * S.cam.z);
    if (item.type === 'image' || item.type === 'note') {
      const radius = parseFloat(style.borderTopLeftRadius) || 0;
      ctx.beginPath();
      ctx.roundRect(0, 0, item.w, item.h, Math.min(radius, item.w / 2, item.h / 2));
      ctx.clip();
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(0, 0, item.w, item.h);
      const img = item.type === 'image' && el.querySelector('img');
      if (img && img.complete && img.naturalWidth && img.naturalHeight) {
        // Match object-fit: cover and the centered crop used by the board.
        const scale = Math.max(item.w / img.naturalWidth, item.h / img.naturalHeight);
        const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
        ctx.drawImage(img, (item.w - w) / 2, (item.h - h) / 2, w, h);
      }
    } else if (item.type === 'shape') {
      ctx.lineWidth = item.fs / 8;
      const path = new Path2D(shapePath(item.shape, item.w, item.h, ctx.lineWidth / 2));
      ctx.fillStyle = style.getPropertyValue('--f');
      ctx.strokeStyle = style.getPropertyValue('--s');
      ctx.fill(path);
      ctx.stroke(path);
    } else {
      const path = new Path2D(inkPath(item));
      ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue('--s');
      ctx.lineJoin = ctx.lineCap = 'round';
      ctx.lineWidth = item.size;
      if (item.outline) ctx.fill(path, 'evenodd');
      else ctx.stroke(path);
    }
    ctx.restore();
  }
  let pixels: Uint8ClampedArray;
  try {
    pixels = ctx.getImageData(0, 0, SIDE, SIDE).data;
  } catch (error) {
    // Some SVG images can be displayed but the browser forbids reading back their pixels.
    if (error instanceof DOMException && error.name === 'SecurityError') return 'ink';
    throw error;
  }
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    sum += 0.2126 * linear(pixels[i]) + 0.7152 * linear(pixels[i + 1]) + 0.0722 * linear(pixels[i + 2]);
  }
  const luminance = sum / (SIDE * SIDE);
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? 'black' : 'white';
}
