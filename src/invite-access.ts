import { icon } from './icons';
import { account, api, isOwner, session, type Invite, type InviteAccess } from './net';
import './invite-access.css';

export const accessOptions = {
  restricted: { title: 'Invited account only', icon: 'users', hint: 'The recipient must sign in with the account you choose. Send them the link yourself.' },
  pin: { title: 'Link + PIN', icon: 'passkey', hint: 'Anyone with this link and the six-digit PIN can join without signing in. You’ll get the PIN when you create the link.' },
  link: { title: 'Anyone with the link', icon: 'link', hint: 'Anyone who gets this link can join without signing in, even if someone forwards it.' },
} satisfies Record<InviteAccess, { title: string; icon: string; hint: string }>;

export function createInviteForm(boardId: string, created: (invite: Invite & { pin?: string }) => void) {
  const form = document.createElement('form');
  form.className = 'invite-form';
  form.autocomplete = 'off';
  form.innerHTML = `
    <fieldset>
      <legend>Who can open this link?</legend>
      <div class="access-options">
        ${Object.entries(accessOptions).map(([value, { title, icon: symbol }]) => `
          <label>${icon(symbol, 18)}<span>${title}</span>
            <input type="radio" name="access" value="${value}" ${value === 'restricted' ? 'checked' : ''}>
          </label>`).join('')}
      </div>
      <p class="small muted" data-access-hint></p>
      <div class="invite-recipient">
        <div class="recipient-fields">
          <select name="friend" aria-label="Choose a friend" hidden><option value="">Choose a friend</option></select>
          <input name="recipient" maxlength="200" placeholder="Email or account ID" aria-label="Email or account ID" autocapitalize="none" spellcheck="false">
        </div>
        <p class="small muted">Brainboard doesn’t verify email addresses. Ask the recipient to confirm their account ID in Friends.</p>
        <div data-recipient-check hidden role="status">
          <b></b><span></span>
          <p class="small">Check the ID before sharing. This account will see the board under Shared with you.</p>
        </div>
      </div>
      <div class="invite-actions">
        <select name="role" aria-label="Permission"><option value="viewer">Can view</option><option value="editor">Can edit</option></select>
        <input name="label" maxlength="40" placeholder="Private label (optional)" aria-label="Private link label">
        <button class="primary" type="submit">${icon('link', 16)}<span>Create link</span></button>
      </div>
    </fieldset>
    <p role="alert" class="small" hidden></p>`;

  const fields = form.querySelector('fieldset')!;
  const friend = form.querySelector<HTMLSelectElement>('[name=friend]')!;
  const recipient = form.querySelector<HTMLInputElement>('[name=recipient]')!;
  const check = form.querySelector<HTMLElement>('[data-recipient-check]')!;
  const submit = form.querySelector('button')!;
  const error = form.querySelector<HTMLElement>('[role=alert]')!;
  const active = () => form.isConnected && !form.closest('[hidden]') && session.boardId === boardId && isOwner();
  const access = () => form.querySelector<HTMLInputElement>('[name=access]:checked')!.value as InviteAccess;
  let match: { email: string; id: string } | undefined;

  function resetCheck() {
    match = undefined;
    error.hidden = check.hidden = true;
    submit.querySelector('span')!.textContent = 'Create link';
    const mode = access();
    form.querySelector<HTMLElement>('[data-access-hint]')!.textContent = accessOptions[mode].hint;
    form.querySelector<HTMLElement>('.invite-recipient')!.hidden = mode !== 'restricted';
    recipient.required = mode === 'restricted' && !friend.value;
  }

  form.oninput = e => {
    if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) return;
    if (e.target.name === 'label' || e.target.name === 'role') return;
    if (e.target === recipient) friend.value = '';
    if (e.target === friend && friend.value) recipient.value = '';
    resetCheck();
  };
  resetCheck();
  if (account.user) void api.friends().then(people => {
    for (const p of people) {
      if (p.status === 'friends') friend.add(new Option(`${p.name} · ${p.id}`, p.id));
    }
    friend.hidden = friend.options.length === 1;
  }).catch(() => { /* An account ID can still be entered directly. */ });

  form.onsubmit = async event => {
    event.preventDefault();
    if (fields.disabled || !active()) return;
    const data = new FormData(form);
    const mode = access();
    const friendId = mode === 'restricted' ? friend.value || undefined : undefined;
    const contact = mode === 'restricted' && !friendId ? recipient.value.trim() : '';
    const email = contact.includes('@') ? contact : '';
    const role = data.get('role') === 'editor' ? 'editor' : 'viewer';
    fields.disabled = true;
    error.hidden = true;
    try {
      // Email is only a lookup. Bind approval to the exact account the owner saw.
      if (email && match?.email !== email) {
        const result = await api.resolveInviteAccount(boardId, email);
        if (!active() || recipient.value.trim() !== email) return;
        match = { email, id: result.id };
        check.querySelector('b')!.textContent = result.name;
        check.querySelector('span')!.textContent = 'Account ID · ' + result.id;
        check.hidden = false;
        submit.querySelector('span')!.textContent = 'Confirm account';
        check.scrollIntoView({ block: 'nearest' });
        return;
      }
      const accountId = email ? match?.id : contact || undefined;
      const invite = await api.createInvite(boardId, {
        access: mode, role, label: String(data.get('label') ?? ''), email, friendId, accountId,
      });
      if (!active()) return;
      form.reset();
      resetCheck();
      created(invite);
    } catch (err) {
      resetCheck();
      error.textContent = (err as Error).message;
      error.hidden = false;
      error.scrollIntoView({ block: 'nearest' });
    } finally {
      fields.disabled = false;
      if (active()) submit.focus({ preventScroll: true });
    }
  };
  return form;
}

/** Keep this one-time PIN out of URLs, toasts, and the refreshable member list. */
export function showInvitePin(sheet: HTMLElement, url: string, pin: string, replaced = false) {
  const dialog = document.createElement('dialog');
  dialog.dataset.pinResult = '';
  dialog.setAttribute('aria-labelledby', 'invite-pin-title');
  dialog.innerHTML = `
    <h2 id="invite-pin-title">${replaced ? 'New PIN for this link' : 'Link and PIN ready'}</h2>
    <p>${replaced ? 'The link is unchanged. The old PIN has expired. ' : ''}Send the link and PIN separately. This is the only time you’ll see the PIN.</p>
    <code data-pin></code>
    <div class="pin-copy">
      <button type="button" data-copy-link>${icon('link', 16)}Copy link</button>
      <button type="button" data-copy-pin>${icon('copy', 16)}Copy PIN</button>
    </div>
    <p role="status"></p>
    <input hidden readonly autocomplete="off" aria-label="Copy manually">
    <button type="button" class="primary">Done</button>`;
  const field = dialog.querySelector('input')!;
  const message = dialog.querySelector('p[role=status]')!;
  dialog.querySelector('code')!.textContent = pin;
  async function copy(value: string, label: string) {
    field.hidden = true;
    try {
      await navigator.clipboard.writeText(value);
      message.textContent = label + ' copied.';
    } catch {
      field.value = value;
      field.hidden = false;
      field.select();
      message.textContent = 'Copy the selected ' + label + ' manually.';
    }
  }
  dialog.querySelector<HTMLButtonElement>('[data-copy-link]')!.onclick = () => void copy(url, 'Link');
  dialog.querySelector<HTMLButtonElement>('[data-copy-pin]')!.onclick = () => void copy(pin, 'PIN');
  dialog.querySelector<HTMLButtonElement>('.primary')!.onclick = () => dialog.close();
  dialog.onkeydown = e => e.stopPropagation();
  dialog.onclose = () => dialog.remove();
  sheet.append(dialog);
  dialog.showModal();
}
