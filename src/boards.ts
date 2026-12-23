// Which board is open, and where each board's camera was left (per viewer).
import { S } from './state';
import { applyCamera } from './render';
import { adoptDraft, api, events, joinBoard, leaveBoard, session, startDraft } from './net';
import { zoomToFit } from './actions';
import type { Camera } from './types';

const camKey = (id: string) => `bb-cam-${id}`;

export function restoreCamera(id: string) {
  try {
    const c = JSON.parse(localStorage.getItem(camKey(id)) ?? 'null') as Camera | null;
    if (c && Number.isFinite(c.x) && Number.isFinite(c.z)) { S.cam = c; applyCamera(); return; }
  } catch { /* ignore */ }
  S.cam = { x: innerWidth / 2, y: innerHeight / 2, z: 1 };
  applyCamera();
  if (S.items.length) zoomToFit();
}

let camTimer = 0;
function storeCamera() {
  clearTimeout(camTimer);
  camTimer = 0;
  if (session.boardId) try { localStorage.setItem(camKey(session.boardId), JSON.stringify(S.cam)); } catch { /* ignore */ }
}

export function saveCamera() {
  clearTimeout(camTimer);
  camTimer = window.setTimeout(storeCamera, 300);
}

// A quick switch can beat the debounce. Save against the outgoing board, never the incoming one.
events.addEventListener('board-leaving', () => { if (camTimer) storeCamera(); });
window.addEventListener('pagehide', () => { if (camTimer) storeCamera(); });

const setHash = (id: string) => history.replaceState(null, '', `${location.pathname}${location.search}${id ? `#${id}` : ''}`);

/** Put the open board in the URL (once it has been worked on, or picked on purpose). */
export function showBoardInUrl() {
  if (session.boardId && location.hash.slice(1) !== session.boardId) setHash(session.boardId);
}
events.addEventListener('local-change', () => { if (session.draft) void ensureBoard(); else showBoardInUrl(); });

let creating: Promise<string | null> | null = null;

/**
 * Make sure there is a real board to work with. A blank draft becomes one on its first edit (or when
 * someone renames, shares, presents or talks on it). Resolves once connected, or after a few seconds.
 */
export function ensureBoard(intent: 'automatic' | 'save' = 'automatic'): Promise<string | null> {
  if (session.scratch) {
    events.dispatchEvent(new CustomEvent('notice', { detail: 'Save your scratch board to use this feature.' }));
    return Promise.resolve(null);
  }
  if (session.boardId) return Promise.resolve(session.boardId);
  if (!session.draft) return Promise.resolve(null);
  if (creating) return creating;
  const request: Promise<string | null> = (async () => {
    try {
      const b = await api.createBoard(session.boardName || 'Untitled board', undefined, intent === 'automatic');
      if (!session.draft || session.boardId) return null;
      const welcomed = new Promise<void>((r) => {
        events.addEventListener('welcome', () => r(), { once: true });
        setTimeout(r, 4000);
      });
      adoptDraft(b.id);
      setHash(b.id);
      noteOpened(b.id);
      try { localStorage.setItem('bb-last-board', b.id); } catch { /* ignore */ }
      await welcomed;
      return session.boardId === b.id ? b.id : null;
    } catch {
      return null;
    }
  })();
  creating = request;
  void request.finally(() => { if (creating === request) creating = null; });
  return request;
}

/** Do not replace a draft while its first edit is still waiting for a board ID. */
function pendingCreation() {
  return creating ?? (session.draft && S.items.length ? ensureBoard() : null);
}

function waitForDraft(resume: () => void) {
  const pending = pendingCreation();
  if (!pending) return false;
  void pending.then(saved => {
    if (saved && session.boardId === saved && session.status === 'live') resume();
    else events.dispatchEvent(new CustomEvent('notice', { detail: 'Wait for your changes to sync before switching boards.' }));
  });
  return true;
}

export async function newDraft() {
  const pending = pendingCreation();
  if (pending && (!await pending || session.status !== 'live')) return false;
  if (session.draft) startDraft();
  else openDraft();
  return true;
}

/** Land on a blank, unsaved board (nothing is created until it's used). */
export function openDraft() {
  if (session.draft) return;
  leaveBoard();
  creating = null;
  setHash('');
  startDraft();
}

const OPENED_KEY = 'bb-opened';
let tabHistory: Record<string, number> | undefined;
/** When this browser last opened each board (feeds "Recent" on the boards screen). */
export function openedAt(): Record<string, number> {
  if (tabHistory) return tabHistory;
  try {
    const raw = JSON.parse(localStorage.getItem(OPENED_KEY) ?? '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const entries = Object.entries(raw).filter((pair): pair is [string, number] =>
        typeof pair[1] === 'number' && Number.isFinite(pair[1]) && pair[1] > 0);
      return Object.fromEntries(entries);
    }
  } catch { /* A browser may disable local storage. */ }
  return {};
}
function noteOpened(id: string) {
  const all = { ...openedAt(), [id]: Date.now() };
  const keep = Object.fromEntries(Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, 200));
  try { localStorage.setItem(OPENED_KEY, JSON.stringify(keep)); tabHistory = undefined; }
  catch { tabHistory = keep; }
}

/** Cover the canvas while a board loads, so you never see a half-empty board or the "Empty board" scene. */
function showLoading(name?: string) {
  const label = document.querySelector<HTMLElement>('#splash .splash-label');
  if (label) label.textContent = name ? `Opening “${name}”…` : 'Opening board…';
  document.body.classList.add('switching');
}
const hideLoading = () => document.body.classList.remove('switching');
events.addEventListener('welcome', e => {
  hideLoading();
  // Reconnects and rejected invites shouldn't reorder the switcher.
  if ((e as CustomEvent<boolean>).detail && session.boardId) noteOpened(session.boardId);
});
events.addEventListener('fatal', hideLoading);

/** Open a board you own or were invited to. `name`, when known, is shown while it loads. */
export function openBoard(id: string, name?: string) {
  if (id === session.boardId) return;
  if (session.scratch) {
    window.open('/#' + encodeURIComponent(id), '_blank', 'noopener');
    return;
  }
  if (waitForDraft(() => openBoard(id, name))) return;
  showLoading(name);
  leaveBoard();
  setHash(id);
  if (!session.invite) try { localStorage.setItem('bb-last-board', id); } catch { /* ignore */ }
  joinBoard(id);
}


/** Switching to or from a guest board needs a fresh page with the destination's invite. */
export function navigateToBoard(id: string, name: string, token?: string, elementId?: string) {
  if (id === session.boardId) return;
  // Other tabs share the visit history. Keep this tab's outgoing board immediately
  // behind the destination so switching back actually returns to where we were.
  if (session.boardId && session.status === 'live') noteOpened(session.boardId);
  if (token || session.invite) {
    if (!session.scratch && waitForDraft(() => navigateToBoard(id, name, token, elementId))) return;
    const dest = new URL('/', location.origin);
    if (token) dest.searchParams.set('invite', token);
    if (elementId) dest.searchParams.set('element', elementId);
    dest.hash = encodeURIComponent(id);
    if (session.scratch) window.open(dest.href, '_blank', 'noopener');
    else location.href = dest.href;
  } else openBoard(id, name);
}
