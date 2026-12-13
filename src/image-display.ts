import type { Box, Camera } from './types';

/** Prefetch just beyond the viewport. A missing size requests the original. */
export function displaySize(box: Box, cam: Camera, width: number, height: number, pixelRatio: number) {
  const margin = 256;
  const x = cam.x + box.x * cam.z, y = cam.y + box.y * cam.z;
  const w = box.w * cam.z, h = box.h * cam.z;
  if (x > width + margin || y > height + margin || x + w < -margin || y + h < -margin) return null;
  const pixels = Math.max(w, h) * pixelRatio;
  return pixels <= 256 ? 256 : pixels <= 1024 ? 1024 : undefined;
}
