// Friends live in the boards dialog so you can return to the canvas without leaving the board.
import { openAuth } from './account';
import { avatarFace } from './avatar';
import { navigateToBoard } from './boards';
import { account, api, events } from './net';
import type { FriendProfile } from './protocol';
import { closeHome } from './home';

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const panel = () => document.getElementById('friends-body')!;
let inviter: string | null = null;
let revision = 0;
let query = '';
let selected: FriendProfile | null = null;

export function setInviter(id: string | null) {
  inviter = id;
  document.getElementById('inviter-nav')!.hidden = !id || account.user?.id === id;
}

const button = (action: string, label: string) => `<button type="button" class="link-btn" data-friend-action="${action}">${label}</button>`;

function row(p: FriendProfile) {
  let actions = '';
  switch (p.status) {
    case 'none': actions = button('POST', 'Add friend'); break;
    case 'incoming': actions = button('PATCH', 'Accept') + button('DELETE', 'Decline'); break;
    case 'outgoing': actions = '<small>Request sent</small>' + button('DELETE', 'Cancel'); break;
    case 'friends': actions = button('boards', 'View boards'); break;
  }
  return `<div class="friend-row" data-person="${esc(p.id)}">
    <span class="avatar" aria-hidden="true">${avatarFace(p.name, p.picture)}</span>
    <span class="friend-name"><b>${esc(p.name)}</b><small>${esc(p.id)}</small></span>
    <span class="friend-actions">${actions}</span></div>`;
}

const section = (title: string, content: string) => `<section><h3>${esc(title)}</h3>${content}</section>`;
function visible() { return !panel().hidden && !document.getElementById('home')!.hidden; }

async function refresh() {
  const current = ++revision;
  const target = panel().querySelector<HTMLElement>('.friends-results')!;
  const form = panel().querySelector<HTMLFormElement>('form')!;
  form.hidden = !account.user || !!selected;
  try {
    let html: string;
    if (!account.user) {
      html = '<p>Sign in to find people and see your friend requests.</p>' + button('signin', 'Sign in or create an account');
    } else if (selected) {
      const person = selected;
      const boards = await api.friendBoards(person.id);
      const cards = (shared: boolean) => boards.filter(b => b.shared === shared).map(b =>
        `<button class="home-card" data-board="${esc(b.id)}" data-token="${esc(b.token)}">
          <span class="hc-name">${esc(b.name)}</span><span class="hc-meta">${b.role === 'editor' ? 'Can edit' : 'Can view'}</span>
          <span class="hc-live">${b.live ? '<i class="live-dot"></i>' : ''}${b.live} here</span></button>`).join('');
      const shared = cards(true), published = cards(false);
      html = `<div class="friend-profile" data-person="${esc(person.id)}">${button('back', '← Friends')}
        <h3>${esc(person.name)}</h3>${button('DELETE', 'Remove friend')}</div>` +
        section('Shared with you', shared ? `<div class="home-grid">${shared}</div>` : '<p class="muted small">No shared boards.</p>') +
        section('Public boards', published ? `<div class="home-grid">${published}</div>` : '<p class="muted small">No public boards.</p>');
    } else if (query) {
      const matches = await api.findFriends(query);
      html = section('Search results', matches.map(row).join('') || '<p class="muted small">No matching accounts.</p>') + button('clear', 'Back to friends');
    } else {
      const [people, owner] = await Promise.all([api.friends(),
        inviter && inviter !== account.user.id ? api.friend(inviter) : null]);
      const group = (title: string, status: FriendProfile['status'], empty = '') => {
        const rows = people.filter(p => p.status === status && (p.id !== owner?.id || status === 'friends')).map(row).join('');
        return rows || empty ? section(title, rows || empty) : '';
      };
      html = (owner && owner.status !== 'friends' ? section('Invited you to this board', row(owner)) : '') +
        group('Friend requests', 'incoming') + group('Sent requests', 'outgoing') +
        group('Your friends', 'friends', '<p class="muted small">Find someone by screen name to add your first friend.</p>') +
        `<small class="muted">Your account ID · ${esc(account.user.id)}</small>`;
    }
    if (current === revision && visible()) target.innerHTML = html;
  } catch (err) {
    if (current === revision && visible()) {
      target.textContent = (err as Error).message + ' ';
      target.insertAdjacentHTML('beforeend', button('back', 'Back to friends'));
    }
  }
}

export function showFriends() {
  selected = null;
  query = '';
  const input = panel().querySelector<HTMLInputElement>('input')!;
  input.value = '';
  panel().querySelector('.friends-results')!.textContent = 'Loading…';
  void refresh();
  if (account.user) input.focus();
}

export function initFriends() {
  panel().innerHTML = `<form class="home-top">
    <input class="home-search" type="search" maxlength="40" required aria-label="Find people" placeholder="Screen name or account ID">
    <button class="primary home-new">Search</button></form>
    <div class="home-sections friends-results" aria-live="polite"></div>`;
  const input = panel().querySelector<HTMLInputElement>('input')!;
  panel().querySelector('form')!.addEventListener('submit', e => {
    e.preventDefault();
    query = input.value.trim();
    void refresh();
  });
  input.addEventListener('input', () => { if (!input.value && query) { query = ''; void refresh(); } });
  panel().addEventListener('click', async e => {
    const el = (e.target as Element).closest<HTMLButtonElement>('button');
    if (!el) return;
    if (el.dataset.board) {
      closeHome();
      return navigateToBoard(el.dataset.board, el.querySelector('.hc-name')!.textContent!, el.dataset.token);
    }
    const action = el.dataset.friendAction;
    if (!action) return;
    if (action === 'signin') return openAuth('signin');
    if (action === 'back' || action === 'clear') return showFriends();
    const id = el.closest<HTMLElement>('[data-person]')!.dataset.person!;
    el.disabled = true;
    const current = revision;
    try {
      if (action === 'boards') {
        const person = await api.friend(id);
        if (current !== revision || !visible()) return;
        selected = person;
      } else {
        await api.friend(id, action);
        if (current !== revision || !visible()) return;
        if (action === 'DELETE') selected = null;
      }
      await refresh();
    } catch (err) {
      if (current === revision && visible()) panel().querySelector('.friends-results')!.prepend((err as Error).message + ' ');
    } finally { el.disabled = false; }
  });
  events.addEventListener('account', () => { setInviter(inviter); if (visible()) showFriends(); });
  window.addEventListener('focus', () => { if (visible()) void refresh(); });
}
