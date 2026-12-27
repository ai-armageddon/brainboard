// The boards screen: what's live now, what you opened recently, what was shared with you, and all your boards.
// Keep the public directory separate from personal boards and invitations.
import { initFriends, showFriends } from './friends';
import { avatarFace } from './avatar';
import { account, api, boardCallCount, events, session, type BoardMeta, type LivePerson, type PublicBoard, type SharedBoard } from './net';
import { navigateToBoard, openedAt } from './boards';
import { closePopovers, newBoard } from './ui';
import { icon } from './icons';
import { openScratch } from './scratch';
import { initArchives, showArchives } from './archives';
import { showRecentRows } from './menu';

const $ = (id: string) => document.getElementById(id)!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function ago(iso: string | number) {
  const s = (Date.now() - (typeof iso === 'number' ? iso : Date.parse(iso))) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

type Entry =
  | { kind: 'own'; b: BoardMeta; people: LivePerson[]; visited: number; seen: number }
  | { kind: 'shared'; b: SharedBoard; people: LivePerson[]; visited: number; seen: number };

let owned: BoardMeta[] = [];
let shared: SharedBoard[] = [];
let query = '';
let refreshTimer = 0;
let loading: Promise<void> | undefined;
let welcomeDismissed = false;

export function dismissWelcomeBoards() {
  if (welcomeDismissed) return;
  welcomeDismissed = true;
  $('welcome-boards').hidden = true;
}

/** Leave yourself out of "who's here" on the board you're on. */
function others(id: string, people: LivePerson[] = []) {
  if (id !== session.boardId || !session.you) return people;
  const i = people.findIndex((p) => p.name === session.you!.name && p.color === session.you!.color);
  return i < 0 ? people : people.filter((_, j) => j !== i);
}

function entries(mine = owned, invited = shared): Entry[] {
  const opened = openedAt();
  const ownIds = new Set(mine.map((b) => b.id));
  const boards = [
    ...mine.map((b) => ({ kind: 'own' as const, b })),
    ...invited.filter((b) => !ownIds.has(b.id)).map((b) => ({ kind: 'shared' as const, b })),
  ];
  return boards.map((entry) => {
    const visited = Math.max(opened[entry.b.id] ?? 0, entry.kind === 'shared' ? Date.parse(entry.b.lastHere ?? '') || 0 : 0);
    return { ...entry, people: others(entry.b.id, entry.b.people), visited, seen: Math.max(visited, Date.parse(entry.b.updated) || 0) };
  });
}

const matches = (e: Entry) => !query || e.b.name.toLowerCase().includes(query);

function faces(people: LivePerson[]) {
  if (!people.length) return '';
  const shown = people.slice(0, 4).map((p) => `<b style="--c:${esc(p.color)}" title="${esc(p.name)}">${avatarFace(p.name, p.picture)}</b>`).join('');
  return `<span class="hc-live"><span class="hc-faces">${shown}</span><i class="live-dot"></i>${people.length} here</span>`;
}

function boardCallBadge(board: BoardMeta | SharedBoard) {
  const count = boardCallCount(board);
  return count ? `<span class="board-call-count">${icon('headphones', 13)}${count} in call</span>` : '';
}

function card(e: Entry, previewTheme?: string) {
  const cur = e.b.id === session.boardId ? ' current' : '';
  const meta = e.kind === 'own'
    ? `${ago(e.b.updated)} · ${e.b.itemCount} item${e.b.itemCount === 1 ? '' : 's'}`
    : `${e.b.from ? `From ${esc(e.b.from)} · ` : ''}${e.b.role === 'editor' ? 'Can edit' : 'Can view'}`;
  return `<button class="home-card${cur}" data-id="${esc(e.b.id)}" data-kind="${e.kind}">
    ${previewTheme ? previewCanvas(e, previewTheme) : ''}
    <span class="hc-name">${esc(e.b.name)}</span>
    <span class="hc-meta">${meta}</span>
    ${boardCallBadge(e.b)}
    ${faces(e.people)}
    ${e.kind === 'shared' ? `<span class="hc-tag">${icon('users', 13)}Shared</span>` : ''}
    ${cur ? '<span class="hc-tag here">Open now</span>' : ''}
  </button>`;
}

function recentBoards(all: Entry[], limit?: number) {
  return [...all].sort((a, b) => b.visited - a.visited || b.seen - a.seen).slice(0, limit);
}

const otherBoard = (e: Entry) => e.b.id !== session.boardId;

/** History supplies only the order. The current visitor's board lists supply names and access. */
export async function switchChoices(signal: AbortSignal) {
  const [mine, invited] = await Promise.all([api.boards(signal), api.shared(signal)]);
  const other = entries(mine, invited).filter(otherBoard);
  return recentBoards(other).map((e, index) => {
    const b = e.b;
    const count = boardCallCount(b);
    const access = e.kind === 'own' ? `${b.itemCount} item${b.itemCount === 1 ? '' : 's'}`
      : `${e.b.from ? 'From ' + e.b.from : 'Shared'} · ${e.b.role === 'editor' ? 'Can edit' : 'Can view'}`;
    const activity = count ? ` · ${count} in call` : e.people.length ? ` · ${e.people.length} here` : '';
    return {
      name: b.name, detail: access + activity, symbol: e.kind === 'shared' ? 'users' : 'views',
      visit: {
        when: e.visited ? ago(e.visited) : `Updated ${ago(b.updated)}`,
        recent: !!e.visited, previous: index === 0 && !!e.visited && !session.scratch,
      },
      run: () => navigateToBoard(b.id, b.name, 'token' in b ? b.token : undefined),
    };
  });
}

function recentRows(recent: Entry[]) {
  return recent.map((e) => {
    const detail = e.kind === 'shared' ? `Shared · ${e.b.role === 'editor' ? 'Can edit' : 'Can view'}` : ago(e.visited || e.b.updated);
    const live = e.kind === 'own' ? e.b.live ?? 0 : e.people.length;
    return `<button class="board-row" data-id="${esc(e.b.id)}" data-kind="${e.kind}">
      ${icon(e.kind === 'shared' ? 'users' : 'views', 17)}
      <span class="board-row-name">${esc(e.b.name)}</span>
      <span class="board-row-meta">${boardCallBadge(e.b)}${live ? `<i class="live-dot"></i>${live} live · ` : ''}${detail}</span>
    </button>`;
  }).join('');
}

function previewCanvas(e: Entry, theme: string) {
  const query = new URLSearchParams({ theme, format: 'png', max: '360', bg: '0', rev: String(e.b.rev) });
  if (e.kind === 'shared') query.set('invite', e.b.token);
  const src = `/api/boards/${encodeURIComponent(e.b.id)}/export?${query}`;
  return `<span class="preview-canvas" aria-hidden="true">
    ${e.b.itemCount ? `<img src="${esc(src)}" alt="" decoding="async" loading="lazy" draggable="false">` : '<span>Empty board</span>'}
  </span>`;
}

function previewCard(e: Entry, theme: string) {
  const names = e.kind === 'own' ? e.b.sharedWith ?? [] : e.b.from ? [e.b.from] : [];
  const people = [...new Set([...e.people.map(p => p.name), ...names])];
  const shared = e.kind === 'shared' || !!e.b.sharedWith || !!people.length;
  const sharing = e.kind === 'shared' && e.b.from ? `From ${e.b.from}`
    : people.length ? `With ${people.join(', ')}` : 'Shared link';
  const badges = people.slice(0, 3).map(name => {
    const person = e.people.find(p => p.name === name);
    return `<b title="${esc(name)}" style="--c:${esc(person?.color || '#657690')}">${avatarFace(name, person?.picture)}</b>`;
  }).join('');
  return `<button class="preview-card" data-id="${esc(e.b.id)}" data-kind="${e.kind}">
    ${previewCanvas(e, theme)}
    <span class="preview-caption">
      <strong title="${esc(e.b.name)}">${esc(e.b.name)}</strong>
      <small title="${esc(shared ? sharing : '')}">
        ${shared ? badges ? `<span class="hc-faces" aria-hidden="true">${badges}</span>` : icon('users', 13) : ''}
        <span>${shared ? esc(sharing) : ago(e.visited || e.b.updated)}</span>
      </small>
    </span>
  </button>`;
}

export function renderRecentBoards() {
  const recent = recentBoards(entries().filter(otherBoard), 3);
  if (!session.invite && !loading && !$('menu').hidden) showRecentRows(recentRows(recent));
  const welcome = $('welcome-boards');
  welcome.hidden = welcomeDismissed || session.scratch || !session.draft || !recent.length;
  if (!welcome.hidden) {
    const theme = getComputedStyle(document.documentElement).colorScheme;
    welcome.querySelector('.preview-grid')!.innerHTML = recent.map(e => previewCard(e, theme)).join('');
  }
}

function render() {
  const body = $('home').querySelector<HTMLElement>('.home-body')!;
  const all = entries();
  const live = all.filter((e) => (e.people.length || boardCallCount(e.b)) && matches(e)).sort((a, b) => b.people.length - a.people.length);
  const recent = recentBoards(all.filter(matches), 6);
  const sharedE = all.filter((e) => e.kind === 'shared' && matches(e)).sort((a, b) => b.seen - a.seen);
  const mine = all.filter((e): e is Extract<Entry, { kind: 'own' }> => e.kind === 'own' && matches(e))
    .sort((a, b) => Date.parse(b.b.updated) - Date.parse(a.b.updated));
  const signedOut = !account.user && !session.invite;
  const section = (title: string, count: number | null, inner: string, cls = '') =>
    `<section class="${cls}"><h3>${title}${count !== null ? ` <span class="count">${count}</span>` : ''}</h3>${inner}</section>`;

  const theme = getComputedStyle(document.documentElement).colorScheme;
  const sections = body.querySelector<HTMLElement>('.home-sections')!;
  const markup = [
    live.length ? section(`<i class="live-dot"></i>Live now`, live.length, `<div class="home-grid">${live.map(e => card(e)).join('')}</div>`, 'home-live') : '',
    recent.length && !query ? section('Recent', null, `<div class="home-grid">${recent.map(e => card(e, theme)).join('')}</div>`, 'home-recent') : '',
    section('Shared with you', sharedE.length, sharedE.length
      ? `<div class="home-grid">${sharedE.map(e => card(e)).join('')}</div>`
      : `<p class="muted small">${query ? 'No shared boards match.' : `Nothing shared with you yet. Boards show up here when you open someone’s invite link, or when they invite your account’s email.${signedOut ? ' Sign in so they follow you to your other devices.' : ''}`}</p>`),
    section('All your boards', mine.length, mine.length
      ? `<div class="home-list">${mine.map((e) => `
          <button class="home-row${e.b.id === session.boardId ? ' current' : ''}" data-id="${esc(e.b.id)}" data-kind="own">
            <span class="hr-name">${esc(e.b.name)}</span>
            ${boardCallBadge(e.b)}
            ${e.people.length ? `<span class="hr-live"><i class="live-dot"></i>${e.people.length} here</span>` : ''}
            <span class="hr-meta">${e.b.itemCount} item${e.b.itemCount === 1 ? '' : 's'} · ${ago(e.b.updated)}</span>
          </button>`).join('')}</div>`
      : `<p class="muted small">${query ? 'No boards match.' : 'No saved boards yet. Regular boards appear here after your first edit.'}</p>`),
  ].join('');
  // Polling with no visible changes should leave thumbnails and keyboard focus in place.
  if (markup === previousSections) return;
  previousSections = markup;
  sections.innerHTML = markup;
}

let previousSections = '';

export function loadBoards(initialOwned?: BoardMeta[]) {
  if (loading) return loading;
  const request = Promise.all([
    initialOwned ?? api.boards().catch(() => owned),
    api.shared().catch(() => shared),
  ]).then(([mine, invited]) => {
    if (loading !== request) return;
    loading = undefined;
    owned = mine;
    shared = invited;
    if (!$('home').hidden) render();
    renderRecentBoards();
  });
  loading = request;
  return request;
}

/** An older in-flight refresh must not put an archived board back into the menu. */
export function boardsChanged(removedId?: string) {
  if (removedId) {
    owned = owned.filter(b => b.id !== removedId);
    shared = shared.filter(b => b.id !== removedId);
    if (session.draft) welcomeDismissed = false;
  }
  loading = undefined;
  void loadBoards();
}

function go(id: string, kind: string) {
  closeHome();
  const board = (kind === 'shared' ? shared : owned).find(b => b.id === id);
  if (board) navigateToBoard(board.id, board.name, 'token' in board ? board.token : undefined);
}

let directory: AbortController | undefined;

function showPublicBoards() {
  const panel = $('public-boards-body');
  const search = panel.querySelector<HTMLInputElement>('input')!;
  const feedback = panel.querySelector<HTMLElement>('[role=status]')!;
  const list = panel.querySelector<HTMLElement>('.home-list')!;
  directory = new AbortController();
  const { signal } = directory;
  let boards: PublicBoard[] = [];
  let previous = '';
  let loading = false;
  search.value = '';
  list.replaceChildren();
  feedback.textContent = 'Loading public boards…';

  function display() {
    const query = search.value.trim().toLowerCase();
    const visible = boards.filter(b => b.name.toLowerCase().includes(query));
    feedback.textContent = visible.length ? '' : query ? 'No matching public boards.' : 'No boards have been listed yet.';
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.board : undefined;
    list.innerHTML = visible.map(b => `
      <button class="home-row${b.id === session.boardId ? ' current' : ''}" data-board="${esc(b.id)}">
        <span class="hr-name">${esc(b.name)}</span>
        <span class="hr-meta">${b.mine ? 'Your board' : 'View only'}</span>
        <span class="hr-live">${b.live ? '<i class="live-dot"></i>' : ''}${b.live} here</span>
        ${icon('chevronRight', 16)}
      </button>`).join('');
    if (focused) (list.querySelector<HTMLElement>(`[data-board="${CSS.escape(focused)}"]`) ?? search).focus({ preventScroll: true });
  }
  async function refresh() {
    if (loading || document.hidden || signal.aborted) return;
    loading = true;
    try {
      const next = await api.publicBoards(AbortSignal.any([signal, AbortSignal.timeout(10000)]));
      if (signal.aborted) return;
      const snapshot = JSON.stringify(next);
      if (snapshot !== previous) {
        previous = snapshot;
        boards = next;
        display();
      }
    } catch {
      if (!signal.aborted) {
        feedback.textContent = 'Couldn’t refresh public boards. Retrying…';
        list.replaceChildren();
        boards = [];
        previous = '';
      }
    } finally { loading = false; }
  }
  list.addEventListener('click', e => {
    const id = (e.target as Element).closest<HTMLElement>('[data-board]')?.dataset.board;
    const b = boards.find(row => row.id === id);
    if (!b) return;
    closeHome();
    navigateToBoard(b.id, b.name, b.mine ? undefined : b.token);
  }, { signal });
  search.addEventListener('input', display, { signal });
  search.addEventListener('keydown', e => {
    if (e.key === 'Enter') list.querySelector('button')?.click();
  }, { signal });
  document.addEventListener('visibilitychange', refresh, { signal });
  if (!matchMedia('(pointer: coarse)').matches) search.focus();
  void refresh();
  refreshTimer = window.setInterval(refresh, 3000);
}

export function openHome(page: 'boards' | 'friends' | 'archives' | 'public-boards' = 'boards') {
  if (page === 'archives' && session.invite) return;
  closePopovers();
  const el = $('home');
  el.hidden = false;
  clearInterval(refreshTimer);
  directory?.abort();
  el.querySelector<HTMLElement>('.home-body')!.hidden = page !== 'boards';
  $('public-boards-body').hidden = page !== 'public-boards';
  $('friends-body').hidden = page !== 'friends';
  $('archives-body').hidden = page !== 'archives';
  $('home-title').textContent = { boards: 'Boards', friends: 'Friends', archives: 'Archives', 'public-boards': 'Public boards' }[page];
  for (const tab of el.querySelectorAll<HTMLElement>('[data-page]')) {
    tab.setAttribute('aria-current', tab.dataset.page === page ? 'page' : 'false');
  }
  if (page === 'friends') return showFriends();
  if (page === 'public-boards') return showPublicBoards();
  if (page === 'archives') return void showArchives();
  query = '';
  const input = el.querySelector<HTMLInputElement>('.home-search')!;
  input.value = '';
  render();
  void loadBoards();
  if (!matchMedia('(pointer: coarse)').matches) input.focus();
  clearInterval(refreshTimer);
  refreshTimer = window.setInterval(() => { if (el.hidden) clearInterval(refreshTimer); else void loadBoards(); }, 15_000);
}

export function closeHome() {
  $('home').hidden = true;
  clearInterval(refreshTimer);
  directory?.abort();
}

export function initHome() {
  const el = $('home');
  initFriends();
  initArchives();
  $('public-boards-body').innerHTML = `
    <div class="home-top"><input class="home-search" type="search" placeholder="Find a public board" aria-label="Find a public board" /></div>
    <div class="home-sections">
      <p class="muted small" role="status"></p>
      <div class="home-list"></div>
    </div>
    <p class="muted small">Anyone can view these boards. To list yours, sign in and choose <b>Share → List in Public boards</b>.</p>`;
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (document.documentElement.dataset.theme) return;
    if (!$('welcome-boards').hidden) renderRecentBoards();
    if (!el.hidden) render();
  });
  events.addEventListener('peers', () => {
    if (!el.hidden) render();
    if (!$('menu').hidden) renderRecentBoards();
  });
  events.addEventListener('status', () => { if (!session.draft) dismissWelcomeBoards(); });
  for (const container of [$('welcome-boards'), el]) {
    container.addEventListener('load', e => {
      if (e.target instanceof HTMLImageElement && e.target.closest('.preview-canvas')) {
        e.target.classList.add('preview-ready');
      }
    }, true);
    container.addEventListener('error', (e) => {
      if (e.target instanceof HTMLImageElement && e.target.closest('.preview-canvas')) {
        e.target.replaceWith('Preview unavailable');
      }
    }, true);
  }
  for (const list of [$('board-list'), $('welcome-boards')]) {
    list.addEventListener('click', (e) => {
      const button = (e.target as Element).closest<HTMLElement>('button');
      if (button?.dataset.action === 'home') return openHome();
      if (!button?.dataset.id) return;
      closePopovers();
      go(button.dataset.id, button.dataset.kind!);
    });
  }
  el.querySelector('.home-body')!.innerHTML = `
    <div class="home-top">
      <input class="home-search" type="search" placeholder="Search boards" aria-label="Search boards" />
      <button type="button" class="home-scratch" title="Open a temporary board in a new tab">Scratch board ↗</button>
      ${session.invite ? '' : `<button class="primary home-new">${icon('plus', 16)} New board</button>`}
    </div>
    <div class="home-sections"></div>`;
  el.addEventListener('keydown', e => {
    if (e.key !== 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
  });
  el.addEventListener('click', (e) => {
    const t = e.target as Element;
    if (t === el || t.closest('.close')) return closeHome();
    const tab = t.closest<HTMLElement>('[data-page]');
    if (tab) return openHome(tab.dataset.page === 'friends' || tab.dataset.page === 'archives' || tab.dataset.page === 'public-boards' ? tab.dataset.page : 'boards');
    if (t.closest('#friends-body, #archives-body, #public-boards-body')) return;
    if (t.closest('.home-scratch')) { closeHome(); openScratch(); return; }
    if (t.closest('.home-new')) { closeHome(); void newBoard(); return; }
    const b = t.closest<HTMLElement>('[data-id]');
    if (b) go(b.dataset.id!, b.dataset.kind!);
  });
  el.querySelector<HTMLInputElement>('.home-search')!.addEventListener('input', (e) => {
    query = (e.target as HTMLInputElement).value.trim().toLowerCase();
    render();
  });
  el.querySelector<HTMLInputElement>('.home-search')!.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    // Enter opens the first match.
    const first = el.querySelector<HTMLElement>('.home-sections [data-id]');
    if (first) go(first.dataset.id!, first.dataset.kind!);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.hidden && !document.querySelector('.auth-backdrop')) { e.preventDefault(); closeHome(); return; }
    // ⌥B: boards
    if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyB') {
      const typing = (e.target as HTMLElement).closest?.('input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]');
      if (typing && el.hidden) return;
      e.preventDefault();
      if (el.hidden) openHome(); else closeHome();
    }
  });
}
