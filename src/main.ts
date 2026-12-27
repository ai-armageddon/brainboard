import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './style.css';
import { paintLogos } from './brand';
import { initVim } from './vim';
import { setInviter } from './friends';
import { initAccount, openAuth } from './account';
import { resolveInvite } from './invite-gate';
import { initVoice } from './voice';
import { startFirstTour, tourSeen } from './tour';
import { S, loadPrefs, requestRender } from './state';
import { applyCamera, render } from './render';
import { buildUI, showOverlay, updateToolUI } from './ui';
import { initInput } from './input';
import { api, events, loadSession, session, startDraft } from './net';
import { openBoard, openDraft, restoreCamera } from './boards';
import { initCollab } from './collab';
import { initInk } from './ink';
import { showReleaseOnUpgrade } from './release-notes';
import { initSearch } from './search';
import { initScratch } from './scratch';
import { initHome, loadBoards, openHome } from './home';
import { initViews } from './views';
import { initBoardAreas } from './board-areas';
import { initWriting } from './writing';
import { initScreenshot } from './screenshot';
import { initBrowse } from './browse';
import { blobGet, kvGet, kvSet } from './db';
import type { Item } from './types';
import { initInterfaceMotion } from './interface-motion';
import './interface.css';

/** One-time move of a board saved by the earlier browser-only version. */
async function migrateFromBrowser(): Promise<boolean> {
  try {
    if (await kvGet('migrated')) return false;
    const old = await kvGet<{ items: Item[] }>('board');
    if (!old?.items?.length) return false;
    const images = new Map<string, string>();
    for (const it of old.items) {
      if (it.type !== 'image') continue;
      if (!images.has(it.blob)) {
        const b = await blobGet(it.blob);
        if (b) images.set(it.blob, await api.uploadImage(b));
      }
      it.blob = images.get(it.blob) ?? it.blob;
    }
    await api.createBoard('My board', old.items);
    await kvSet('migrated', true);
    return true;
  } catch (err) {
    console.warn('brainboard: migration skipped', err);
    return false;
  }
}

async function main() {
  loadPrefs();
  paintLogos();
  buildUI();
  initCollab();
  initInk();
  initHome();
  // Search consumes element and view targets on startup. Keep them across
  // redirects that finish signing in or attach an existing invitation.
  const arrival = new URL(location.href);
  initSearch();
  initViews();
  initBoardAreas();
  initScreenshot();
  initVim();
  initWriting();
  initAccount();
  initVoice();
  initBrowse();
  initInput();
  updateToolUI();
  initInterfaceMotion();
  applyCamera();
  render();
  document.body.classList.add('ready');

  events.addEventListener('welcome', () => {
    if (session.scratch) return;
    queueMicrotask(showReleaseOnUpgrade);
    // Empty boards offer the tour inline. Only auto-start on a direct visit to a populated board.
    if (S.items.length && !tourSeen()) setTimeout(startFirstTour, 900);
  }, { once: true });
  events.addEventListener('welcome', (e) => {
    if ((e as CustomEvent<boolean>).detail && session.boardId) restoreCamera(session.boardId);
    document.body.classList.add('loaded');
    requestRender();
  });

  const params = new URLSearchParams(location.search);
  if (params.has('scratch') && !params.has('invite')) {
    initScratch();
    startDraft(true);
    // A scratch page restored by the back/forward cache must start empty too.
    window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
    void loadSession().catch(() => { /* Drawing is local even when the server is offline. */ });
    return;
  }

  // Who are we? (Also hands this browser an anonymous identity, so nobody has to sign in.)
  try {
    await loadSession();
  } catch {
    showOverlay('offline');
    return;
  }

  const invite = params.get('invite');
  const hashId = location.hash.slice(1);

  // Recheck access if the visitor switches accounts while the join form or private-board notice is open.
  events.addEventListener('account', () => {
    if (!document.querySelector('#overlay:not([hidden]) :is(.join, .private-board)')) return;
    if (arrival.hash === location.hash) history.replaceState(null, '', arrival);
    location.reload();
  });

  if (invite) {
    session.invite = invite;
    let details;
    try {
      details = await resolveInvite(hashId);
    } catch {
      showOverlay('invalid');
      return;
    }
    if (details.role !== 'owner') {
      document.body.classList.add('guest');
      setInviter(details.ownerId ?? null);
      showOverlay('join', () => openBoard(hashId), undefined, details);
      return;
    }
    // An owner opening a forwarded link is still the owner. Drop the invite from the address bar.
    session.invite = null;
    const url = new URL(location.href);
    url.searchParams.delete('invite');
    history.replaceState(null, '', url);
  }

  let boards;
  try {
    boards = await api.boards();
  } catch {
    showOverlay('offline');
    return;
  }
  if (!boards.length && await migrateFromBrowser()) boards = await api.boards();
  // A link to one of your boards opens it. With no link you start blank: your boards are in the menu,
  // and a visit alone never shows (or creates) a board.
  if (boards.some((b) => b.id === hashId)) openBoard(hashId);
  else if (hashId) await openSomeoneElses(hashId, arrival);
  else {
    openDraft();
    void loadBoards(boards);
    if (params.get('signin') === '1') {
      history.replaceState(null, '', location.pathname);
      openAuth('signin');
    } else if (params.has('public-boards') || params.has('public-fun')) {
      history.replaceState(null, '', location.pathname);
      openHome('public-boards');
    }
  }

  window.addEventListener('hashchange', () => {
    const next = location.hash.slice(1);
    if (!next || next === session.boardId) return;
    void api.boards().then((mine) => (mine.some((b) => b.id === next) ? openBoard(next) : openSomeoneElses(next)), () => openBoard(next));
  });
}

/**
 * The link names a board that isn't yours. A board's address alone lets nobody in, so say so: quietly
 * showing a blank board instead leaves the visitor thinking they joined, on a board of their own.
 */
async function openSomeoneElses(id: string, url = new URL(location.href)) {
  // A temporary empty room drops out of the list before its reconnect window expires.
  if ((await api.me(id).catch(() => null))?.role === 'owner') {
    openBoard(id);
    return;
  }
  // Been invited to it before? Go back in through that invite.
  const invited = (await api.shared().catch(() => [])).find((b) => b.id === id);
  if (invited) {
    url.searchParams.set('invite', invited.token);
    url.hash = id;
    location.replace(url.href);
    return;
  }
  const archived = (await api.archives().catch(() => [])).some(b => b.id === id);
  if (archived) { openDraft(); openHome('archives'); }
  // Keep the requested URL until the visitor signs in or chooses to start a new board.
  else showOverlay('private', openDraft);
}

void main();
