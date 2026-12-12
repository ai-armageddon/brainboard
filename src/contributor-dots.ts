import { account, events, session } from './net';
import { DOT_STYLES, type DotStyle } from './protocol';
import { S, requestRender } from './state';
import type { Pt } from './types';

const layer = document.getElementById('contributor-dots')!;
const dots = new Map<string, HTMLButtonElement>();

type Visibility = 'default' | 'on' | 'off';
interface PersonalDots { visibility?: Visibility; style?: DotStyle }
const styleLabel: Record<DotStyle, string> = { standard: 'Standard', glow: 'Glow', subtle: 'Subtle (on hover)' };
let personal: PersonalDots = {};
let loadedKey = '';
let draftPrefs = false;

function storageKey() {
  return `bb-dot-prefs:${account.user?.id ?? 'guest'}:${session.boardId ?? 'draft'}`;
}
function persistPersonal() {
  if (!session.boardId) { draftPrefs = true; return; }
  try { localStorage.setItem(loadedKey, JSON.stringify(personal)); } catch { /* still applies in this tab */ }
}
function preferences() {
  const key = storageKey();
  if (loadedKey !== key) {
    const adopted = draftPrefs && session.boardId && loadedKey === `bb-dot-prefs:${account.user?.id ?? 'guest'}:draft`;
    loadedKey = key;
    draftPrefs = false;
    if (adopted) persistPersonal();
    else {
      personal = {};
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
        if (['default', 'on', 'off'].includes(saved?.visibility)) personal.visibility = saved.visibility;
        if (DOT_STYLES.includes(saved?.style)) personal.style = saved.style;
      } catch { /* use defaults */ }
    }
  }
  return personal;
}
function dotView() {
  const prefs = preferences();
  const policy = session.settings.contributorDots;
  // Older clients wrote "true" as part of ordinary brush preference saves. Only an old opt-out is explicit.
  const visibility = prefs.visibility ?? (S.contributorDots ? 'default' : 'off');
  const on = policy !== 'disabled' && (visibility === 'default' ? policy === 'on' : visibility === 'on');
  return { on, visibility, style: prefs.style ?? session.settings.contributorDotStyle, locked: policy === 'disabled' };
}

const dialog = document.querySelector<HTMLDialogElement>('#dot-preferences')!;
const visibilitySelect = dialog.querySelector<HTMLSelectElement>('[name=visibility]')!;
const styleSelect = dialog.querySelector<HTMLSelectElement>('[name=style]')!;
function refreshControls() {
  const view = dotView();
  document.getElementById('contributor-dots-label')!.textContent = view.locked ? 'Disabled' : view.on ? 'On' : 'Off';
  visibilitySelect.options[0].text = `Use board default (${session.settings.contributorDots === 'on' ? 'on' : 'off'})`;
  visibilitySelect.value = view.locked ? 'off' : view.visibility;
  visibilitySelect.disabled = view.locked;
  styleSelect.options[0].text = `Use board default (${styleLabel[session.settings.contributorDotStyle]})`;
  styleSelect.value = preferences().style ?? 'default';
  styleSelect.disabled = !view.on;
  document.getElementById('dot-preferences-note')!.textContent = view.locked
    ? 'The board owner has disabled contributor dots for everyone.'
    : 'These choices apply to your view of this board in this browser.';
}
export function openDotPreferences() {
  refreshControls();
  if (!dialog.open) dialog.showModal();
}
export function initDotPreferences() {
  const update = () => { refreshControls(); requestRender(); };
  dialog.addEventListener('keydown', e => e.stopPropagation());
  visibilitySelect.addEventListener('change', () => {
    if (dotView().locked) return;
    preferences().visibility = visibilitySelect.value as Visibility;
    persistPersonal();
    update();
  });
  styleSelect.addEventListener('change', () => {
    if (!dotView().on) return;
    const style = styleSelect.value as DotStyle;
    if (DOT_STYLES.includes(style)) preferences().style = style;
    else delete preferences().style;
    persistPersonal();
    update();
  });
  for (const event of ['welcome', 'settings', 'account']) events.addEventListener(event, update);
  events.addEventListener('board-leaving', () => {
    loadedKey = '';
    draftPrefs = false;
    if (dialog.open) dialog.close();
    setHovered(null);
  });
  window.addEventListener('storage', e => {
    if (e.key !== loadedKey && e.key !== null) return;
    loadedKey = '';
    update();
  });
  refreshControls();
}

let hovered: string | null = null;
function setHovered(id: string | null) {
  if (id === hovered) return;
  if (hovered) dots.get(hovered)?.classList.remove('item-hovered');
  hovered = id;
  if (id) dots.get(id)?.classList.add('item-hovered');
}
const viewport = document.getElementById('viewport')!;
function hoveredItem(target: EventTarget | null) {
  if (!(target instanceof Element) || !viewport.contains(target)) return null;
  const el = target.closest<HTMLElement>('[data-id], .contributor-dot');
  return el?.dataset.id ?? el?.dataset.item ?? null;
}
viewport.addEventListener('pointerover', e => setHovered(hoveredItem(e.target)));
viewport.addEventListener('pointerout', e => setHovered(hoveredItem(e.relatedTarget)));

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
  const view = dotView();
  layer.dataset.style = view.style;
  layer.hidden = !view.on || (!session.collaborative && !session.peers.size);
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
      dot.classList.toggle('item-hovered', hovered === it.id);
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
