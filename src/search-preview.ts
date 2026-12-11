// Use copies of the rendered items to preview the neighborhood without touching the live camera.
import { edgeGeom, intersects, unionBox } from './geometry';
import { edgeElsOf, nodeElOf } from './render';
import { S, getItem } from './state';
import type { Box, EdgeItem } from './types';

function endpoints(edge: EdgeItem) {
  const from = getItem(edge.from), to = getItem(edge.to);
  return from && to && from.type !== 'edge' && to.type !== 'edge' ? [from, to] as const : null;
}

export function elementBox(id: string): Box | undefined {
  const item = getItem(id);
  if (!item || item.type !== 'edge') return item;
  const nodes = endpoints(item);
  if (!nodes) return;
  const mid = edgeGeom(nodes[0], nodes[1], item.sw).mid;
  const label = edgeElsOf(id)?.label;
  const w = label?.offsetWidth || 32, h = label?.offsetHeight || 32;
  return { x: mid.x - w / 2, y: mid.y - h / 2, w, h };
}

export function showSearchPreview(host: HTMLElement, id?: string) {
  const target = id && elementBox(id);
  host.hidden = !target;
  host.replaceChildren();
  if (!target) return;
  const w = host.clientWidth, h = host.clientHeight;
  if (!w || !h) return;
  const scale = Math.min(w / (target.w + 240), h / (target.h + 120), 0.65);
  const area = { w: w / scale, h: h / scale, x: 0, y: 0 };
  area.x = target.x + (target.w - area.w) / 2;
  area.y = target.y + (target.h - area.h) / 2;
  const layer = document.createElement('div');
  layer.className = 'search-preview-world';
  layer.style.transform = `scale(${scale}) translate(${-area.x}px, ${-area.y}px)`;
  const edges = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  layer.append(edges);
  const nodes = new Map(S.items.map(it => [it.id, it]));
  for (const item of S.items) {
    let original: HTMLElement | undefined;
    if (item.type === 'edge') {
      const from = nodes.get(item.from), to = nodes.get(item.to);
      if (!from || !to || from.type === 'edge' || to.type === 'edge' || !intersects(unionBox([from, to]), area)) continue;
      const els = edgeElsOf(item.id);
      if (!els) continue;
      edges.append(els.g.cloneNode(true));
      original = els.label;
    } else if (intersects(item, area)) original = nodeElOf(item.id);
    if (!original) continue;
    const copy = original.cloneNode(true) as HTMLElement;
    copy.classList.remove('selected', 'editing', 'solo');
    copy.classList.toggle('search-preview-target', item.id === id);
    if (item.id === id && item.type === 'edge' && !item.label) {
      copy.style.display = 'block';
      copy.style.transform = `translate(${target.x}px,${target.y}px)`;
    }
    layer.append(copy);
  }
  host.append(layer);
}
