// Pairing is local to this device. The site origin and key are written into the download in the browser.
import type { createBoardBrowser } from './board-browser';

type Browser = ReturnType<typeof createBoardBrowser>;
const storageKey = 'bb-local-chrome';
let remembered = '';
try { remembered = localStorage.getItem(storageKey) ?? ''; } catch { /* memory only */ }

export function rememberBrowser(code: string) {
  remembered = code;
  try {
    if (code) localStorage.setItem(storageKey, code);
    else localStorage.removeItem(storageKey);
  } catch { /* memory only */ }
}

export function initBrowserSetup(browser: Browser, refresh: () => void) {
  const dialog = document.createElement('dialog');
  dialog.className = 'auth-card bw-pair';
  dialog.setAttribute('aria-label', 'Full browser');
  dialog.innerHTML = `
    <form class="auth-form">
      <h2>Full browser</h2>
      <p>Run Chrome on this device inside the board. Each person who takes control needs their own helper. Viewers can just watch.</p>
      <button type="button" class="auth-submit" data-download>Download browser helper</button>
      <p>With Chrome and Node.js 22.18+ installed, unzip the download and run <b>Start Browser</b>. Keep the launcher running while you browse.</p>
      <details>
        <summary>Use a pairing code</summary>
        <p>From a Brainboard checkout, run</p>
        <code></code>
        <label class="auth-field">Pairing code<input type="password" autocomplete="off" spellcheck="false" /></label>
      </details>
      <p role="status"></p>
      <button class="auth-passkey" type="submit">Connect Chrome</button>
      <button class="auth-submit" data-forget type="button" hidden>Forget pairing</button>
      <button class="auth-submit" data-cancel type="button">Cancel</button>
    </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form')!;
  const input = form.querySelector('input')!;
  const connect = form.querySelector<HTMLButtonElement>('[type=submit]')!;
  const download = form.querySelector<HTMLButtonElement>('[data-download]')!;
  const forget = form.querySelector<HTMLButtonElement>('[data-forget]')!;
  const status = form.querySelector<HTMLElement>('[role=status]')!;
  const details = form.querySelector('details')!;
  form.querySelector('code')!.textContent = 'npm run browser -- --origin=' + location.origin;
  let next: (() => void) | undefined;
  let connecting = false;
  function busy(on: boolean) {
    connecting = on;
    download.disabled = connect.disabled = input.disabled = on;
    forget.hidden = on || !remembered;
  }
  function pair(code: string) {
    if (connecting) return;
    busy(true);
    status.textContent = 'Connecting to Chrome…';
    const finish = (message?: string) => {
      busy(false);
      if (message) {
        status.textContent = message;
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
    catch { finish('Couldn’t reach the helper. Start it on this device and try again.'); }
  }
  function cancel() {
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
  download.addEventListener('click', async () => {
    busy(true);
    try {
      const { downloadBrowserHelper } = await import('./browser-download');
      if (!dialog.open) return;
      const code = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      downloadBrowserHelper(location.origin, code);
      rememberBrowser(code);
      input.value = '';
      details.open = false;
      refresh();
      status.textContent = 'Run Start Browser on this device, then click Connect Chrome. Keep this device’s pairing file private.';
    } catch {
      status.textContent = 'Download failed. Try again or use a pairing code.';
    } finally { busy(false); }
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const code = input.value.trim() || remembered;
    if (!code) {
      details.open = true;
      status.textContent = 'Download the helper first or enter a pairing code.';
      input.focus();
      return;
    }
    input.value = '';
    pair(code);
  });
  return {
    cancel,
    get paired() { return !!remembered; },
    connect(done: () => void) {
      if (browser.connected) { done(); return; }
      if (connecting) return;
      next = done;
      status.textContent = '';
      details.open = false;
      input.value = '';
      if (remembered) pair(remembered);
      else dialog.showModal();
    },
  };
}
