import '@fontsource-variable/geist';
import './install.css';
import { installCommand, type Platform, type Release } from './commands';
import { appRequest, pairingKey, storedKey } from '../src/browser-install';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const get = $<HTMLAnchorElement>('get');
const chip = document.querySelector('select')!;
const targets = {
  mac: ['Mac', '.dmg', 'Apple silicon and Intel · macOS 12+', 'Open the disk image and drag Brainboard Browser into Applications.'],
  win: ['Windows', '-Setup.exe', 'Windows 10 or later · 64-bit', 'Open the installer, then choose Finish to connect.'],
  linux: ['Linux', '-amd64.deb', 'Ubuntu and Debian · 64-bit', 'Open the package in your software installer and choose Install.'],
};
let selected: Platform;
let release: Release | undefined;
function choose(os: Platform) {
  selected = os;
  const [name, suffix, requirements, step] = targets[os];
  const arm = chip.value === 'arm64';
  const source = os === 'mac' && release?.mac !== true;
  const command = release ? installCommand(os, arm, release, location.origin) : '';
  $('terminal').hidden = !command;
  $('curl').textContent = command;
  $('mac-copy').hidden = !source || !command;
  $('brew').hidden = os !== 'mac' || release?.origin !== 'https://brainboard.ink';
  $('copy-status').textContent = '';
  get.hidden = !release || source;
  if (get.hidden) get.removeAttribute('href');
  else get.href = '/downloads/Brainboard-Browser' + (os === 'linux' && arm ? '-arm64.deb' : suffix);
  get.querySelector('span')!.textContent = 'Download for ' + name;
  $('preview').hidden = os !== 'win' || release?.win === true;
  $('preview').textContent = 'Preview build · Windows may flag the unverified publisher.';
  if (release) {
    $('steps').hidden = !$('connected').hidden || (source && !command);
    $('requirements').textContent = source
      ? (command ? 'Builds and opens the app on your Mac. No admin password needed.' : 'Mac installation is temporarily unavailable.')
      : requirements;
    $('first').textContent = source ? 'Copy the command' : 'Install the app';
    $('install').textContent = source ? 'The Mac download is paused. This command builds the app from verified source files on your computer.' : step;
    $('second').textContent = source ? 'Paste in Terminal' : 'Open it once';
    $('launch').textContent = source ? 'Press Return. The installer checks the files, uses a temporary compiler (about 65 MB) and opens the app from your Applications folder.'
      : 'Launch Brainboard Browser and allow the connection. You’ll need Chrome, Edge or Chromium installed.';
    $('command-note').textContent = os === 'mac' ? 'Verifies the source, builds the app and opens it. Requires Chrome, Edge or Chromium.'
      : os === 'win' ? 'Paste into PowerShell to verify and start the installer.' : 'Verifies the package and installs it using apt.';
  }
  $('chip').hidden = os !== 'linux';
  for (const button of document.querySelectorAll('button[data-os]')) {
    button.setAttribute('aria-pressed', String(button.getAttribute('data-os') === os));
  }
}
for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-os]')) {
  button.onclick = () => choose(button.dataset.os as Platform);
}
chip.onchange = () => choose('linux');
for (const button of document.querySelectorAll<HTMLButtonElement>('.command button, #mac-copy')) {
  button.onclick = async () => {
    const code = button.id === 'mac-copy' ? $('curl') : button.previousElementSibling!;
    try {
      await navigator.clipboard.writeText(code.textContent!);
      $('copy-status').textContent = button.id === 'mac-copy' ? 'Copied. Open Terminal, paste and press Return.' : 'Command copied.';
    } catch {
      $<HTMLDetailsElement>('terminal').open = true;
      code.scrollIntoView({ block: 'center' });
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

void fetch('/downloads/release.json', { cache: 'no-store' }).then(r => r.json()).then(info => {
  release = info;
  choose(selected);
}).catch(() => { $('requirements').textContent = 'Couldn’t verify the installers. Reload to try again.'; });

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
