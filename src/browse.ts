// The driver browses inside the board and can share a live view from their device.
// An explicitly configured relay can instead mirror a sandboxed page between viewers.
import { createBoardBrowser, imageSearch, needsChrome } from './board-browser';
import { initBrowserSetup } from './browser-setup';
import { initTabShare } from './tab-share';
import { browseAddress, DEFAULT_BROWSER_SEARCH, httpUrl } from './browser-address';
import { screenToWorld } from './actions';
import { hooks } from './render';
import { S } from './state';
import { goToView } from './views';
import { icon } from './icons';
import { account, browserDo, canEdit, events, sendBrowserEvent, session } from './net';
import { browserRest } from './browser-rest';
import { cleanBrowserEvent, type BrowserEvent, type BrowserState, type LivePage } from './protocol';
import { ensureBoard } from './boards';
import { ensureScreenName } from './account';
import { toast } from './ui';

const el = document.createElement('section');
el.id = 'browse';
el.className = 'panel';
el.tabIndex = -1;
el.hidden = true;
el.setAttribute('role', 'dialog');
el.setAttribute('aria-label', 'Shared browser');
el.innerHTML = `
  <header class="bw-bar">
    <i class="bw-move" aria-hidden="true">${icon('grip', 16)}</i>
    <button class="cbtn" data-bw="back" aria-label="Back" data-tip="Back">${icon('chevronLeft', 18)}</button>
    <button class="cbtn" data-bw="fwd" aria-label="Forward" data-tip="Forward">${icon('chevronRight', 18)}</button>
    <button class="cbtn" data-bw="reload" aria-label="Reload" data-tip="Reload">${icon('reload', 17)}</button>
    <form class="bw-address">
      ${icon('globe', 15)}
      <input name="q" type="text" inputmode="url" enterkeyhint="go" spellcheck="false" autocomplete="off" autocapitalize="off"
        placeholder="Search or type an address" aria-label="Address" />
      <button type="submit" class="bw-submit" hidden>Open</button>
    </form>
    <button class="cbtn" data-bw="images" aria-label="Search Google Images" data-tip="Search Google Images">${icon('image', 17)}</button>
    <button class="cbtn" data-bw="tab" aria-label="Open page in new tab" data-tip="Open page in new tab">${icon('newTab', 17)}</button>
    <button class="cbtn" data-bw="pin" aria-label="Pin browser to board" aria-pressed="false">${icon('pin', 17)}</button>
    <button type="button" class="bw-take" data-bw="live" hidden>Share live</button>
    <button type="button" class="bw-take" data-bw="share-tab" hidden>Share a tab</button>
    <span class="bw-who" hidden></span>
    <button class="bw-take" data-bw="take" hidden>Take control</button>
    <button class="cbtn" data-bw="full" aria-label="Full screen"></button>
    <button class="cbtn" data-bw="close" aria-label="Close"></button>
  </header>
  <div class="bw-stage">
    <div class="bw-page"></div>
    <div class="bw-shield" hidden></div>
    <video class="bw-tab-video" aria-label="Live shared browser tab" autoplay muted playsinline hidden></video>
    <div class="bw-tab-status" role="status"><span></span><button type="button" hidden>Reconnect</button></div>
    <div class="bw-start">
      ${icon('globe', 34)}
      <b>Browse together</b>
      <p></p>
      <div class="bw-quick">
        <button type="button" class="bw-submit" data-connect>Full browser</button>
        <button type="button" class="bw-submit" data-pictures>Find images</button>
      </div>
    </div>
    <i class="bw-loading" hidden></i>
    <div class="bw-note" role="status" hidden><span></span><button type="button"></button></div>
  </div>
  <footer class="bw-options">
    <span class="bw-mode"></span>
    <label class="bw-share-default"><input type="checkbox" /> Share as I browse</label>
    <button type="button" data-gallery hidden>Search Openverse</button>
    <a data-manage href="/browser/" target="_blank" rel="noopener noreferrer" hidden>Manage app</a>
    <button type="button" data-chrome>Full browser</button>
  </footer>
  ${['e', 'w', 's', 'se', 'sw'].map((g) => `<i class="bw-grip" data-grip="${g}"></i>`).join('')}`;

const pill = document.createElement('button');
pill.id = 'browse-pill';
pill.className = 'panel';
pill.hidden = true;

const q = <T extends HTMLElement = HTMLElement>(sel: string) => el.querySelector<T>(sel)!;
const bar = q('.bw-bar');
const stage = q('.bw-stage');
const page = q('.bw-page');
const shield = q('.bw-shield');
const start = q('.bw-start');
const quick = q('.bw-quick');
const connect = q<HTMLButtonElement>('[data-connect]');
const options = q('.bw-options');
const mode = q('.bw-mode');
const chrome = q<HTMLButtonElement>('[data-chrome]');
const gallery = q<HTMLButtonElement>('[data-gallery]');
const submit = q<HTMLButtonElement>('.bw-submit');
const loadingBar = q('.bw-loading');
const noteEl = q('.bw-note');
const address = q<HTMLInputElement>('.bw-address input');
const who = q('.bw-who');
const btn = (name: string) => q<HTMLButtonElement>(`[data-bw="${name}"]`);
const tabShare = initTabShare(q('video.bw-tab-video'), btn('share-tab'), q('.bw-tab-status span'), q('.bw-tab-status button'));

const inBoard = createBoardBrowser(page, pageChanged, () => { if (tabShare.isPublishing()) tabShare.stop(); });
const setup = initBrowserSetup(inBoard, render);
const shareDefault = q<HTMLInputElement>('.bw-share-default input');
const takeover = document.createElement('dialog');
takeover.className = 'auth-card bw-pair';
takeover.setAttribute('aria-label', 'Take control');
takeover.innerHTML = `
  <form class="auth-form">
    <h2>Take control</h2>
    <p>Open this address on your device and show your page to everyone on this board. Your browser starts a separate session.</p>
    <label class="auth-field">Address to open<input type="url" required maxlength="2000" autocomplete="off" /></label>
    <label class="bw-use-chrome"><input type="checkbox"> Use Full browser on this device</label>
    <button class="auth-passkey" type="submit">Load and share live</button>
    <button class="auth-submit" type="button">Cancel</button>
  </form>`;
const takeoverUrl = takeover.querySelector<HTMLInputElement>('[type=url]')!;
const takeoverChrome = takeover.querySelector<HTMLInputElement>('[type=checkbox]')!;
let proposal: BrowserState | null = null;
let preparing: string | undefined;
let starting = false;
let lastSent = '';
let shareChoice: boolean | undefined;
let captureGeneration = 0;

function pageChanged() {
  render();
  const s = session.browser;
  if (!s?.tabShare || !amDriver() || !tabShare.isPublishing() || !inBoard.url || inBoard.loading) return;
  const snapshot = inBoard.snapshot;
  const stamp = JSON.stringify([s.tabShare, snapshot]);
  if (lastSent === stamp) return;
  lastSent = stamp;
  browserDo({ a: 'browser-page', share: s.tabShare, ...snapshot });
}

// ---------------------------------------------------------------- who is who

const me = () => session.you?.id ?? null;
const amDriver = () => !!session.browser && !!me() && session.browser.driver === me();
function driver(): { name: string; color: string } | null {
  const id = session.browser?.driver;
  if (!id) return null;
  const p = id === me() ? session.you : session.peers.get(id);
  return p ? { name: p.name, color: p.color } : null;
}
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

// ---------------------------------------------------------------- the window: where it is, per viewer

interface Geo { x: number; y: number; w: number; h: number }
const GEO_KEY = 'bb-browse-window';
const MIN_W = 320, MIN_H = 240;
let open = false;
let full = false;
let geo = loadGeo();
// Pin coordinates are board units. The frame keeps its original page layout as the camera scales it.
interface Pin extends Geo { zoom: number }
let pin: Pin | null = null;
let pinBoard: string | null = null;
function savePin() {
  if (!session.boardId) return;
  const key = 'bb-browse-pin-' + session.boardId;
  try {
    if (pin) localStorage.setItem(key, JSON.stringify(pin));
    else localStorage.removeItem(key);
  } catch { /* storage unavailable */ }
}
function restorePin() {
  if (pinBoard === session.boardId) return;
  pinBoard = session.boardId;
  if (pin) { savePin(); return; } // A pinned draft has acquired its board id.
  try {
    const saved = JSON.parse(localStorage.getItem('bb-browse-pin-' + pinBoard) ?? 'null');
    if (saved && [saved.x, saved.y, saved.w, saved.h, saved.zoom].every(Number.isFinite)
        && saved.w > 0 && saved.h > 0 && saved.zoom > 0) pin = saved;
  } catch { /* storage unavailable */ }
}
function placePin() {
  if (!pin || full || !open) return;
  el.style.left = (S.cam.x + pin.x * S.cam.z) + 'px';
  el.style.top = (S.cam.y + pin.y * S.cam.z) + 'px';
  el.style.transformOrigin = 'top left';
  el.style.transform = `scale(${S.cam.z / pin.zoom})`;
}
function togglePin() {
  if (full) return;
  if (pin) {
    const box = el.getBoundingClientRect();
    geo = { x: box.x, y: box.y, w: box.width, h: box.height };
    pin = null;
    clampGeo();
    saveGeo();
  } else {
    pin = { ...geo, ...screenToWorld(geo.x, geo.y), zoom: S.cam.z };
  }
  savePin();
  layout();
  render();
}

function loadGeo(): Geo {
  try {
    const g = JSON.parse(localStorage.getItem(GEO_KEY) ?? 'null') as Geo | null;
    if (g && [g.x, g.y, g.w, g.h].every(Number.isFinite)) return g;
  } catch { /* ignore */ }
  const w = Math.min(940, innerWidth - 24);
  const h = Math.min(640, innerHeight - 150);
  return { x: (innerWidth - w) / 2, y: Math.max(12, Math.min(68, innerHeight - h - 12)), w, h };
}
const saveGeo = () => { try { localStorage.setItem(GEO_KEY, JSON.stringify(geo)); } catch { /* ignore */ } };

function clampGeo() {
  geo.w = Math.round(Math.max(Math.min(MIN_W, innerWidth), Math.min(geo.w, innerWidth)));
  geo.h = Math.round(Math.max(Math.min(MIN_H, innerHeight), Math.min(geo.h, innerHeight)));
  // Keep the entire toolbar accessible after restoring a larger window on a smaller screen.
  geo.x = Math.round(Math.max(0, Math.min(geo.x, innerWidth - geo.w)));
  geo.y = Math.round(Math.max(0, Math.min(geo.y, innerHeight - geo.h)));
}

/** A watcher's window takes the shape of the driver's page, so the page fills it without bars. */
function fitToDriver() {
  const s = session.browser;
  if (!account.browserRelay || !s || amDriver() || full || pin) return;
  // What the window adds around the page: its border, and the bar on top.
  const cw = el.offsetWidth - stage.clientWidth, ch = el.offsetHeight - stage.clientHeight;
  const maxH = innerHeight - 24;
  let w = Math.min(geo.w, innerWidth - 16) - cw;
  let h = (w * s.h) / s.w;
  if (h + ch > maxH) { h = maxH - ch; w = (h * s.w) / s.h; }
  geo.w = w + cw;
  geo.h = h + ch;
}

let sizeTimer = 0;
function layout() {
  if (!open) return;
  el.classList.toggle('full', full);
  if (full) el.style.cssText = '';
  else if (pin) {
    el.style.width = pin.w + 'px';
    el.style.height = pin.h + 'px';
    placePin();
  } else {
    clampGeo();
    el.style.cssText = `left:${geo.x}px;top:${geo.y}px;width:${geo.w}px;height:${geo.h}px`;
  }
  const s = session.browser;
  if (!account.browserRelay) return;
  const sw = stage.clientWidth, sh = stage.clientHeight;
  if (!s || amDriver()) {
    // My page is the real size; everyone else scales to it.
    page.style.cssText = '';
    clearTimeout(sizeTimer);
    if (s && sw && sh && (sw !== s.w || sh !== s.h)) sizeTimer = window.setTimeout(() => { if (amDriver()) browserDo({ a: 'size', w: sw, h: sh }); }, 120);
  } else {
    const k = Math.min(sw / s.w, sh / s.h) || 1;
    page.style.cssText = `width:${s.w}px;height:${s.h}px;transform:translate(${(sw - s.w * k) / 2}px,${(sh - s.h * k) / 2}px) scale(${k})`;
  }
}

// Resume only a sanitized address, never a media permission or a live broadcast.
// No cookies, form data or full navigation history are saved to the board.
let sleeping: LivePage | undefined;
const resumeKey = () => 'bb-browser-resume-' + session.boardId;

function snapshotForSleep() {
  if (!open || account.browserRelay || !inBoard.url || (session.browser && !amDriver())) return;
  const state = inBoard.snapshot;
  return state.url ? state : undefined;
}
function forgetResume() {
  try { if (session.boardId) localStorage.removeItem(resumeKey()); } catch { /* memory only */ }
}
function saveResume(state?: LivePage) {
  if (!session.boardId || !state?.chrome) return;
  // Limit cross-tab restoration to the device that was driving, for this board only.
  try {
    localStorage.setItem(resumeKey(), JSON.stringify({ url: state.url, position: state.position, until: Date.now() + 8 * 3600_000 }));
  } catch { /* memory only */ }
}
function restoreBrowser() {
  if (open || !session.boardId || document.hidden || !canEdit() || !setup.paired ||
      session.browser || session.scratch || !account.browser || account.browserRelay) return;
  try {
    const raw = localStorage.getItem(resumeKey());
    if (!raw) return;
    const saved = JSON.parse(raw);
    forgetResume();
    if (saved?.until > Date.now() && typeof saved.url === 'string' && httpUrl(saved.url)) {
      sleeping = { url: saved.url, position: saved.position, chrome: true };
      show();
      resumeBrowser();
    }
  } catch { /* no stored page */ }
}
function resumeBrowser() {
  const snapshot = sleeping;
  sleeping = undefined;
  forgetResume();
  render();
  if (!snapshot || !open || !canEdit() || session.browser || account.browserRelay) return;
  const load = () => {
    if (!open || rest.paused || !canEdit() || session.browser) return;
    shareChoice = shareDefault.checked = false;
    inBoard.visit(snapshot.url, snapshot);
  };
  if (snapshot.chrome) setup.connect(load, true);
  else load();
}

const rest = browserRest(() => {
  sleeping = snapshotForSleep();
  saveResume(sleeping);
  if (inBoard.connected || inBoard.url || starting) {
    cancelPreparation();
    inBoard.clear();
  }
  tabShare.sync(false);
  render();
}, resumeBrowser);
document.addEventListener('visibilitychange', restoreBrowser);

function show() {
  if (open) return;
  open = true;
  if (!account.browserRelay) rest.start();
  el.hidden = false;
  layout();
}
function hide() {
  if (!open) return;
  rest.stop();
  sleeping = undefined;
  forgetResume();
  open = false;
  tabShare.reset();
  tabShare.sync(false);
  if (!account.browserRelay) inBoard.clear();
  cancelPreparation();
  el.hidden = true;
  el.classList.remove('frame-focused');
  full = false;
  unload();
}

// ---------------------------------------------------------------- the page

/** The newest page, and the one before it, which stays on screen until the new one has something to show. */
let frame: HTMLIFrameElement | null = null;
let stale: HTMLIFrameElement | null = null;
/** which load is in `frame` */
let loaded = '';
let lastScroll: BrowserState['scroll'];
let pageTitle = '';
let revealTimer = 0;
let pageRequest: AbortController | undefined;
const loadId = (s: BrowserState) => `${s.key}|${s.n}`;

// :focus-within covers the toolbar, but not an active document inside a cross-origin iframe.
function syncFrameFocus() {
  el.classList.toggle('frame-focused', !!frame && document.activeElement === frame && document.hasFocus());
}

function reveal() {
  clearTimeout(revealTimer);
  if (stale && document.activeElement === stale) {
    (frame !== stale && frame?.isConnected ? frame : el).focus({ preventScroll: true });
  }
  stale?.remove();
  stale = null;
  syncFrameFocus();
}
function unload() {
  pageRequest?.abort();
  reveal();
  frame?.remove();
  frame = null;
  loaded = '';
  pageTitle = '';
  loadingBar.hidden = true;
  note(null);
}

async function load(s: BrowserState) {
  if (!account.browserRelay || !session.boardId) return;
  pageRequest?.abort();
  const request = new AbortController();
  pageRequest = request;
  loaded = loadId(s);
  stale?.remove();
  stale = frame;
  const f = document.createElement('iframe');
  f.className = 'bw-frame';
  // No same-origin: the page gets no access to Brainboard, and can't navigate or pop out of its frame.
  f.setAttribute('sandbox', 'allow-scripts allow-forms');
  f.referrerPolicy = 'no-referrer';
  f.title = 'Web page';
  f.dataset.address = s.url;
  const endpoint = `/api/browse?${new URLSearchParams({ b: session.boardId, k: s.key, n: String(s.n), u: s.url })}`;
  f.addEventListener('load', () => {
    if (f !== frame) return;
    reveal();
    loadingBar.hidden = true;
    // Every page we serve says hello as it starts. Silence means the frame went somewhere on its own.
    window.setTimeout(() => {
      if (f === frame && f.dataset.fresh !== '1') strayed(f);
      delete f.dataset.fresh;
    }, 400);
  });
  frame = f;
  pageTitle = '';
  loadingBar.hidden = false;
  note(null);
  clearTimeout(revealTimer);
  try {
    // A site's scripts see about:srcdoc. Its relative links resolve against the upstream base URL.
    const res = await fetch(endpoint, { signal: request.signal, headers: { 'X-Brainboard-Page': '1' } });
    if (!res.headers.get('content-type')?.startsWith('text/html')) throw new Error('Page unavailable');
    const html = await res.text();
    if (request.signal.aborted || frame !== f) return;
    f.srcdoc = html;
    page.prepend(f);
    revealTimer = window.setTimeout(reveal, 6000);
  } catch {
    if (request.signal.aborted || frame !== f) return;
    reveal();
    loadingBar.hidden = true;
    if (offerImageSearch(f)) return;
    note('This page couldn’t load in the shared browser.', 'Open in new tab', openPageTab);
  }
}

function offerImageSearch(f: HTMLIFrameElement) {
  const search = new URL(f.dataset.address!);
  const terms = search.searchParams.get('q');
  if (!amDriver() || search.hostname !== 'www.google.com' || !terms ||
      (search.searchParams.get('udm') !== '2' && search.searchParams.get('tbm') !== 'isch')) return false;
  note('Google didn’t return pictures here. Open Google in a new tab or try Openverse on the board.',
    'Search Openverse', () => void go('https://openverse.org/search/image?q=' + encodeURIComponent(terms)));
  return true;
}

function strayed(f: HTMLIFrameElement) {
  delete f.dataset.hello;
  if (offerImageSearch(f)) return;
  if (amDriver()) note('This site needs a regular browser tab.', 'Open in new tab', openPageTab);
  else note('This page wandered off on your side.', 'Reload', () => { loaded = ''; sync(); });
}

function note(text: string | null, action = '', run?: () => void) {
  noteEl.hidden = !text;
  noteEl.querySelector('span')!.textContent = text ?? '';
  const b = noteEl.querySelector('button')!;
  b.textContent = action;
  b.hidden = !action;
  b.onclick = run ? () => { note(null); run(); } : null;
}

const tell = (f: HTMLIFrameElement, m: Record<string, unknown>) => f.contentWindow?.postMessage({ bb: 1, ...m }, '*');
/** Tell the page whether to report (I'm driving) or to mirror the driver. */
function sendRole() {
  if (!account.browserRelay || !frame || frame.dataset.hello !== '1') return;
  tell(frame, { t: 'role', drive: amDriver(), who: driver(), scroll: amDriver() ? undefined : lastScroll });
}

// Everything a page says is treated as untrusted: it can ask to go to an address or report activity, nothing else.
window.addEventListener('message', (ev) => {
  const f = frame;
  const s = session.browser;
  const m = ev.data as { bb?: unknown; t?: unknown; url?: unknown; title?: unknown; e?: unknown } | null;
  if (!account.browserRelay || !f || !s || ev.source !== f.contentWindow || !m || m.bb !== 1 || loaded !== loadId(s)) return;
  const url = typeof m.url === 'string' && m.url.length <= 2000 && !m.url.startsWith(`${location.origin}/api/`) ? m.url : null;
  switch (m.t) {
    case 'hello':
      f.dataset.hello = f.dataset.fresh = '1';
      sendRole();
      if (amDriver() && url && url !== s.url) browserDo({ a: 'loc', url, n: s.n });
      return;
    case 'no-pictures': offerImageSearch(f); return;
    case 'focus': syncFrameFocus(); return;
    case 'reload':
      if (document.activeElement === f && document.hasFocus()) navigateHistory('reload');
      return;
    case 'ready': reveal(); return;
    case 'title': pageTitle = typeof m.title === 'string' ? m.title.slice(0, 200) : ''; render(); return;
    case 'nav': if (amDriver() && url) browserDo({ a: 'nav', q: url }); return;
    case 'loc': if (amDriver() && url) browserDo({ a: 'loc', url, n: s.n }); return;
    case 'ev': {
      const e = amDriver() ? cleanBrowserEvent(m.e) : null;
      if (!e) return;
      if (e.k === 'scroll') lastScroll = e;
      sendBrowserEvent(s.n, e);
      return;
    }
    case 'note': if (amDriver()) toast('This page tried to send a form the shared browser can’t submit'); return;
  }
});

// ---------------------------------------------------------------- controls

function navigateHistory(action: 'back' | 'fwd' | 'reload') {
  if (!account.browserRelay) inBoard.historyAction(action);
  else if (amDriver()) browserDo({ a: action });
}

function openPageTab() {
  const url = account.browserRelay ? session.browser?.url : inBoard.url;
  if (url && httpUrl(url)) window.open(url, '_blank', 'noopener,noreferrer');
}
function searchImages() {
  let terms = address.value.trim();
  if (/^https?:\/\//i.test(terms)) {
    const url = httpUrl(terms);
    terms = url?.searchParams.get('q') || url?.searchParams.get('search') || '';
  }
  if (!account.browserRelay && !prefersChrome()) { void go(imageSearch + encodeURIComponent(terms)); return; }
  const url = new URL(terms ? 'https://www.google.com/search' : 'https://images.google.com/');
  if (terms) { url.searchParams.set('udm', '2'); url.searchParams.set('q', terms); }
  void go(url.href);
}

let preferBuiltIn = false;
const prefersChrome = () => inBoard.connected || (!preferBuiltIn && setup.paired && !inBoard.url);

function searchGallery() {
  let text = address.value.trim();
  const url = httpUrl(text);
  if (url) {
    const result = httpUrl(url.searchParams.get('continue') || '') ?? url;
    text = result.searchParams.get('q') ?? result.searchParams.get('search') ?? '';
  }
  void go(imageSearch + encodeURIComponent(text));
}

function cancelPreparation() {
  captureGeneration++;
  starting = false;
  proposal = null;
  preparing = undefined;
  takeover.close();
  setup.cancel();
}

function requestControl() {
  const s = session.browser;
  if (!s || !canEdit() || amDriver() || starting) return;
  if (account.browserRelay || !s.tabShare) {
    browserDo({ a: 'take' });
    return;
  }
  proposal = { ...s };
  takeoverUrl.value = s.url;
  takeoverUrl.placeholder = 'Enter the site you want to share';
  takeoverUrl.setCustomValidity('');
  takeoverChrome.checked = !!s.chrome || needsChrome(s.url);
  takeover.showModal();
}

function acceptControl() {
  const prev = proposal;
  const url = httpUrl(takeoverUrl.value);
  if (!url) {
    takeoverUrl.setCustomValidity('Enter an HTTP or HTTPS address without a username or password.');
    takeoverUrl.reportValidity();
    return;
  }
  if (!prev?.tabShare || !canEdit() || session.browser?.tabShare !== prev.tabShare) return;
  const useChrome = takeoverChrome.checked || needsChrome(url.href);
  const target = url.href === prev.url ? prev : { url: url.href };
  takeover.close();
  proposal = null;
  const prepare = () => {
    if (!open || !canEdit() || session.browser?.tabShare !== prev.tabShare || amDriver()) return;
    preparing = prev.tabShare;
    inBoard.visit(target.url, target);
    void sharePanel(prev.tabShare);
  };
  if (useChrome) setup.connect(prepare);
  else prepare();
}

async function sharePanel(replace?: string) {
  if (starting || !open || !canEdit() || account.browserRelay) return;
  const generation = ++captureGeneration;
  const current = () => generation === captureGeneration && open && session.browser?.tabShare === replace && canEdit();
  starting = true;
  render();
  let stream: MediaStream | undefined;
  try {
    // The picker requires a click. Prepare our page under the outgoing stream until the replacement is accepted.
    stream = await inBoard.capture();
    if (!stream || !current()) return;
    if (!await inBoard.ready() || !current()) return;
    const owned = stream;
    stream = undefined;
    const accepted = await tabShare.publish(owned, () => queueMicrotask(render), { ...inBoard.snapshot, replace });
    if (accepted) pageChanged();
    else if (current()) toast('Couldn’t share this page. Please try again.');
  } catch (error) {
    if (!['NotAllowedError', 'AbortError'].includes((error as Error).name)) toast((error as Error).message);
  } finally {
    stream?.getTracks().forEach(track => track.stop());
    if (generation === captureGeneration) {
      if (replace && !amDriver() && preparing === replace) inBoard.clear();
      preparing = undefined;
      starting = false;
      render();
    }
  }
}

function configureChrome() {
  if (!canEdit() || (session.browser && !amDriver())) return;
  if (inBoard.connected) {
    preferBuiltIn = true;
    forgetResume();
    inBoard.clear();
    render();
    return;
  }
  const url = inBoard.url;
  setup.offerDownload();
  setup.connect(() => {
    preferBuiltIn = false;
    if (url) inBoard.visit(url);
    else address.focus();
  });
}

function render() {
  const s = session.browser;
  const driving = amDriver();
  const d = driver();
  const edit = canEdit();
  document.getElementById('browse-btn')?.classList.toggle('on', !!s);

  tabShare.sync(open && !rest.paused);
  const relay = account.browserRelay;
  const watching = !!s && !driving;
  const manual = !!s?.tabShare && driving && !tabShare.isPublishing();
  const mayDrive = edit && !watching && !manual;
  const dest = relay || watching ? s?.url ?? '' : inBoard.url;
  pill.hidden = !(s && !open);
  if (!pill.hidden) {
    pill.innerHTML = `${icon('globe', 16)}<span></span><b>Watch</b>`;
    pill.querySelector('span')!.textContent = relay ? hostOf(s!.url) : `Live browser · ${d?.name ?? 'Teammate'}`;
  }
  if (!open) return;

  start.hidden = !rest.paused && (!!dest || !!s?.tabShare);
  const live = tabShare.isPublishing() && driving && !!s?.tabShare;
  submit.textContent = shareDefault.checked && !live ? 'Open live' : 'Open';
  submit.disabled = starting;
  if (!relay) loadingBar.hidden = !(inBoard.loading || starting);
  shareDefault.parentElement!.hidden = live || starting || !!session.browser;
  el.classList.toggle('live', live || !!s?.tabShare);
  shield.hidden = !relay || !watching;
  submit.hidden = relay || !mayDrive;
  btn('tab').hidden = !relay;
  if (!relay && mayDrive && dest && !tabShare.isPublishing()) btn('share-tab').hidden = true;
  if (tabShare.isPublishing()) btn('share-tab').textContent = 'Stop sharing';
  btn('live').hidden = relay || !mayDrive || !dest || tabShare.isPublishing() || (!inBoard.connected && needsChrome(dest));
  btn('live').disabled = starting;
  btn('live').textContent = starting ? 'Starting…' : 'Share live';
  btn('live').title = inBoard.connected ? 'Share this browser with everyone on the board' : 'Choose this Brainboard tab to share only the browser panel';
  options.hidden = relay || !mayDrive;
  gallery.hidden = !inBoard.connected;
  gallery.disabled = starting;
  q('[data-manage]').hidden = !setup.paired;
  chrome.hidden = !start.hidden && !inBoard.connected;
  chrome.disabled = starting || (inBoard.connected && tabShare.isPublishing());
  chrome.textContent = inBoard.connected ? 'Disconnect' : 'Full browser';
  if (starting) mode.textContent = 'Preparing your live page…';
  else if (live) mode.textContent = 'Live · sharing this page and address from your device';
  else mode.textContent = inBoard.connected ? 'Full browser · Private'
    : dest ? 'Page blocked? Try Full browser.' : 'Pages load on your device.';
  quick.hidden = relay || !mayDrive || rest.paused;
  connect.hidden = inBoard.connected;
  connect.disabled = starting;
  start.querySelector('b')!.textContent = rest.paused ? 'Browser asleep' : watching ? 'Waiting for a live page' : 'Browse together';
  start.querySelector('p')!.textContent = rest.paused ? 'Return to the board to resume privately.' : relay ? 'Enter a website or search to browse with the board.'
    : watching ? 'An editor can take control and share a page.'
    : inBoard.connected ? 'Enter a site or search above. Use the picture button for Google Images.'
      : prefersChrome() ? 'Brainboard Browser is paired. Enter a website or search above.'
      : 'Enter a site or search Wikipedia above. For Google and sites that block embedding, choose Full browser.';
  btn('back').disabled = !mayDrive || !(relay ? s?.back : inBoard.back);
  btn('fwd').disabled = !mayDrive || !(relay ? s?.fwd : inBoard.fwd);
  btn('reload').disabled = !mayDrive || !dest;
  if (watching || document.activeElement !== address) address.value = dest;
  address.readOnly = !mayDrive;
  address.title = relay ? pageTitle : inBoard.title;
  address.placeholder = watching && !relay ? 'Live browser' :
    relay || prefersChrome() ? 'Search or type an address' : 'Search Wikipedia or type an address';
  who.hidden = !watching;
  if (watching) {
    who.innerHTML = d ? '<i></i><span></span>' : '<span></span>';
    who.querySelector('span')!.textContent = d ? `${d.name} is driving` : 'Nobody is driving';
    if (d) who.querySelector<HTMLElement>('i')!.style.setProperty('--c', d.color);
  }
  const imageLabel = relay || prefersChrome() ? 'Search Google Images' : 'Search Openverse images';
  btn('images').setAttribute('aria-label', imageLabel);
  btn('images').dataset.tip = imageLabel;
  btn('images').disabled = !mayDrive;
  btn('tab').disabled = !s;
  btn('pin').disabled = full;
  const pinLabel = pin ? 'Unpin browser from board' : 'Pin browser to board';
  btn('pin').dataset.tip = pinLabel;
  btn('pin').setAttribute('aria-label', pinLabel);
  btn('pin').setAttribute('aria-pressed', String(!!pin));
  btn('pin').classList.toggle('on', !!pin);
  btn('take').hidden = !s || driving || !edit;
  btn('take').disabled = starting;
  btn('take').textContent = starting && watching ? 'Connecting…' : 'Take control';

  const fullBtn = btn('full');
  fullBtn.innerHTML = icon(full ? 'shrink' : 'fit', 17);
  fullBtn.dataset.tip = full ? 'Exit full screen · Esc' : 'Full screen · only for you';
  fullBtn.setAttribute('aria-label', full ? 'Exit full screen' : 'Full screen');
  const closeBtn = btn('close');
  const ends = !!s && (driving || (edit && !s.driver));
  closeBtn.innerHTML = icon('close', 17);
  closeBtn.dataset.tip = !s ? 'Close' : ends ? 'Close for everyone' : 'Hide · only for you';
  closeBtn.setAttribute('aria-label', closeBtn.dataset.tip);
}

async function go(text: string) {
  const query = text.trim();
  if (!query) return;
  if (!canEdit()) return toast('Only people who can edit can browse here');
  if (session.browser && !amDriver()) return toast('Take control to browse here');
  const search = account.browserRelay || account.browserSearch !== DEFAULT_BROWSER_SEARCH ? account.browserSearch
    : prefersChrome() ? 'https://www.google.com/search?q=%s' : 'https://en.wikipedia.org/w/index.php?search=%s';
  const url = browseAddress(query, search);
  if (!url) return toast('Enter a web address or search terms');
  if (!account.browserRelay) {
    if (session.browser?.tabShare && !tabShare.isPublishing()) return toast('Stop sharing the other tab to browse here.');
    if (starting) return;
    const loadPage = () => {
      if (!open || !canEdit() || (session.browser && !amDriver())) return;
      inBoard.visit(url);
      if (shareDefault.checked && !session.browser?.tabShare) void sharePanel();
    };
    if (!inBoard.connected && (needsChrome(url) || (prefersChrome() && !url.startsWith(imageSearch)))) {
      setup.connect(loadPage);
    } else loadPage();
    return;
  }
  const board = await ensureBoard();
  if (!board) return toast('Couldn’t share the address with the board');
  if (!(await ensureScreenName('browse'))) return;
  if (board !== session.boardId || !canEdit() || (session.browser && !amDriver())) return;
  browserDo({ a: 'nav', q: url, w: stage.clientWidth, h: stage.clientHeight });
}

/** Open the browser (the toolbar button and `:browse`). With text, go straight to that address or search. */
export async function openBrowser(text = '') {
  if (session.scratch) return toast('Save your scratch board to browse together.');
  if (!account.browser) return toast('The shared browser is switched off on this server');
  if (!session.browser && !canEdit()) return toast('Only people who can edit can open the browser');
  if (!open) shareDefault.checked = (shareChoice ?? (session.peers.size > 0 || session.collaborative)) && !session.browser;
  show();
  sync();
  if (pin && !full) {
    const r = el.getBoundingClientRect();
    if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight)
      goToView({ x: pin.x, y: pin.y, w: pin.w / pin.zoom, h: pin.h / pin.zoom }, pin.zoom);
  }
  if (text.trim()) await go(text);
  else if (!session.browser || amDriver()) { address.focus(); address.select(); }
}

function close() {
  const s = session.browser;
  if (s && (amDriver() || (canEdit() && !s.driver))) {
    closedByMe = true;
    return browserDo({ a: 'close' });
  }
  // Someone else's page: put it away just for me. The pill brings it back.
  hide();
  render();
}

function setFull(on: boolean) {
  full = on;
  layout();
  render();
}

// ---------------------------------------------------------------- keeping up with the board

let prev: BrowserState | null = null;
let closedByMe = false;

function sync() {
  const s = session.browser;
  const was = prev;
  prev = s ? { ...s } : null;
  if (!s) {
    if (was) {
      lastScroll = undefined;
      if (!account.browserRelay && !closedByMe && was.driver === me()) {
        shareChoice = shareDefault.checked = false;
        render();
        return;
      }
      if (open && !closedByMe) toast('The browser was closed');
      closedByMe = false;
      hide();
    }
    render();
    return;
  }
  const switched = !!was && was.tabShare !== s.tabShare;
  if (!account.browserRelay && !amDriver() && (!was || switched || was.driver !== s.driver)) {
    cancelPreparation();
    sleeping = undefined;
    forgetResume();
    inBoard.clear();
  }
  if (switched && amDriver()) shareDefault.checked = false;
  const fresh = !was || was.key !== s.key || (switched && !!s.tabShare);
  if (fresh) {
    lastScroll = s.scroll;
    if (!amDriver()) {
      if (!open) toast(`${driver()?.name ?? 'Someone'} is sharing a browser`);
      show();
      fitToDriver();
    }
    show();
  } else if (!amDriver() && (was.w !== s.w || was.h !== s.h)) fitToDriver();
  if (account.browserRelay && open && loaded !== loadId(s)) {
    lastScroll = s.scroll;
    load(s);
  }
  if (!fresh && was.driver !== s.driver) {
    toast(amDriver() ? 'You’re driving the browser now' : s.driver ? `${driver()?.name ?? 'Someone'} is driving the browser now` : 'Nobody is driving the browser. Take control to carry on');
    if (!amDriver() && open) fitToDriver();
  }
  layout();
  render();
  sendRole();
}

// ---------------------------------------------------------------- moving and resizing (only ever your own view)

function dragging(e: PointerEvent, handle: HTMLElement, move: (dx: number, dy: number, from: Geo, next: Geo) => void) {
  if (full || e.button !== 0) return;
  e.preventDefault();
  const anchor = pin && { ...pin };
  const from = anchor ? { x: anchor.x * anchor.zoom, y: anchor.y * anchor.zoom, w: anchor.w, h: anchor.h } : { ...geo };
  const x0 = e.clientX, y0 = e.clientY;
  handle.setPointerCapture(e.pointerId);
  el.classList.add('moving'); // the page must not swallow the pointer on its way past
  const onMove = (m: PointerEvent) => {
    const scale = anchor ? S.cam.z / anchor.zoom : 1;
    const next = { ...from };
    move((m.clientX - x0) / scale, (m.clientY - y0) / scale, from, next);
    if (anchor) pin = { ...next, x: next.x / anchor.zoom, y: next.y / anchor.zoom, zoom: anchor.zoom };
    else geo = next;
    layout();
  };
  const end = () => {
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    el.classList.remove('moving');
    if (pin) savePin(); else saveGeo();
  };
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

export function initBrowse() {
  document.body.append(el, pill, takeover);
  chrome.addEventListener('click', configureChrome);
  connect.addEventListener('click', configureChrome);
  q('[data-pictures]').addEventListener('click', searchGallery);
  gallery.addEventListener('click', searchGallery);
  shareDefault.addEventListener('change', () => { shareChoice = shareDefault.checked; render(); });
  takeoverUrl.addEventListener('input', () => takeoverUrl.setCustomValidity(''));
  takeover.addEventListener('keydown', e => e.stopPropagation());
  takeover.querySelector('form')!.addEventListener('submit', e => { e.preventDefault(); acceptControl(); });
  takeover.querySelector('[type=button]')!.addEventListener('click', cancelPreparation);
  takeover.addEventListener('cancel', cancelPreparation);
  document.addEventListener('focusin', syncFrameFocus);
  window.addEventListener('focus', syncFrameFocus);
  window.addEventListener('blur', () => setTimeout(syncFrameFocus, 0));
  el.addEventListener('pointerdown', e => {
    if (e.button === 0 && !(e.target as Element).closest('button, input, a, canvas, iframe')) el.focus({ preventScroll: true });
  }, true);
  el.addEventListener('keydown', e => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    const key = e.key.toLowerCase();
    if (key === 'r' && !address.readOnly) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) navigateHistory('reload');
    } else if (key === 'c' || key === 'v' || key === 'x') {
      e.stopPropagation(); // Keep native clipboard behavior inside the browser.
    }
  });
  for (const type of ['copy', 'cut', 'paste']) el.addEventListener(type, e => e.stopPropagation());
  const launch = document.getElementById('browse-btn');
  launch?.insertAdjacentHTML('afterbegin', icon('globe', 18));
  if (launch) launch.hidden = !account.browser;
  events.addEventListener('account', () => { if (launch) launch.hidden = !account.browser; });
  launch?.addEventListener('click', () => {
    if (open && !session.browser && !pin) hide();
    else void openBrowser();
  });
  pill.addEventListener('click', () => void openBrowser());

  bar.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-bw]');
    switch (b?.dataset.bw) {
      case 'back': case 'fwd': case 'reload': navigateHistory(b.dataset.bw); break;
      case 'take': requestControl(); break;
      case 'live': void sharePanel(); break;
      case 'pin': togglePin(); break;
      case 'images': searchImages(); break;
      case 'tab': openPageTab(); break;
      case 'full': setFull(!full); break;
      case 'close': close(); break;
    }
  });
  q<HTMLFormElement>('.bw-address').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = address.value;
    el.focus({ preventScroll: true });
    void go(text);
  });
  address.addEventListener('focus', () => { if (!address.readOnly) address.select(); });
  address.addEventListener('blur', e => { if (e.relatedTarget !== btn('images') && e.relatedTarget !== submit && e.relatedTarget !== gallery) render(); });
  address.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    el.focus({ preventScroll: true });
  });
  shield.addEventListener('click', () => {
    const d = driver();
    toast(d ? `${d.name} is driving${canEdit() ? '. Take control to browse yourself' : ''}` : 'Nobody is driving the browser');
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open && full && !e.defaultPrevented) setFull(false);
  });

  bar.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('button, form')) return;
    dragging(e, bar, (dx, dy, from, next) => { next.x = from.x + dx; next.y = from.y + dy; });
  });
  bar.addEventListener('dblclick', (e) => { if (!(e.target as Element).closest('button, form')) setFull(!full); });
  for (const grip of el.querySelectorAll<HTMLElement>('.bw-grip')) {
    const g = grip.dataset.grip!;
    grip.addEventListener('pointerdown', (e) => dragging(e, grip, (dx, dy, from, next) => {
      if (g.includes('e')) next.w = Math.max(MIN_W, from.w + dx);
      if (g.includes('s')) next.h = Math.max(MIN_H, from.h + dy);
      if (g.includes('w')) {
        next.w = Math.max(MIN_W, from.w - dx);
        next.x = from.x + from.w - next.w;
      }
    }));
  }
  new ResizeObserver(layout).observe(stage);
  window.addEventListener('resize', layout);

  const previousCameraHook = hooks.afterCamera;
  hooks.afterCamera = () => { previousCameraHook(); placePin(); };
  events.addEventListener('welcome', () => { restorePin(); layout(); render(); restoreBrowser(); });
  events.addEventListener('board-leaving', () => {
    const resume = sleeping ?? snapshotForSleep();
    hide();
    saveResume(resume);
    shareChoice = undefined;
    preferBuiltIn = false;
    pin = null;
    pinBoard = null;
    geo = loadGeo();
    prev = null;
    pill.hidden = true;
  });
  events.addEventListener('browser', sync);
  events.addEventListener('status', () => {
    if (session.status !== 'offline') return;
    if (preparing) inBoard.clear();
    cancelPreparation();
    render();
  });
  events.addEventListener('peers', () => { render(); sendRole(); });
  events.addEventListener('role', () => {
    if (!canEdit() && !account.browserRelay) { sleeping = undefined; forgetResume(); inBoard.clear(); cancelPreparation(); }
    render();
  });
  events.addEventListener('bev', (ev) => {
    const { n, e } = (ev as CustomEvent<{ n: number; e: BrowserEvent }>).detail;
    const s = session.browser;
    if (!s || n !== s.n) return;
    if (e.k === 'scroll') lastScroll = e;
    if (!amDriver() && frame && frame.dataset.hello === '1' && loaded === loadId(s)) tell(frame, { t: 'ev', e });
  });
}
