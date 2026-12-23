// Collaboration UI: people, live cursors, follow & present, sharing and roles.
import { isCameraTool } from './types';
import { avatarFace, bindPicturePicker, picturePicker } from './avatar';
import { S, requestRender } from './state';
import { hooks, nodeElOf, viewport } from './render';
import { icon } from './icons';
import { paintLogos } from './brand';
import {
  account, api, canEdit, events, isOwner, kick, present, saveProfile, session, setAccount, setPresence, updateSettings,
  type Invite,
} from './net';
import { accountStatus, addPasskey, ensureScreenName, openAuth, signOut } from './account';
import { ensureBoard } from './boards';
import { createSharePreview } from './share-preview';
import { canModerate, decorateVoice, mute } from './voice';
import { directorRunning, getFollowMode, observe, setFollowMode, startDirector, stopDirector, type FollowMode } from './director';
import { animateCam, setTool, stopEditing } from './actions';
import { catchUpOps, catchUpPresence, catchUpReset, initCatchUp, updateCatchUp } from './catchup';
import { toast } from './ui';
import type { PeerInfo, Role } from './protocol';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view' };

// ---------------------------------------------------------------- local prefs

let showCursors = true;
try { showCursors = localStorage.getItem('bb-show-cursors') !== '0'; } catch { /* ignore */ }

// ---------------------------------------------------------------- follow

let following: string | null = null;
let followAuto = false; // started because someone is presenting

const followLocked = () =>
  !!session.presenter && session.presenter === following && session.settings.lockFollow && session.role !== 'owner';

export const followingId = () => following;
export const isFollowLocked = () => followLocked();

export function follow(id: string | null, auto = false) {
  following = id;
  events.dispatchEvent(new Event('follow'));
  followAuto = auto && !!id;
  const p = id ? session.peers.get(id) : undefined;
  viewport.classList.toggle('following', !!p);
  viewport.style.setProperty('--follow', p?.color ?? 'transparent');
  stopDirector();
  if (p && getFollowMode() === 'cinematic') startDirector(p);
  else if (p?.p?.view) followView(p);
  renderBanner();
  renderAvatars();
  updateCatchUp();
}

/** The user moved the camera themselves: stop following unless the presenter locked it. */
export function userMovedCamera() {
  if (!following) return true;
  if (followLocked()) {
    toast('The presenter has locked the view');
    return false;
  }
  follow(null);
  return true;
}

function followView(p: PeerInfo) {
  const v = p.p?.view;
  if (!v) return;
  const z = Math.min(innerWidth / v.w, innerHeight / v.h);
  const cx = v.x + v.w / 2, cy = v.y + v.h / 2;
  animateCam({ x: innerWidth / 2 - cx * z, y: innerHeight / 2 - cy * z, z }, 140);
}

// ---------------------------------------------------------------- cursors & peer highlights

const cursorEls = new Map<string, HTMLDivElement>();
const lastMove = new Map<string, number>();
let agentCursor: PeerInfo | undefined;
let agentTimer = 0;

function clearAgentCursor() {
  clearTimeout(agentTimer);
  agentCursor = undefined;
  cursorEls.get('agent')?.remove();
  cursorEls.delete('agent');
  lastMove.delete('agent');
}

function cursorEl(p: PeerInfo) {
  let el = cursorEls.get(p.id);
  if (!el) {
    el = document.createElement('div');
    el.className = 'cursor';
    el.dataset.peer = p.id;
    el.innerHTML = '<svg viewBox="0 0 16 20" width="16" height="20"><path d="M1.5 1.5v14l3.8-3.6 2.6 6 2.4-1-2.6-5.9h5.3z"/></svg><span></span>';
    $('cursors').append(el);
    cursorEls.set(p.id, el);
  }
  el.style.setProperty('--c', p.color);
  el.lastElementChild!.textContent = p.name;
  return el;
}

function placeCursors() {
  const { x, y, z } = S.cam;
  const now = Date.now();
  for (const [id, el] of cursorEls) {
    const p = id === 'agent' ? agentCursor : session.peers.get(id);
    const c = p?.p?.cursor;
    if (!p || !c || !showCursors) { el.style.display = 'none'; continue; }
    el.style.display = '';
    el.style.transform = `translate(${c.x * z + x}px, ${c.y * z + y}px)`;
    el.classList.toggle('idle', now - (lastMove.get(id) ?? 0) > 8000);
  }
}

const decorated = new Set<HTMLElement>();
function decoratePeers() {
  for (const el of decorated) {
    el.classList.remove('peer-sel', 'peer-editing');
    el.removeAttribute('data-peer');
  }
  decorated.clear();
  for (const p of session.peers.values()) {
    const ids = new Set(p.p?.sel ?? []);
    if (p.p?.editing) ids.add(p.p.editing);
    for (const id of ids) {
      const el = nodeElOf(id);
      if (!el || el.classList.contains('peer-sel')) continue;
      el.classList.add('peer-sel');
      el.style.setProperty('--peer', p.color);
      if (p.p?.editing === id) {
        el.classList.add('peer-editing');
        el.dataset.peer = `${p.name} is typing…`;
      } else el.dataset.peer = p.name;
      decorated.add(el);
    }
  }
}

// ---------------------------------------------------------------- avatars & banner

function myAvatar(): PeerInfo {
  const { name, color, picture } = session.profile;
  return session.you ?? { id: 'me', name: name || 'You', color, picture, role: session.role };
}

function avatar(p: PeerInfo, extra = '') {
  const tip = `${esc(p.name)} · ${ROLE_LABEL[p.role]}`;
  return `<button class="avatar ${extra}" data-peer="${p.id}" style="--c:${p.color}" aria-label="${esc(p.name)}" data-tip="${tip}">${avatarFace(p.name, p.picture)}</button>`;
}

const compactAvatars = matchMedia('(max-width: 1150px)');

function renderAvatars() {
  const profile = $('profile-btn');
  const me = myAvatar();
  const face = profile.querySelector<HTMLElement>('.me')!;
  profile.hidden = !session.you && !session.draft;
  profile.title = accountStatus() + ' · Edit your profile';
  face.dataset.peer = me.id;
  face.style.setProperty('--c', me.color);
  face.innerHTML = avatarFace(session.profile.name || 'Guest', session.profile.picture);
  const box = $('peer-avatars');
  const others = [...session.peers.values()];
  const shown = others.slice(0, compactAvatars.matches ? 2 : 5);
  let html = shown.map((p) => avatar(p, `${p.id === following ? 'followed' : ''} ${p.id === session.presenter ? 'presenting' : ''}`)).join('');
  if (others.length > shown.length) html += `<span class="avatar more">+${others.length - shown.length}</span>`;
  box.innerHTML = html;
  $('collab').classList.toggle('solo', others.length === 0);
  const pres = $('present-btn');
  pres.hidden = !canEdit() && session.presenter !== session.you?.id;
  pres.classList.toggle('on', !!session.you && session.presenter === session.you.id);
  decorateVoice();
}

function renderBanner() {
  const el = $('follow-banner');
  const me = session.you?.id;
  if (session.presenter && session.presenter === me) {
    el.innerHTML = `<i style="background:${session.you!.color}"></i>You’re presenting. Everyone follows your view.<button data-act="stop-present">Stop</button>`;
    el.hidden = false;
    return;
  }
  const p = following ? session.peers.get(following) : undefined;
  if (!p) { el.hidden = true; return; }
  const presenting = session.presenter === p.id;
  const mode = getFollowMode();
  const seg = (m: FollowMode, label: string, tip: string) =>
    `<button class="seg ${mode === m ? 'on' : ''}" data-act="mode" data-mode="${m}" aria-pressed="${mode === m}" data-tip="${tip}">${label}</button>`;
  el.innerHTML = `<i style="background:${p.color}"></i>${presenting ? `${esc(p.name)} is presenting` : `Following ${esc(p.name)}`}` +
    `<span class="segs" role="group" aria-label="Camera">${seg('cinematic', 'Cinematic', 'Smoothly frames what they’re working on')}${seg('exact', 'Exact', 'Mirrors their screen exactly')}</span>` +
    (followLocked() ? '<span class="muted">· view locked</span>' : `<button data-act="unfollow">${presenting ? 'Look around' : 'Stop'}</button>`);
  el.hidden = false;
}

// ---------------------------------------------------------------- people popover

function openPeerPop(anchor: HTMLElement, id: string) {
  const pop = $('peer-pop');
  const me = myAvatar().id === id;
  const p = me ? myAvatar() : session.peers.get(id);
  if (!p) return;
  if (me) {
    pop.innerHTML = `
      <form class="me-form">
        <div class="pop-title">Your profile</div>
        <div class="pop-acc-who">${esc(accountStatus())}</div>
        <label class="field"><span>Name</span><input name="name" maxlength="40" value="${esc(session.profile.name || session.you?.name || '')}" placeholder="Your name" /></label>
        ${picturePicker(session.profile.picture)}
        <div class="colors">${['#f2555a', '#f5871f', '#e0b400', '#2fb36d', '#14a3c7', '#4f6bff', '#9b5cf0', '#e0559c'].map((c) => `<label class="color-pick"><input type="radio" name="color" value="${c}" ${c === p.color ? 'checked' : ''}/><i style="background:${c}"></i></label>`).join('')}</div>
        <label class="toggle"><input type="checkbox" name="cursors" ${showCursors ? 'checked' : ''}/><span>Show other people’s cursors</span></label>
        <button class="primary" type="submit">Save</button>
      </form>
      ${session.invite ? '' : `<div class="pop-account">
        ${account.user
          ? `<div class="pop-acc-who">${account.user.email ? esc(account.user.email) : `${account.user.passkeys} passkey${account.user.passkeys === 1 ? '' : 's'}`}</div>
             ${account.passkeys ? `<button class="pop-btn" data-acc="passkey">${icon('passkey', 18)}Add a passkey</button>` : ''}
             <button class="pop-btn" data-acc="signout">${icon('logout', 18)}Sign out</button>`
          : `<div class="pop-acc-who">Your screen name is saved in this browser. Sign in to open your boards on other devices.</div>
             <button class="pop-btn" data-acc="signin">Sign in</button>
             <button class="pop-btn" data-acc="save">Create an account</button>`}
      </div>`}`;
    const form = pop.querySelector('form')!;
    const selectedPicture = bindPicturePicker(form, session.profile.picture, p.name, p.color);
    pop.querySelector('.pop-account')?.addEventListener('click', (e) => {
      const act = (e.target as Element).closest<HTMLElement>('[data-acc]')?.dataset.acc;
      if (!act) return;
      pop.hidden = true;
      if (act === 'passkey') void addPasskey();
      if (act === 'signout') void signOut();
      if (act === 'signin') openAuth('signin');
      if (act === 'save') openAuth('save');
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
      if (submit.disabled) return;
      const fd = new FormData(form);
      const newName = String(fd.get('name') ?? '').trim();
      const color = String(fd.get('color') ?? p.color);
      const picture = selectedPicture();
      if (account.user && ((newName && newName !== account.user.name) || picture !== (account.user.picture ?? ''))) {
        submit.disabled = true;
        try {
          const res = await api.auth<{ user: NonNullable<typeof account.user> }>('me', { name: newName || account.user.name, picture }, 'PATCH');
          setAccount(res.user, color);
        } catch {
          submit.disabled = false;
          toast('Couldn’t save your profile. Try again.');
          return;
        }
      } else {
        saveProfile(newName, color, picture);
      }
      showCursors = fd.get('cursors') === 'on';
      try { localStorage.setItem('bb-show-cursors', showCursors ? '1' : '0'); } catch { /* ignore */ }
      placeCursors();
      if (pop.contains(form)) pop.hidden = true;
    });
  } else {
    pop.innerHTML = `
      <div class="pop-person"><span class="avatar" style="--c:${p.color}">${avatarFace(p.name, p.picture)}</span><div><b>${esc(p.name)}</b><div class="muted">${ROLE_LABEL[p.role]}${session.presenter === p.id ? ' · presenting' : ''}</div></div></div>
      <button class="pop-btn" data-act="follow">${icon('eye', 18)}${following === p.id ? 'Stop following' : 'Follow their view'}</button>
      ${canModerate() && p.voice && !p.muted ? `<button class="pop-btn" data-act="mute">${icon('micOff', 18)}Mute</button>` : ''}
      ${isOwner() && p.role !== 'owner' ? `<button class="pop-btn danger" data-act="kick">${icon('close', 18)}<span>Remove from board</span></button>` : ''}`;
    let armed = false;
    pop.onclick = (e) => {
      const b = (e.target as Element).closest<HTMLElement>('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'kick' && !armed) {
        armed = true;
        b.querySelector('span')!.innerHTML = 'Confirm removal<small>This also revokes their invite link for everyone who uses it. Public links stay active.</small>';
        positionPeerPop(pop, anchor);
        return;
      }
      if (b.dataset.act === 'follow') follow(following === p.id ? null : p.id);
      if (b.dataset.act === 'kick') { kick(p.id); toast(`Removed ${p.name} from this session`); }
      if (b.dataset.act === 'mute') { mute(p); toast(`Muted ${p.name}`); }
      pop.hidden = true;
    };
  }
  pop.hidden = false;
  positionPeerPop(pop, anchor);
  (pop.querySelector('input[name="name"]') as HTMLInputElement | null)?.focus();
}

function positionPeerPop(pop: HTMLElement, anchor: HTMLElement) {
  const r = anchor.getBoundingClientRect();
  const above = r.top > innerHeight / 2;
  pop.style.top = above ? 'auto' : `${r.bottom + 10}px`;
  pop.style.bottom = above ? `${innerHeight - r.top + 10}px` : 'auto';
  pop.style.maxHeight = `${Math.max(80, (above ? r.top : innerHeight - r.bottom) - 20)}px`;
  pop.style.right = `${Math.max(12, Math.min(innerWidth - r.right, innerWidth - pop.offsetWidth - 12))}px`;
}

// ---------------------------------------------------------------- share dialog

function refreshShareDotSettings() {
  const share = $('share');
  const policy = share.querySelector<HTMLSelectElement>('[name="dot-policy"]');
  const style = share.querySelector<HTMLSelectElement>('[name="dot-style"]');
  if (!policy || !style) return;
  policy.value = session.settings.contributorDots;
  style.value = session.settings.contributorDotStyle;
  policy.disabled = session.status !== 'live' || !isOwner();
  style.disabled = policy.disabled || policy.value === 'disabled';
}

const linkBaseKey = 'bb-link-base';
let linkBase = '';
let preview: ReturnType<typeof createSharePreview> | undefined;

function closeShare() {
  $('share').hidden = true;
  preview?.dispose();
  preview = undefined;
}

const inviteUrl = (inv: Invite) => `${linkBase.replace(/\/+$/, '')}/?invite=${encodeURIComponent(inv.token)}#${session.boardId}`;

async function openShare() {
  const boardId = await ensureBoard();
  if (!boardId) return;
  if (!(await ensureScreenName('share')) || boardId !== session.boardId || !isOwner()) return;
  const sheet = $('share');
  sheet.hidden = false;
  const body = sheet.querySelector<HTMLElement>('.share-body')!;
  body.innerHTML = '<p class="muted">Loading…</p>';
  $('share-title').textContent = `Share “${session.boardName}”`;
  try {
    const [sharing, net] = await Promise.all([api.sharing(boardId), api.net()]);
    if (sheet.hidden || boardId !== session.boardId) return;
    let saved = '';
    try { saved = localStorage.getItem(linkBaseKey) ?? ''; } catch { /* ignore */ }
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    linkBase = net.hosted ? (net.publicUrl ?? location.origin) : saved || (local && net.lanUrls[0]) || location.origin;
    renderShare(sharing, net, boardId);
  } catch (err) {
    body.innerHTML = `<p class="muted">Couldn’t load sharing settings: ${esc((err as Error).message)}</p>`;
  }
}

function renderShare(sharing: Awaited<ReturnType<typeof api.sharing>>, net: { lan: boolean; lanUrls: string[]; hosted: boolean }, boardId: string) {
  const { invites, publicToken } = sharing;
  const body = $('share').querySelector<HTMLElement>('.share-body')!;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(linkBase).hostname);
  const reachNote = net.hosted ? '' : !net.lan && (local || /^(localhost|127\.0\.0\.1)$/.test(location.hostname))
    ? `<div class="note warn"><b>Only this computer can open links right now.</b> To invite people on the same Wi-Fi, restart with <code>npm run share</code>. To invite anyone else, put Brainboard behind a tunnel such as <code>cloudflared</code> or <code>ngrok</code> and paste its address below.</div>`
    : local ? `<div class="note warn">Links that point at <b>localhost</b> only work on this computer. Pick your network address below.</div>` : '';
  const people = [...session.peers.values()];
  body.innerHTML = `
    ${reachNote}
    <section>
      <h3>Invite people</h3>
      <form class="invite-form">
        <select name="role" aria-label="Permission"><option value="editor">Can edit</option><option value="viewer">Can view</option></select>
        <input name="label" maxlength="40" placeholder="Link label (optional)" aria-label="Private link label" />
        <input name="email" type="email" maxlength="200" placeholder="Their email (optional)" aria-label="Their email" />
        <button class="primary" type="submit">${icon('link', 16)} Create link</button>
      </form>
      <p class="small muted">Anyone who receives this link can use it. Only you see the label and email.</p>
      <form class="invite-form friend-invite" hidden>
        <select name="friend" aria-label="Choose a friend" required></select>
        <select name="role" aria-label="Friend permission"><option value="viewer">Can view</option><option value="editor">Can edit</option></select>
        <button class="primary">Share with friend</button>
      </form>
      <label class="field base" ${net.hosted ? 'hidden' : ''}><span>Link address</span>
        <input name="base" list="base-options" value="${esc(linkBase)}" spellcheck="false" />
        <datalist id="base-options">${[...net.lanUrls, location.origin].map((u) => `<option value="${esc(u)}">`).join('')}</datalist>
      </label>
    </section>
    ${sharing.canPublish ? `<section><h3>Public board</h3>
      <label class="toggle"><input type="checkbox" data-public ${publicToken ? 'checked' : ''}><span><b>List on my profile</b><em>Friends can find this board. Anyone with its public link can view it.</em></span></label>
      <label class="toggle"><input type="checkbox" data-listed ${sharing.listed ? 'checked' : ''}><span><b>List in Public boards</b><em>Anyone can find and view this board and see how many people are here. This also turns on the public link.</em></span></label>
      ${publicToken ? '<button class="link-btn" data-public-copy>Copy public link</button>' : ''}</section>` : ''}
    <section>
      <h3>People and links</h3>
      <div class="members"></div>
    </section>
    <section>
      <h3>Connect AI</h3>
      <button class="agent-entry" type="button" aria-haspopup="dialog">${icon('sparkle', 18)} Manage agent access <span>MCP</span>${icon('chevronRight', 16)}</button>
    </section>
    <section class="share-dot-settings">
      <h3>Contributor dots</h3>
      <label class="auth-field">Visibility on this board
        <select name="dot-policy"><option value="on">On by default</option><option value="off">Off by default</option><option value="disabled">Disabled for everyone</option></select>
      </label>
      <label class="auth-field">Default dot style
        <select name="dot-style"><option value="standard">Standard</option><option value="glow">Glow</option><option value="subtle">Subtle (on hover)</option></select>
      </label>
      <p class="small muted">People can change their own view in the board menu unless dots are disabled for everyone.</p>
    </section>
    <section>
      <h3>Live session</h3>
      <label class="toggle"><input type="checkbox" data-setting="paused" ${session.settings.paused ? 'checked' : ''}/><span><b>Pause editing</b><em>Everyone except you becomes view-only until you turn this off</em></span></label>
      <label class="toggle"><input type="checkbox" data-setting="lockFollow" ${session.settings.lockFollow ? 'checked' : ''}/><span><b>Lock view while presenting</b><em>People can’t wander off while you present</em></span></label>
      <label class="toggle"><input type="checkbox" data-setting="viewerCursors" ${session.settings.viewerCursors ? 'checked' : ''}/><span><b>Show viewers’ cursors</b><em>Turn off for big audiences to keep the board calm</em></span></label>
      <label class="toggle"><input type="checkbox" data-setting="stage" ${session.settings.stage ? 'checked' : ''}/><span><b>Stage mode for voice</b><em>Only you and the presenter can talk; everyone else listens</em></span></label>
      ${people.some((x) => x.voice && !x.muted) ? '<button class="link-btn" data-mute-all>Mute everyone in voice</button>' : ''}
    </section>
`;

  // Keep pending edits when creating an invite or changing public visibility refreshes the share sheet.
  preview ??= createSharePreview(boardId, sharing.preview);
  body.querySelector('section')!.after(preview.element);
  body.querySelector('.agent-entry')!.addEventListener('click', () => {
    void import('./agent-panel').then(m => m.openAgentPanel());
  });
  const reload = async () => {
    const sharing = await api.sharing(boardId);
    if (!$('share').hidden && boardId === session.boardId) renderShare(sharing, net, boardId);
  };
  const toggle = body.querySelector<HTMLInputElement>('[data-public]');
  const listing = body.querySelector<HTMLInputElement>('[data-listed]');
  if (toggle && listing) {
    const update = async (enabled: boolean, listed: boolean) => {
      toggle.disabled = listing.disabled = true;
      try {
        await api.visibility(boardId, enabled, listed);
        if (sharing.listed && enabled && !listed) toast('Removed from Public boards. The public link still works.');
        await reload();
      } catch (err) {
        toggle.checked = !!publicToken;
        listing.checked = sharing.listed;
        toast((err as Error).message);
      } finally { toggle.disabled = listing.disabled = false; }
    };
    toggle.onchange = () => update(toggle.checked, false);
    listing.onchange = () => update(true, listing.checked);
  }
  body.querySelector('[data-public-copy]')?.addEventListener('click', () => void copy(`${linkBase.replace(/\/+$/, '')}/?invite=${encodeURIComponent(publicToken!)}#${boardId}`));
  const form = body.querySelector<HTMLFormElement>('.friend-invite')!;
  if (account.user) void api.friends().then(people => {
    const friends = people.filter(p => p.status === 'friends');
    const select = form.elements.namedItem('friend') as HTMLSelectElement;
    select.add(new Option('Choose a friend', ''));
    for (const friend of friends) select.add(new Option(friend.name, friend.id));
    form.hidden = !friends.length;
  }).catch(err => toast(err.message));
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const data = new FormData(form);
    const submit = form.querySelector('button')!;
    submit.disabled = true;
    try {
      const inv = await api.createInvite(boardId, data.get('role') === 'editor' ? 'editor' : 'viewer', '', '', String(data.get('friend')));
      toast(`Shared with ${inv.account?.name ?? 'your friend'}`);
      await reload();
    } catch (err) { toast((err as Error).message); }
    finally { submit.disabled = false; }
  });
  renderMembers(invites);

  body.querySelector<HTMLFormElement>('.invite-form')!.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    const email = String(fd.get('email') ?? '').trim();
    let inv;
    try {
      inv = await api.createInvite(session.boardId!, fd.get('role') === 'viewer' ? 'viewer' : 'editor', String(fd.get('label') ?? ''), email);
    } catch (err) {
      toast((err as Error).message);
      return;
    }
    await copy(inviteUrl(inv));
    if (inv.account) toast(`Link copied. It’s also in ${inv.account.name}’s boards now`);
    else if (email) toast('Link copied. No account uses that email yet, so send them the link');
    await reload();
  });
  body.querySelector<HTMLInputElement>('input[name="base"]')!.addEventListener('change', (e) => {
    const v = (e.target as HTMLInputElement).value.trim();
    try { new URL(v); } catch { toast('That isn’t a valid address'); return; }
    linkBase = v;
    try { localStorage.setItem(linkBaseKey, v); } catch { /* ignore */ }
    void reload();
  });
  body.querySelector('[data-mute-all]')?.addEventListener('click', () => { mute('*'); toast('Muted everyone in voice'); });
  refreshShareDotSettings();
  body.querySelector<HTMLElement>('.share-dot-settings')!.addEventListener('keydown', event => {
    if (event.key !== 'Escape') event.stopPropagation();
  });
  body.querySelector<HTMLSelectElement>('[name="dot-policy"]')!.addEventListener('change', e => {
    const policy = (e.currentTarget as HTMLSelectElement).value;
    if (policy === 'on' || policy === 'off' || policy === 'disabled') updateSettings({ contributorDots: policy });
  });
  body.querySelector<HTMLSelectElement>('[name="dot-style"]')!.addEventListener('change', e => {
    const style = (e.currentTarget as HTMLSelectElement).value;
    if (style === 'standard' || style === 'glow' || style === 'subtle') updateSettings({ contributorDotStyle: style });
  });
  body.querySelectorAll<HTMLInputElement>('[data-setting]').forEach((cb) => {
    cb.addEventListener('change', () => updateSettings({ [cb.dataset.setting!]: cb.checked }));
  });
}

const ago = (iso: string) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : new Date(iso).toLocaleDateString();
};

const roleSelect = (role: 'editor' | 'viewer') =>
  `<select data-act="role" aria-label="Permission"><option value="editor" ${role === 'editor' ? 'selected' : ''}>Can edit</option><option value="viewer" ${role === 'viewer' ? 'selected' : ''}>Can view</option></select>`;

/** Permissions belong to the link. List actual visitors underneath, including those who have left. */
function inviteRow(inv: Invite) {
  const online = inv.online ?? [], recent = inv.recent ?? [];
  const label = ['Can edit', 'Can view', 'Invite link'].includes(inv.label) ? 'Invite link' : `Link “${inv.label}”`;
  const status = online.length ? `${online.length} here now`
    : inv.seen ? `Last used ${ago(inv.seen.at)}` : 'No one has joined';
  return `<div class="invite-group" role="group" aria-label="${esc(label)}">
    <div class="member invite-link" data-token="${esc(inv.token)}">
      <span class="invite-icon">${icon('link', 17)}</span>
      <div class="member-main"><b title="${esc(label)}">${esc(label)}</b><span class="muted sub">${status}</span></div>
      ${roleSelect(inv.role)}
      <button class="cbtn" data-act="copy" data-tip="Copy invite link" aria-label="Copy invite link">${icon('copy', 17)}</button>
      <button class="link-btn danger" data-act="remove">Revoke link</button>
    </div>
    ${online.map(p => `<div class="visitor">
      <span class="avatar" style="--c:${p.color}">${avatarFace(p.name, p.picture)}</span>
      <span class="visitor-name">${esc(p.name)}</span><i class="live-dot"></i><span class="muted">Here now</span>
    </div>`).join('')}
    ${recent.map(p => `<div class="visitor">
      <span class="avatar away">${avatarFace(p.name)}</span>
      <span class="visitor-name">${esc(p.name)}</span><span class="muted">Last here ${ago(p.at)}</span>
    </div>`).join('')}
  </div>`;
}

function renderMembers(invites: Invite[]) {
  const box = $('share').querySelector<HTMLElement>('.members');
  if (!box) return;
  const onLink = new Set(invites.flatMap(i => (i.online ?? []).flatMap(o => [o.id, ...(o.otherIds ?? [])])));
  // Other owner sessions and people viewing the public link.
  const elsewhere = [...session.peers.values()].filter((p) => !onLink.has(p.id));
  const you = session.you;
  box.innerHTML = `
    ${you ? `<div class="member">
      <span class="avatar" style="--c:${you.color}">${avatarFace(you.name, you.picture)}</span>
      <div class="member-main"><b>${esc(you.name)} <span class="muted">(you)</span></b><span class="muted sub">Owner</span></div>
      <button class="link-btn" data-me>${session.profile.name ? 'Edit' : 'Set your name'}</button>
    </div>` : ''}
    ${elsewhere.map((p) => `<div class="member">
      <span class="avatar" style="--c:${p.color}">${avatarFace(p.name, p.picture)}</span>
      <div class="member-main"><b>${esc(p.name)}</b><span class="muted sub"><i class="live-dot"></i>Here now · ${p.role === 'owner' ? 'you, on another device' : ROLE_LABEL[p.role]}</span></div>
    </div>`).join('')}
    ${invites.map(inviteRow).join('')}
    ${invites.length || elsewhere.length ? '' : '<p class="muted small">Create a separate link for each person if you want to manage their access individually.</p>'}`;

  box.querySelector<HTMLElement>('[data-me]')?.addEventListener('click', () => {
    closeShare();
    if (session.you) openPeerPop($('profile-btn'), session.you.id);
  });
  box.querySelectorAll<HTMLElement>('.member[data-token]').forEach((row) => {
    const token = row.dataset.token!;
    const inv = invites.find((i) => i.token === token)!;
    row.querySelector('[data-act="copy"]')!.addEventListener('click', () => void copy(inviteUrl(inv)));
    row.querySelector<HTMLSelectElement>('[data-act="role"]')!.addEventListener('change', async (e) => {
      await api.updateInvite(session.boardId!, token, { role: (e.target as HTMLSelectElement).value as 'editor' | 'viewer' });
      toast(`Everyone with this link ${(e.target as HTMLSelectElement).value === 'editor' ? 'can now edit' : 'can now only view'}`);
    });
    const remove = row.querySelector<HTMLButtonElement>('[data-act="remove"]')!;
    let armed = 0;
    remove.addEventListener('click', async () => {
      if (!armed) {
        remove.textContent = 'Confirm';
        remove.classList.add('armed');
        armed = window.setTimeout(() => { armed = 0; remove.textContent = 'Revoke link'; remove.classList.remove('armed'); }, 3500);
        return;
      }
      clearTimeout(armed);
      await api.revokeInvite(session.boardId!, token);
      toast('Invite link revoked for everyone');
      void refreshMembers();
    });
  });
}

/** Refetch who's online through which link (people come and go while the dialog is open). */
let membersTimer = 0;
async function refreshMembers() {
  clearTimeout(membersTimer);
  if ($('share').hidden || !session.boardId || !isOwner()) return;
  try {
    const { invites } = await api.sharing(session.boardId);
    renderMembers(invites);
  } catch { /* keep what we have */ }
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Link copied');
  } catch {
    toast(text);
  }
}

// ---------------------------------------------------------------- roles

function applyRole(prev?: Role) {
  const viewer = !canEdit();
  document.body.classList.toggle('viewer', viewer);
  $('role-badge').hidden = !(session.invite || viewer);
  $('role-badge').textContent = viewer ? (session.settings.paused ? 'View only · paused' : 'View only') : ROLE_LABEL[session.role];
  if (viewer) {
    stopEditing();
    if (S.tool !== 'select' && !isCameraTool(S.tool)) setTool('select');
  }
  if (prev && prev !== session.role) {
    toast(viewer ? 'You can view this board, but not edit it' : 'You can edit this board now');
  }
  renderAvatars();
}

// ---------------------------------------------------------------- wiring

/**
 * The follow banner, catch-up pill and toasts sit top-centre, between the board menu (left) and the collab bar (right).
 * When those corners grow wide enough to collide (many avatars, voice, a long board name), drop below them.
 */
function dodgeCorners() {
  // The avatar can move to the bottom toolbar while the photo cropper is open.
  const pop = $('peer-pop');
  if (!pop.hidden && pop.querySelector('.me-form')) {
    positionPeerPop(pop, $('profile-btn'));
  }
  const topbar = $('topbar'), collab = $('collab').getBoundingClientRect();
  // Leave room for switching boards even with long titles, avatars and call controls.
  topbar.style.setProperty('--collab-width', Math.ceil(collab.width) + 'px');
  $('penbar').style.setProperty('--collab-height', Math.ceil(collab.height) + 'px');
  const corners = [topbar.getBoundingClientRect(), collab].filter((r) => r.width);
  for (const el of [$('follow-banner'), $('catch-up'), $('toast')]) {
    el.style.top = '';
    if (el.hidden) continue;
    // Measure the resting position (offset* ignore the entry animation's transform); both are centred.
    const left = (innerWidth - el.offsetWidth) / 2, right = left + el.offsetWidth;
    const top = el.offsetTop, bottom = top + el.offsetHeight;
    const hit = corners.filter((c) => left < c.right && right > c.left && top < c.bottom && bottom > c.top);
    if (hit.length) el.style.top = `${Math.round(Math.max(...hit.map((c) => c.bottom))) + 8}px`;
  }
}

export function initCollab() {
  compactAvatars.addEventListener('change', renderAvatars);
  const ro = new ResizeObserver(dodgeCorners);
  for (const id of ['topbar', 'collab', 'follow-banner', 'catch-up', 'toast']) ro.observe($(id));
  window.addEventListener('resize', dodgeCorners);
  paintLogos($('share'));
  $('present-btn').insertAdjacentHTML('afterbegin', icon('present', 18));
  $('share-btn').insertAdjacentHTML('afterbegin', icon('users', 17));

  $('share-btn').addEventListener('click', () => void openShare());
  let reviewTimer = 0;
  function showPending(until: number) {
    clearTimeout(reviewTimer);
    const remaining = until - Date.now();
    $('share-btn').classList.toggle('agent-pending', remaining > 0);
    if (remaining > 0) reviewTimer = window.setTimeout(() => showPending(0), remaining);
  }
  events.addEventListener('agent-pending', e => showPending((e as CustomEvent<number>).detail));
  events.addEventListener('agent-change', e => {
    if ((e as CustomEvent<boolean>).detail && isOwner() && !document.getElementById('agent-panel')) {
      toast('An agent suggested edits. Review them in Connect AI.');
    }
  });
  events.addEventListener('board-leaving', () => showPending(0));
  events.addEventListener('board-leaving', closeShare);
  $('share').addEventListener('click', (e) => {
    if (e.target === $('share') || (e.target as Element).closest('.close')) closeShare();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('.agent-window[open]')) {
      if (!$('share').hidden) closeShare();
      else if (!$('peer-pop').hidden) $('peer-pop').hidden = true;
      else if (following && !followLocked() && $('views-pop').hidden) follow(null);
    }
  });

  $('present-btn').addEventListener('click', async () => {
    if (!(await ensureBoard())) return;
    const on = session.presenter !== session.you?.id;
    if (on && !(await ensureScreenName('present'))) return;
    present(on);
    if (on) toast('Presenting. Everyone now follows your view');
  });
  $('profile-btn').addEventListener('click', () => openPeerPop($('profile-btn'), myAvatar().id));
  $('peer-avatars').addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-peer]');
    if (b) openPeerPop(b, b.dataset.peer!);
  });
  window.addEventListener('pointerdown', (e) => {
    const pop = $('peer-pop');
    if (!pop.hidden && !(e.target as Element).closest('#peer-pop, #avatars')) pop.hidden = true;
  });
  $('follow-banner').addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-act]');
    if (b?.dataset.act === 'unfollow') follow(null);
    if (b?.dataset.act === 'mode' && following) {
      setFollowMode(b.dataset.mode as FollowMode);
      follow(following, followAuto);
    }
    if (b?.dataset.act === 'stop-present') present(false);
  });

  // outgoing presence
  viewport.addEventListener('pointermove', (e) => {
    setPresence({ cursor: { x: (e.clientX - S.cam.x) / S.cam.z, y: (e.clientY - S.cam.y) / S.cam.z } });
  });
  viewport.addEventListener('pointerleave', () => setPresence({ cursor: null }));
  const prevCam = hooks.afterCamera;
  hooks.afterCamera = () => {
    prevCam();
    const { x, y, z } = S.cam;
    setPresence({ view: { x: -x / z, y: -y / z, w: innerWidth / z, h: innerHeight / z } });
    placeCursors();
    updateCatchUp();
  };
  const prevRender = hooks.afterRender;
  hooks.afterRender = () => {
    prevRender();
    setPresence({ sel: [...S.selected].slice(0, 200), editing: S.editing });
    decoratePeers();
  };

  initCatchUp({ following: () => following, locked: followLocked, rejoin: (id) => follow(id, true) });

  // incoming
  events.addEventListener('agent-cursor', e => {
    const { name, x, y } = (e as CustomEvent<{ name: string; x: number; y: number }>).detail;
    agentCursor = { id: 'agent', role: 'editor', name, color: '#657690', p: { cursor: { x, y } } };
    cursorEl(agentCursor);
    lastMove.set('agent', Date.now());
    placeCursors();
    clearTimeout(agentTimer);
    agentTimer = window.setTimeout(clearAgentCursor, 3500);
  });
  events.addEventListener('board-leaving', clearAgentCursor);
  events.addEventListener('welcome', () => {
    applyRole();
    renderAvatars();
    catchUpReset();
    if (session.presenter && session.presenter !== session.you?.id) follow(session.presenter, true);
    else renderBanner();
  });
  events.addEventListener('peers', () => {
    for (const [id, el] of cursorEls) if (id !== 'agent' && !session.peers.has(id)) { el.remove(); cursorEls.delete(id); }
    if (following && !session.peers.has(following)) follow(null);
    for (const p of session.peers.values()) cursorEl(p);
    renderAvatars();
    placeCursors();
    decoratePeers();
    clearTimeout(membersTimer);
    membersTimer = window.setTimeout(() => void refreshMembers(), 250);
  });
  events.addEventListener('profile', renderAvatars);
  events.addEventListener('account', () => {
    if ($('peer-pop').querySelector('.me-form')) $('peer-pop').hidden = true;
    renderAvatars();
  });
  events.addEventListener('join', (e) => toast(`${(e as CustomEvent<PeerInfo>).detail.name} joined`));
  events.addEventListener('leave', (e) => toast(`${(e as CustomEvent<PeerInfo>).detail.name} left the board`));
  events.addEventListener('presence', (e) => {
    const id = (e as CustomEvent<string>).detail;
    const p = session.peers.get(id);
    if (!p) return;
    cursorEl(p);
    if (p.p?.cursor) lastMove.set(id, Date.now());
    placeCursors();
    decoratePeers();
    if (following === id) {
      if (directorRunning()) observe(p);
      else followView(p);
    }
    catchUpPresence(p);
  });
  events.addEventListener('presenter', () => {
    catchUpReset();
    const pid = session.presenter;
    if (pid && pid !== session.you?.id) follow(pid, true);
    else if (followAuto) follow(null);
    else renderBanner();
    renderAvatars();
  });
  events.addEventListener('status', refreshShareDotSettings);
  events.addEventListener('settings', () => { refreshShareDotSettings(); applyRole(); renderBanner(); updateCatchUp(); });
  events.addEventListener('role', (e) => applyRole((e as CustomEvent<Role>).detail));
  events.addEventListener('remote-ops', (e) => { requestRender(); catchUpOps((e as CustomEvent<string>).detail); });
  setInterval(placeCursors, 2000);
}
