import { session } from './net';
import { S } from './state';
import type { Pt } from './types';

const layer = document.getElementById('contributor-dots')!;
const dots = new Map<string, HTMLButtonElement>();

// Keep inspecting a credit separate from drawing, dragging, editing or selecting the item.
for (const event of ['pointerdown', 'dblclick', 'click']) {
  layer.addEventListener(event, e => e.stopPropagation());
}
layer.addEventListener('keydown', e => {
  e.stopPropagation();
  if (e.key === 'Escape') document.getElementById('viewport')?.focus();
});
function positionLabel(e: Event) {
  const dot = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!dot) return;
  const rect = dot.getBoundingClientRect();
  dot.classList.toggle('opens-left', rect.left > innerWidth / 2);
  dot.classList.toggle('opens-up', rect.top > innerHeight / 2);
}
layer.addEventListener('pointerover', positionLabel);
layer.addEventListener('focusin', positionLabel);

export function renderContributorDots(edgeMids: ReadonlyMap<string, Pt>) {
  layer.hidden = !S.contributorDots || (!session.collaborative && !session.peers.size);
  if (layer.hidden) {
    if (dots.size) { layer.replaceChildren(); dots.clear(); }
    return;
  }
  const visible = new Set<string>();
  for (const it of S.items) {
    const credit = session.itemCredits.get(it.id);
    const person = credit?.edited ?? credit?.added;
    if (!credit || !person) continue;
    const point = it.type === 'edge' ? edgeMids.get(it.id) : { x: it.x + it.w, y: it.y };
    if (!point) continue;
    visible.add(it.id);
    let dot = dots.get(it.id);
    if (!dot) {
      dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'contributor-dot';
      dot.dataset.item = it.id;
      layer.append(dot);
      dots.set(it.id, dot);
    }
    dot.classList.toggle('on-edge', it.type === 'edge');
    dot.style.left = `${point.x}px`;
    dot.style.top = `${point.y}px`;
    dot.style.setProperty('--contributor-color', person.color);
    const lines = [];
    if (credit.added) lines.push(`Added by ${credit.added.name}`);
    if (credit.edited) lines.push(`Last edited by ${credit.edited.name}`);
    const label = lines.join('\n');
    if (dot.getAttribute('aria-label') !== label) dot.setAttribute('aria-label', label);
  }
  for (const [id, dot] of dots) {
    if (!visible.has(id)) { dot.remove(); dots.delete(id); }
  }
}
