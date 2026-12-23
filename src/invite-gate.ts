import { accountStatus, openAuth, signOut } from './account';
import { paintLogos } from './brand';
import { api, events, InviteGateError } from './net';
import './invite-gate.css';

const prompts = {
  signin: {
    title: 'Sign in to open this board',
    hint: 'Only the account invited by the board owner can open this link.',
    action: 'Sign in',
  },
  account: {
    title: 'This account wasn’t invited',
    hint: 'Sign out and switch to the invited account, or ask the owner for a new invitation.',
    action: 'Sign out',
  },
  pin: {
    title: 'Enter the board PIN',
    hint: 'Use the six-digit PIN the owner shared with you separately.',
    action: 'Open board',
  },
};

// Each step asks the server for the board again. A successful login may still
// belong to a different account, or the owner may have revoked the invitation.
export async function resolveInvite(boardId: string) {
  for (;;) {
    try { return await api.me(boardId); }
    catch (error) {
      if (!(error instanceof InviteGateError)) throw error;
      await waitForAccess(boardId, error.required);
    }
  }
}

function waitForAccess(boardId: string, required: InviteGateError['required']) {
  const overlay = document.getElementById('overlay')!;
  const { title, hint, action } = prompts[required];
  overlay.innerHTML = `
    <form class="panel sheet invite-gate" data-required="${required}" method="dialog" role="dialog" aria-modal="true"
          aria-labelledby="gate-title" aria-describedby="gate-hint" novalidate>
      <span class="logo big" aria-hidden="true"></span>
      <h2 id="gate-title">${title}</h2>
      ${required === 'pin' ? '' : '<p class="join-account"></p>'}
      <p class="muted" id="gate-hint">${hint}</p>
      ${required === 'pin' ? `<label class="field"><span>Board PIN</span>
        <input id="invite-pin" name="pin" type="password" inputmode="numeric" autocomplete="one-time-code"
               pattern="[0-9]{6}" maxlength="6" required aria-describedby="gate-hint gate-error" />
      </label>` : ''}
      <p role="alert" id="gate-error" hidden></p>
      <button type="submit" class="primary">${action}</button>
      <a class="link" href="/">Back to Brainboard</a>
    </form>`;
  const form = overlay.querySelector('form')!;
  const status = form.querySelector('.join-account');
  if (status) status.textContent = accountStatus();
  const input = form.querySelector('input');
  const submit = form.querySelector('button')!;
  const error = form.querySelector<HTMLElement>('#gate-error')!;
  paintLogos(overlay);
  overlay.hidden = false;
  document.body.classList.add('loaded');
  (input ?? submit).focus();

  return new Promise<void>(resolve => {
    function retry() {
      if (!form.isConnected) return;
      events.removeEventListener('account', retry);
      if (input) input.value = '';
      form.remove();
      overlay.hidden = true;
      resolve();
    }
    events.addEventListener('account', retry);
    if (input) {
      input.oninput = () => { error.hidden = true; input.removeAttribute('aria-invalid'); };
    }
    form.onsubmit = async event => {
      event.preventDefault();
      if (required === 'signin') return openAuth('signin');
      if (required === 'account') return signOut();
      if (!input || submit.disabled) return;
      const fail = (message: string) => {
        error.textContent = message;
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        input.select();
      };
      if (!input.validity.valid) return fail('Enter all six digits of the PIN.');
      submit.disabled = true;
      submit.textContent = 'Checking…';
      input.readOnly = true;
      error.hidden = true;
      try {
        await api.unlockInvite(boardId, input.value);
        retry();
      } catch (e) {
        if (!form.isConnected) return;
        submit.disabled = input.readOnly = false;
        submit.textContent = action;
        fail(e instanceof Error ? e.message : 'Couldn’t check the PIN. Please try again.');
      }
    };
  });
}
