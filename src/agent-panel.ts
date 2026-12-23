import { mountClients } from './connect-clients';
import { agentDetails } from './agent-details';
import './agent-panel.css';
import { ensureBoard } from './boards';
import { accountStatus, openAuth } from './account';
import { icon } from './icons';
import { account, api, events, isOwner, session } from './net';
import type { AgentAccess, AgentChange, AgentKey, AgentRole } from './agent-types';

const roleLabels = { viewer: 'View only', suggest: 'Suggest edits', editor: 'Edit directly' };
const taskLabels = { assigned: 'Assigned', working: 'Working', blocked: 'Blocked', done: 'Done' };
const hints = {
  viewer: 'Can read text and see images. Cannot change the board.',
  suggest: 'Can read and suggest changes. You approve each batch here. Its name appears on approved edits.',
  editor: 'Can read, add, change and delete items immediately. Its name appears on edits.',
};
const date = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function button(text: string, action: () => void) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.onclick = action;
  return b;
}

export async function openAgentPanel() {
  if (!isOwner() || session.invite || session.scratch) return;
  const board = await ensureBoard();
  if (!board || board !== session.boardId || !isOwner()) return;
  const existing = document.getElementById('agent-panel');
  if (existing) { existing.dispatchEvent(new Event('expand')); return; }
  const modal = document.createElement('dialog');
  modal.className = 'agent-window';
  modal.setAttribute('aria-labelledby', 'agent-heading');
  const panel = document.createElement('aside');
  panel.id = 'agent-panel';
  panel.setAttribute('aria-labelledby', 'agent-heading');
  panel.innerHTML = `
    <header><div><h2 id="agent-heading">Connect AI</h2><p class="agent-board"></p></div>
      <button type="button" data-pin>Pin to side</button>
      <button type="button" aria-label="Close Connect AI" data-close>${icon('close', 18)}</button>
    </header>
    <div class="agent-body">
      <div class="agent-account"><p role="status"></p><button type="button" data-sign-in>Sign in</button></div>
      <p data-error role="alert" hidden></p>
      <p data-loading role="status">Loading access…</p>
      <section data-activity hidden><h3>Recent changes</h3><div data-changes></div>
        <p>Reviews last up to 15 minutes. Undo is available for up to 30 minutes. Both clear on server restart.</p>
      </section>
      <section data-keys hidden><h3>Active connections</h3><div data-list></div></section>
      <section data-setup hidden>
        <h3>Connect your app</h3>
        <p>Set up Brainboard in your AI app. When Brainboard asks for permission, choose a board you own and what the app can do.</p>
        <div data-clients></div>
      </section>
      <section data-create hidden>
        <button type="button" data-add>Advanced · Create a manual key</button>
        <form autocomplete="off" hidden>
          <h3>Manual MCP key</h3>
          <label>Agent name<input name="agent" required maxlength="40" autocomplete="off" placeholder="e.g. Codex" value="Codex"></label>
          <div class="agent-fields">
            <label>Permission<select name="permission">
              <option value="viewer">View only</option><option value="suggest">Suggest edits</option><option value="editor">Edit directly</option>
            </select></label>
            <label>Expires in<select name="days">
              <option value="1">24 hours</option><option value="7" selected>7 days</option><option value="30">30 days</option>
            </select></label>
          </div>
          <p data-hint></p><button class="primary" type="submit">Create key</button>
        </form>
        <div data-secret hidden>
          <h3>Copy your key now</h3>
          <p>Anyone with this key gets the access you selected. You won’t see the key again after closing this panel.</p>
          <div class="agent-line"><input readonly type="text" aria-label="Agent key" autocomplete="off" spellcheck="false" value="••••••••••••••••••••">
            <button type="button" data-reveal>Show</button><button type="button" data-token>Copy key</button></div>
          <button type="button" data-done>Done</button>
        </div>
      </section>
      <p data-disabled hidden>To connect an app, use localhost or a configured HTTPS site with MCP enabled.</p>
      <p role="status" data-status></p>
    </div>`;
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => panel.querySelector<T>(selector)!;
  const form = find<HTMLFormElement>('form');
  const input = find<HTMLInputElement>('input[name="agent"]');
  const role = find<HTMLSelectElement>('[name="permission"]');
  const secret = find('[data-secret]');
  const keyField = find<HTMLInputElement>('[aria-label="Agent key"]');
  const add = find('[data-add]');
  const error = find('[data-error]');
  const status = find('[data-status]');
  const body = find('.agent-body');
  const pin = find('[data-pin]');
  const wide = matchMedia('(min-width: 960px) and (min-height: 520px)');
  let pinned = false;
  const live = () => (modal.open || pinned) && board === session.boardId && isOwner();
  let token = '', newId = '', busy = false, generation = 0;
  let expiryTimer = 0;
  let access: AgentAccess | undefined;
  const assignments = new Map<string, { id?: string; form: HTMLDetailsElement; title: HTMLElement; report: HTMLElement }>();
  const hint = () => { find('[data-hint]').textContent = hints[role.value as AgentRole]; };
  const message = (text: string) => { status.textContent = text; };
  const fail = (e: unknown) => {
    if (!live()) return;
    error.textContent = (e as Error).message;
    error.hidden = false;
    body.scrollTop = 0;
  };
  const clear = () => {
    token = '';
    newId = '';
    keyField.value = '••••••••••••••••••••';
    find('[data-reveal]').textContent = 'Show';
    secret.hidden = true;
  };
  const close = () => {
    clear();
    if (pinned) dispose();
    else modal.close();
  };
  function expand() {
    if (!pinned) return;
    pinned = false;
    panel.classList.remove('pinned');
    modal.append(panel);
    pin.textContent = 'Pin to side';
    pin.hidden = !document.getElementById('share')?.hidden;
    modal.showModal();
  }
  pin.hidden = !document.getElementById('share')?.hidden;
  pin.onclick = () => {
    if (pinned) return expand();
    if (!wide.matches) return;
    pinned = true;
    modal.close();
    panel.classList.add('pinned');
    document.body.append(panel);
    pin.textContent = 'Expand';
    pin.focus();
  };
  panel.addEventListener('expand', expand);
  wide.addEventListener('change', expand);
  function showForm() {
    clear();
    form.reset();
    form.hidden = false;
    add.hidden = true;
    hint();
    input.focus();
    input.select();
  }

  async function copy(text: string, label: string) {
    if (!text || !live()) return;
    try {
      await navigator.clipboard.writeText(text);
      message(label + ' copied.');
    } catch {
      if (!live()) return;
      if (text === token) {
        keyField.value = token;
        find('[data-reveal]').textContent = 'Hide';
        keyField.select();
      }
      message('Select the text and copy it manually.');
    }
  }

  async function run(task: () => Promise<void>) {
    if (busy || !live()) return;
    busy = true;
    message('');
    error.hidden = true;
    panel.setAttribute('aria-busy', 'true');
    try { await task(); }
    catch (e) { fail(e); }
    finally {
      busy = false;
      panel.removeAttribute('aria-busy');
      if (live()) await refresh();
    }
  }

  function assignment(key: AgentKey) {
    const previous = assignments.get(key.id);
    if (previous && previous.id === key.task?.id) {
      previous.title.textContent = key.task ? 'Task · ' + taskLabels[key.task.status] : 'Assign task';
      previous.report.textContent = key.task?.note ?? '';
      return previous.form;
    }
    const form = document.createElement('details');
    form.className = 'agent-task';
    const title = document.createElement('summary');
    title.textContent = key.task ? 'Task · ' + taskLabels[key.task.status] : 'Assign task';
    const report = document.createElement('p');
    report.textContent = key.task?.note ?? '';
    const text = document.createElement('textarea');
    text.setAttribute('aria-label', 'Task for ' + key.name);
    text.placeholder = 'What should this agent review or work on?';
    text.maxLength = 1200;
    text.rows = 3;
    text.value = key.task?.text ?? '';
    const note = document.createElement('p');
    note.textContent = 'Only this key can read the task. Ask your agent to call read_task. Assigning work won’t start an agent.';
    const save = (value: string) => void run(async () => {
      await api.assignAgent(board!, key.id, value, key.task?.id ?? null);
      message(value ? 'Task assigned.' : 'Task cleared.');
    });
    const controls = document.createElement('div');
    const submit = button(key.task ? 'Replace task' : 'Save task', () => save(text.value.trim()));
    const validate = () => { submit.disabled = !text.value.trim() || text.value.trim() === key.task?.text; };
    text.oninput = validate;
    validate();
    controls.append(submit);
    if (key.task) controls.append(button('Clear task', () => save('')));
    form.append(title, report, text, note, controls);
    assignments.set(key.id, { id: key.task?.id, form, title, report });
    return form;
  }

  function keyRow(key: AgentKey) {
    const row = document.createElement('div');
    row.className = 'agent-row';
    const info = document.createElement('div');
    info.className = 'agent-key';
    const title = document.createElement('b');
    title.textContent = key.name + ' · ' + roleLabels[key.role];
    const dates = document.createElement('p');
    dates.textContent = (key.lastUsed ? 'Last used ' + date(key.lastUsed) : 'Never used') + ' · Expires ' + date(key.expires);
    info.append(title, dates);
    const revoke = button('Revoke', () => {
      if (!confirm('Revoke ' + key.name + '’s access and discard its pending suggestions?')) return;
      void run(async () => {
        await api.revokeAgent(board!, key.id);
        if (newId === key.id) clear();
        message(key.oauth ? 'Connection revoked.' : 'Key revoked.');
      });
    });
    revoke.className = 'agent-danger';
    row.append(info, revoke);
    const section = document.createElement('div');
    section.className = 'agent-access';
    section.append(row);
    if (!key.oauth) section.append(assignment(key));
    return section;
  }

  function changeRow(change: AgentChange, expanded: boolean) {
    const pending = change.status === 'pending';
    const row = document.createElement('details');
    row.className = 'agent-change';
    row.dataset.change = change.id;
    row.open = expanded;
    const summary = document.createElement('summary');
    const n = change.details.length;
    summary.textContent = change.name + ' · ' + (pending ? 'Awaiting review' : 'Applied') + ' · ' + n + (n === 1 ? ' item' : ' items');
    const time = document.createElement('p');
    time.textContent = (pending ? 'Review' : 'Undo') + ' by ' + date(change.expires);
    const details = agentDetails(change);
    const controls = document.createElement('div');
    const act = (action: 'approve' | 'reject' | 'undo') => void run(async () => {
      await api.reviewAgent(board!, change.id, action);
      message(action === 'approve' ? 'Changes applied.' : action === 'undo' ? 'Changes undone.' : 'Suggestion rejected.');
    });
    if (pending) controls.append(button('Approve', () => act('approve')), button('Reject', () => act('reject')));
    else controls.append(button('Undo', () => act('undo')));
    row.append(summary, time, details, controls);
    return row;
  }

  async function refresh() {
    if (!live() || busy) return;
    const ticket = ++generation;
    try {
      const result = await api.agents(board!);
      if (!live() || ticket !== generation || busy) return;
      const keysChanged = JSON.stringify(access?.keys) !== JSON.stringify(result.keys);
      access = result;
      const { endpoint, keys, changes } = result;
      clearTimeout(expiryTimer);
      const expires = Math.min(...keys.map(k => k.expires), ...changes.map(c => c.expires));
      if (Number.isFinite(expires)) {
        expiryTimer = window.setTimeout(refresh, Math.max(1000, Math.min(expires - Date.now() + 100, 86400_000)));
      }
      if (newId && !keys.some(k => k.id === newId)) clear();
      find('[data-setup]').hidden = find('[data-create]').hidden = !endpoint;
      find('[data-disabled]').hidden = !!endpoint;
      if (endpoint) mountClients(find('[data-clients]'), endpoint);
      find('[data-keys]').hidden = !keys.length;
      if (keysChanged) {
        const focused = document.activeElement;
        for (const id of assignments.keys()) if (!keys.some(k => k.id === id)) assignments.delete(id);
        find('[data-list]').replaceChildren(...keys.map(keyRow));
        if (focused instanceof HTMLTextAreaElement && panel.contains(focused)) focused.focus({ preventScroll: true });
      }
      find('[data-activity]').hidden = !changes.length;
      const expanded = new Set([...panel.querySelectorAll<HTMLElement>('[data-change][open]')].map(row => row.dataset.change));
      changes.sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending'));
      find('[data-changes]').replaceChildren(...changes.map(c => changeRow(c, expanded.has(c.id))));
      document.getElementById('share-btn')?.classList.toggle('agent-pending', changes.some(c => c.status === 'pending'));
      add.hidden = !!token || !form.hidden;
      // Replacing a reviewed row can leave keyboard focus on the underlying board.
      if (!pinned && !panel.contains(document.activeElement)) find('[data-close]').focus({ preventScroll: true });
    } catch (e) { fail(e); }
    finally { find('[data-loading]').hidden = true; }
  }

  find('.agent-board').textContent = 'Manage access to “' + session.boardName + '”';
  function showAccount() {
    find('.agent-account p').textContent = accountStatus();
    find('[data-sign-in]').hidden = !!account.user;
  }
  showAccount();
  find('[data-sign-in]').onclick = () => { close(); openAuth('signin'); };
  find('[data-close]').onclick = close;
  role.onchange = hint;
  add.onclick = showForm;
  find('[data-token]').onclick = () => void copy(token, 'Key');
  find('[data-reveal]').onclick = () => {
    const show = keyField.value !== token;
    keyField.value = show ? token : '••••••••••••••••••••';
    find('[data-reveal]').textContent = show ? 'Hide' : 'Show';
    if (show) keyField.select();
  };
  find('[data-done]').onclick = () => { clear(); add.hidden = false; add.focus(); message(''); };
  form.onsubmit = e => {
    e.preventDefault();
    void run(async () => {
      const result = await api.addAgent(board, input.value.trim(), role.value as AgentRole, Number(find<HTMLSelectElement>('[name="days"]').value));
      if (!live()) return;
      token = result.token;
      newId = result.key.id;
      form.hidden = true;
      secret.hidden = false;
      find('[data-token]').focus();
    });
  };
  panel.addEventListener('keydown', e => {
    e.stopPropagation();
    if (pinned && e.key === 'Escape') close();
  });
  modal.addEventListener('cancel', clear);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  events.addEventListener('board-leaving', close);
  events.addEventListener('fatal', close);
  events.addEventListener('agent-change', refresh);
  events.addEventListener('account', showAccount);
  window.addEventListener('pagehide', close);
  function dispose() {
    pinned = false;
    clearTimeout(expiryTimer);
    clear();
    wide.removeEventListener('change', expand);
    events.removeEventListener('board-leaving', close);
    events.removeEventListener('fatal', close);
    events.removeEventListener('agent-change', refresh);
    events.removeEventListener('account', showAccount);
    window.removeEventListener('pagehide', close);
    panel.remove();
    modal.remove();
  }
  modal.onclose = () => { if (!pinned && !modal.open) dispose(); };
  modal.append(panel);
  document.body.append(modal);
  modal.showModal();
  await refresh();
}
