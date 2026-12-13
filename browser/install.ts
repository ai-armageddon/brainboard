import '@fontsource-variable/geist';
import './install.css';
import { appRequest, pairingKey, storedKey } from '../src/browser-install';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const get = $<HTMLAnchorElement>('get');
const chip = document.querySelector('select')!;
const targets = {
  mac: ['Mac', '.dmg', 'Apple silicon and Intel · macOS 12+', 'Open the disk image and drag Brainboard Browser into Applications.'],
  win: ['Windows', '-Setup.exe', 'Windows 10 or later · 64-bit', 'Open the installer, then choose Finish to connect.'],
  linux: ['Linux', '-amd64.deb', 'Ubuntu and Debian · 64-bit', 'Open the package in your software installer and choose Install.'],
};
type OS = keyof typeof targets;
let selected: OS;
let release: { mac: boolean; win: boolean; origin: string } | undefined;
function choose(os: OS) {
  selected = os;
  const [name, suffix, requirements, step] = targets[os];
  get.href = '/downloads/Brainboard-Browser' + (os === 'linux' && chip.value === 'arm64' ? '-arm64.deb' : suffix);
  get.querySelector('span')!.textContent = 'Download for ' + name;
  $('requirements').textContent = requirements;
  $('brew').hidden = os !== 'mac' || release?.origin !== 'https://brainboard.ink';
  $('curl').textContent = `${os === 'win' ? 'curl.exe' : 'curl'} -fLO "${get.href}"`;
  $('copy-status').textContent = '';
  $('install').textContent = step;
  const preview = $('preview');
  preview.hidden = os === 'linux' || !!release?.[os];
  preview.textContent = os === 'mac' ? 'Preview build · Apple has not notarized this installer yet.'
    : 'Preview build · Windows may flag the unverified publisher.';
  $('chip').hidden = os !== 'linux';
  for (const button of document.querySelectorAll('button[data-os]')) {
    button.setAttribute('aria-pressed', String(button.getAttribute('data-os') === os));
  }
}
for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-os]')) {
  button.onclick = () => choose(button.dataset.os as OS);
}
chip.onchange = () => choose('linux');
for (const button of document.querySelectorAll<HTMLButtonElement>('.command button')) {
  button.onclick = async () => {
    const code = button.previousElementSibling!;
    try {
      await navigator.clipboard.writeText(code.textContent!);
      $('copy-status').textContent = 'Command copied.';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      $('copy-status').textContent = 'Command selected. Use your usual copy shortcut.';
    }
  };
}
choose(/Win/i.test(navigator.platform) ? 'win' : /Linux/i.test(navigator.platform) ? 'linux' : 'mac');
if (/Android|iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
  $('intro').textContent = 'You can watch on this device without installing anything. To drive the browser, open this page on your computer.';
}

void fetch('/downloads/release.json').then(r => r.json()).then(info => {
  release = info;
  choose(selected);
}).catch(() => { /* Keep the preview notice when the release status is unavailable. */ });

const status = $('connection');
const fragment = location.hash.slice(1);
const fromBoard = fragment === 'from-board';
if (fragment) history.replaceState(null, '', location.pathname);
function report(message: string) {
  status.hidden = false;
  status.textContent = message;
}
async function connect(ticket: string | null = null) {
  let code = storedKey();
  if (!ticket && !code && fragment !== 'running') return;
  try {
    if (ticket) {
      report('Connecting this browser…');
      code = await appRequest('claim', ticket);
      localStorage.setItem(pairingKey, code);
    } else {
      if (!code) throw new Error();
      await appRequest('status', code);
    }
  } catch {
    if (ticket || fragment === 'running') {
      report('Allow local connections and try again. If another browser connected first, use its private code.');
      const retry = document.createElement('button');
      retry.textContent = 'Try again';
      retry.onclick = () => void connect(ticket);
      status.append(' ', retry);
    }
    else if (code) report('Already installed? Open Brainboard Browser from your apps to reconnect.');
    return;
  }
  $('steps').hidden = $('download').hidden = true;
  $('connected').hidden = false;
  $('intro').textContent = 'Your board will connect when you return. You can close this tab.';
  if (fromBoard) {
    document.querySelector<HTMLAnchorElement>('#connected a')!.hidden = true;
    $('return').hidden = false;
    $('return').onclick = () => window.close();
  }
  report('Connected on this computer');
  $('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(code);
      report('Private code copied. Paste it in Full browser → Connect another browser. Keep it private.');
    } catch { report('Allow clipboard access to copy your private code.'); }
  };
  $('quit').onclick = async () => {
    try { await appRequest('quit', code); } catch { report('Couldn’t reach the app.'); return; }
    localStorage.removeItem(pairingKey);
    $('connected').hidden = true;
    report('App closed. Open it from your apps to reconnect.');
    $('intro').textContent = '';
  };
}
// The desktop app redeems its ticket in a separate tab. Update the original download
// page once, without polling the desktop app while the visitor reads the instructions.
window.addEventListener('storage', e => {
  if (e.key !== pairingKey) return;
  if (e.newValue) void connect();
  else location.reload();
});
void connect(new URLSearchParams(fragment).get('connect'));
