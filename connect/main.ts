import '@fontsource-variable/geist';
import './style.css';
import { mountClients } from '../src/connect-clients';
import type { AgentRole } from '../src/agent-types';

type Board = { id: string; name: string; itemCount: number };
type Session = { user: { name: string } | null; mcpEndpoint: string | null };
type RequestInfo = { clientName: string; redirectOrigin: string; redirectUri: string; verified: boolean };

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const request = new URLSearchParams(location.search).get('request');
const loading = el('loading'), error = el('error');
const role = el<HTMLSelectElement>('role'), board = el<HTMLSelectElement>('board');
const approve = el<HTMLButtonElement>('approve'), cancel = el<HTMLButtonElement>('cancel');
const trust = el<HTMLInputElement>('ack'), form = el<HTMLFormElement>('consent');
const creation = el('new-board'), title = el<HTMLInputElement>('name'), create = el<HTMLButtonElement>('create');
const info: Record<AgentRole, string> = {
  viewer: 'The app can read all text, drawings and images on this board. Choose Suggest edits or Edit directly to let it draw.',
  suggest: 'The app can read the whole board and propose changes. You approve or reject each batch in Brainboard.',
  editor: 'The app can read the whole board and immediately add, change or delete items for everyone.',
};
let busy = false, generation = 0;
function showError(e: unknown) {
  error.textContent = e instanceof Error && e.constructor === Error ? e.message : 'Connection unavailable. Try again from your AI app.';
  error.hidden = false;
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const value = await res.json().catch(() => null);
  if (!res.ok || !value) throw new Error(value?.error || 'Start a new connection from your AI app.');
  return value as T;
}

function check() {
  el('permission').textContent = info[role.value as AgentRole];
  approve.disabled = busy || board.disabled || !creation.hidden || !board.value || (trust.required && !trust.checked);
  create.disabled = busy || !title.value.trim();
  el<HTMLButtonElement>('new').disabled = el<HTMLButtonElement>('back').disabled = busy;
  cancel.disabled = busy;
}

// Sign-in opens in a separate tab. Refresh the account and its board list together on return.
async function refreshSession(prefer?: string) {
  if (busy) return;
  const ticket = ++generation;
  const selected = prefer ?? board.value;
  board.disabled = approve.disabled = true;
  try {
    const session = await api<Session>('session');
    const boards = request === null ? null : await api<Board[]>('boards');
    if (ticket !== generation || busy) return;
    error.hidden = true;
    el('account').textContent = session.user ? 'Signed in as ' + session.user.name : 'Not signed in';
    el('browser-boards').hidden = !!session.user;
    el('sign-in').hidden = !!session.user;
    el('account-status').hidden = false;
    if (!boards) {
      el('setup').hidden = !session.mcpEndpoint;
      if (session.mcpEndpoint) mountClients(el('clients'), session.mcpEndpoint);
      else showError(new Error('Ask the operator to enable MCP on this HTTPS site or open Brainboard on localhost.'));
      return;
    }
    const empty = session.user ? 'No saved boards in this account' : 'No saved boards in this browser';
    board.replaceChildren(new Option(boards.length ? 'Choose a board you own' : empty, ''));
    const titles = new Set(boards.map(b => b.name));
    for (const b of boards) {
      const suffix = titles.size !== boards.length ? ' · ' + b.itemCount + ' items · ' + b.id.slice(-5) : '';
      board.add(new Option(b.name + suffix, b.id));
    }
    board.value = boards.some(b => b.id === selected) ? selected : '';
    board.disabled = false;
    check();
  } catch (e) {
    if (ticket !== generation) return;
    el('account-status').hidden = true;
    showError(e);
  }
}

async function start() {
  try {
    if (request === null) {
      window.addEventListener('focus', () => void refreshSession());
      await refreshSession();
      return;
    }
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(request)) throw new Error('Invalid connection. Start again from your AI app.');
    const path = 'connector/' + request;
    const client = await api<RequestInfo>(path);
    el('heading').textContent = 'Connect ' + client.clientName + '?';
    el('client').textContent = client.verified ? 'Choose one board to share with this app.' :
      'Brainboard could not verify the app’s identity. Check the address below before sharing a board.';
    el('destination').textContent = client.verified ? client.redirectOrigin : client.redirectUri;
    trust.required = !client.verified;
    trust.closest('label')!.hidden = client.verified;
    role.onchange = board.onchange = trust.onchange = check;
    el('reload').onclick = () => void refreshSession();
    el('new').onclick = () => { creation.hidden = false; check(); title.focus(); };
    el('back').onclick = () => { creation.hidden = true; check(); board.focus(); };
    title.oninput = check;
    title.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); create.click(); }
    };
    create.onclick = async () => {
      if (busy || !title.value.trim()) return;
      busy = true;
      check();
      try {
        const result = await api<Board>('boards', { name: title.value.trim() });
        title.value = '';
        role.value = 'viewer';
        trust.checked = false;
        creation.hidden = true;
        busy = false;
        await refreshSession(result.id);
        role.focus();
      } catch (e) { busy = false; check(); showError(e); }
    };
    form.hidden = false;
    check();
    async function finish(deny: boolean) {
      if (busy || (!deny && (approve.disabled || !form.reportValidity()))) return;
      busy = true;
      check();
      error.hidden = true;
      try {
        const result = await api<{ redirect: string }>(path, deny ? { deny: true } : { boardId: board.value, role: role.value });
        const url = new URL(result.redirect);
        const cursor = client.redirectUri === 'cursor://anysphere.cursor-mcp/oauth/callback' && url.protocol === 'cursor:';
        const origin = cursor ? 'cursor://' + url.host : url.origin;
        if (origin !== client.redirectOrigin || (!cursor && !['http:', 'https:'].includes(url.protocol)) || url.username || url.password ||
            origin + url.pathname !== client.redirectUri) throw new Error('The return address changed. Start again in your AI app.');
        location.replace(url.href);
      } catch (e) { busy = false; showError(e); check(); }
    }
    form.onsubmit = e => { e.preventDefault(); void finish(false); };
    cancel.onclick = () => void finish(true);
    window.addEventListener('focus', () => void refreshSession());
    await refreshSession();
  } catch (e) { showError(e); }
  finally { loading.hidden = true; }
}
void start();
