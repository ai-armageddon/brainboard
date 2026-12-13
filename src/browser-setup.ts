import type { createBoardBrowser } from './board-browser';
import { pairingKey, storedKey } from './browser-install';
import { icon } from './icons';

type Browser = ReturnType<typeof createBoardBrowser>;
let remembered = storedKey();

function rememberBrowser(code: string) {
  remembered = code;
  try {
    if (code) localStorage.setItem(pairingKey, code);
    else localStorage.removeItem(pairingKey);
  } catch { /* memory only */ }
}

export function initBrowserSetup(browser: Browser, refresh: () => void) {
  const dialog = document.createElement('dialog');
  dialog.className = 'auth-card bw-pair bw-install';
  dialog.setAttribute('aria-label', 'Full browser');
  dialog.innerHTML = `
    <form class="auth-form">
      <button class="auth-x" data-cancel type="button" aria-label="Cancel">${icon('close', 18)}</button>
      <span class="bw-install-symbol">${icon('globe', 26)}</span>
      <h2>Full browser</h2>
      <p>Open sites directly on your board with Brainboard Browser. Only the person browsing needs the app.</p>
      <a class="auth-passkey" href="/browser/" target="_blank" rel="noopener noreferrer">${icon('download', 18)} Get Brainboard Browser</a>
      <p>Already installed? Open Brainboard Browser from your apps. This board connects automatically.</p>
      <p role="status"></p>
      <button class="auth-submit" data-retry type="button" hidden>Try again</button>
      <details>
        <summary>Connect another browser</summary>
        <label class="auth-field">Pairing code<input type="password" autocomplete="off" spellcheck="false" /></label>
        <button class="auth-submit" type="submit">Connect Chrome</button>
      </details>
      <button class="auth-submit" data-forget type="button" hidden>Forget pairing</button>
    </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form')!;
  const input = form.querySelector('input')!;
  const connect = form.querySelector<HTMLButtonElement>('[type=submit]')!;
  const retry = form.querySelector<HTMLButtonElement>('[data-retry]')!;
  const forget = form.querySelector<HTMLButtonElement>('[data-forget]')!;
  const status = form.querySelector<HTMLElement>('[role=status]')!;
  const details = form.querySelector('details')!;
  // Only a deliberate first click on Full browser should take someone off the board.
  // Keep the dialog as a fallback for popup blockers and manual pairing.
  const shownKey = 'bb-browser-install-shown';
  let shown = false;
  try { shown = sessionStorage.getItem(shownKey) === '1'; } catch { /* memory only */ }
  function offerDownload() {
    if (remembered || shown || connecting) return;
    shown = true;
    try { sessionStorage.setItem(shownKey, '1'); } catch { /* memory only */ }
    window.open('/browser/#from-board', '_blank', 'noopener,noreferrer');
  }
  let next: (() => void) | undefined;
  let connecting = false;
  let attempt = 0;
  function busy(on: boolean) {
    connecting = on;
    retry.disabled = connect.disabled = input.disabled = on;
    retry.hidden = forget.hidden = !remembered;
  }
  function pair(code: string, quiet = false) {
    if (connecting || !next) return;
    const id = ++attempt;
    busy(true);
    status.textContent = 'Connecting…';
    const finish = (message?: string) => {
      if (id !== attempt) return;
      busy(false);
      if (message) {
        status.textContent = message;
        if (quiet) { next = undefined; return; }
        if (!dialog.open && next) dialog.showModal();
        return;
      }
      rememberBrowser(code);
      const done = next;
      next = undefined;
      dialog.close();
      done?.();
    };
    try { browser.pair(code, finish); }
    catch { finish('Open Brainboard Browser on this computer and try again.'); }
  }
  function cancel() {
    attempt++;
    next = undefined;
    input.value = '';
    browser.cancelPair();
    busy(false);
    dialog.close();
  }
  dialog.addEventListener('cancel', e => { e.preventDefault(); cancel(); });
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.querySelector('[data-cancel]')!.addEventListener('click', cancel);
  forget.addEventListener('click', () => { rememberBrowser(''); cancel(); refresh(); });
  retry.addEventListener('click', () => pair(remembered));
  form.addEventListener('submit', e => {
    e.preventDefault();
    const code = input.value.trim();
    if (!code) { input.focus(); return; }
    input.value = '';
    pair(code);
  });
  function installed() {
    if (dialog.open && remembered && !document.hidden) pair(remembered);
  }
  window.addEventListener('storage', e => {
    if (e.key !== pairingKey) return;
    remembered = e.newValue ?? '';
    if (!connecting) busy(false);
    refresh();
    if (remembered) installed();
  });
  document.addEventListener('visibilitychange', installed);
  return {
    cancel, offerDownload,
    get paired() { return !!remembered; },
    connect(done: () => void, quiet = false) {
      if (browser.connected) { done(); return; }
      if (connecting || (quiet && !remembered)) return;
      next = done;
      status.textContent = '';
      details.open = false;
      input.value = '';
      busy(false);
      if (remembered) pair(remembered, quiet);
      else dialog.showModal();
    },
  };
}
