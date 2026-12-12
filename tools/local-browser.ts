// Run on the person driving the board's computer. The board server never launches this browser.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { parseArgs } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright-core';
import { WebSocket, WebSocketServer } from 'ws';
import { httpUrl, MAX_URL } from '../src/browser-address.ts';

const { values } = parseArgs({ options: {
  origin: { type: 'string', default: 'http://bb.localhost' },
  port: { type: 'string', default: '5318' },
} });
const board = httpUrl(values.origin);
if (!board || board.href !== board.origin + '/') throw new Error('Pass --origin with a single HTTP(S) origin, including its port.');
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid --port');
const host = '127.0.0.1';
const code = randomBytes(16).toString('hex');
const server = new WebSocketServer({
  host, port, path: '/', maxPayload: 64 * 1024,
  verifyClient: ({ req }: { req: IncomingMessage }) => req.headers.host === host + ':' + port && req.headers.origin === board.origin,
});
server.on('listening', () => {
  console.log(`Brainboard local browser for ${board.origin} on ws://${host}:${port}`);
  console.log(`Pairing code: ${code}`);
});
server.on('error', err => { console.error('Local browser unavailable:', err.message); process.exitCode = 1; });

function shutdown() {
  server.close();
  for (const socket of server.clients) socket.terminate();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
process.once('SIGHUP', shutdown);

function send(socket: WebSocket, value: object) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

function fail(socket: WebSocket, message: string) {
  send(socket, { t: 'error', message });
}

const specialKeys = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Enter', 'Backspace', 'Tab', 'Delete', 'Escape',
  'Home', 'End', 'PageDown', 'PageUp', 'Space', 'Insert',
]);
const bounds = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));
const navigation = { waitUntil: 'commit' as const, timeout: 15_000 };

async function control(page: Page, msg: Record<string, unknown>) {
  switch (msg.a) {
    case 'nav': {
      const url = typeof msg.url === 'string' && msg.url.length <= MAX_URL && httpUrl(msg.url);
      if (!url) throw new Error('Invalid address');
      await page.goto(url.href, navigation);
      break;
    }
    case 'back': await page.goBack(navigation); break;
    case 'fwd': await page.goForward(navigation); break;
    case 'reload': await page.reload(navigation); break;
    case 'resize':
      if (typeof msg.w === 'number' && typeof msg.h === 'number' && Number.isFinite(msg.w) && Number.isFinite(msg.h)) {
        await page.setViewportSize({ width: bounds(msg.w, 320, 1920), height: bounds(msg.h, 160, 1200) });
      }
      break;
    case 'pointer': {
      const { x, y, type } = msg;
      const area = page.viewportSize();
      if (!area || typeof x !== 'number' || typeof y !== 'number' || x < 0 || x > 1 || y < 0 || y > 1) return;
      await page.mouse.move(x * (area.width - 1), y * (area.height - 1));
      const button = msg.button === 2 ? 'right' : msg.button === 1 ? 'middle' : 'left';
      if (type === 'down') await page.mouse.down({ button });
      if (type === 'up') await page.mouse.up({ button });
      break;
    }
    case 'wheel':
      if (typeof msg.dx === 'number' && typeof msg.dy === 'number') {
        await page.mouse.wheel(bounds(msg.dx, -10000, 10000), bounds(msg.dy, -10000, 10000));
      }
      break;
    case 'text':
      if (typeof msg.text === 'string' && msg.text.length <= 16_384) await page.keyboard.insertText(msg.text);
      break;
    case 'key': {
      const key = msg.key;
      if (typeof key !== 'string' || !(specialKeys.has(key) || key.length === 1)) return;
      const keys = [];
      if (msg.ctrl) keys.push('Control');
      if (msg.meta) keys.push('Meta');
      if (msg.shift) keys.push('Shift');
      if (msg.alt) keys.push('Alt');
      keys.push(key);
      await page.keyboard.press(keys.join('+'));
      break;
    }
  }
}

async function openPage(browser: Browser, socket: WebSocket) {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 640 }, acceptDownloads: false, serviceWorkers: 'block',
  });
  const page = await context.newPage();
  // Keep the navigation history of one isolated browsing context, including redirects and SPA transitions.
  const session = await context.newCDPSession(page);
  let lastPage = '';
  async function report() {
    const { entries, currentIndex } = await session.send('Page.getNavigationHistory');
    const entry = entries[currentIndex];
    if (!entry || !httpUrl(entry.url)) return;
    const state = {
      t: 'page', url: entry.url, title: entry.title.slice(0, 240),
      back: !!httpUrl(entries[currentIndex - 1]?.url ?? ''), fwd: currentIndex < entries.length - 1,
    };
    const value = JSON.stringify(state);
    if (value !== lastPage) { lastPage = value; send(socket, state); }
  }
  let presented = 0;
  function deliver(frame: Buffer) {
    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount >= 1024 * 1024) return;
    presented++;
    socket.send(frame);
  }
  const update = () => { void report().catch(() => {}); };
  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame()) return;
    if (!httpUrl(frame.url())) {
      fail(socket, 'Only HTTP and HTTPS pages are supported.');
      socket.close(1008, 'Unsupported page');
      return;
    }
    update();
  });
  page.on('load', () => {
    update();
    // Very fast first navigations can finish while Chrome is reconfiguring the initial viewport.
    // Deliver one still if the loaded page never issues another paint.
    const frame = presented;
    setTimeout(async () => {
      if (frame !== presented || page.isClosed() || !httpUrl(page.url())) return;
      const still = await page.screenshot({ type: 'jpeg', quality: 78, timeout: 3000 }).catch(() => null);
      if (still && frame === presented) deliver(still);
    }, 350).unref();
  });
  page.on('close', () => socket.close(1000, 'Browser tab closed'));
  page.on('crash', () => socket.close(1011, 'Browser tab crashed'));
  page.on('filechooser', chooser => void chooser.setFiles([]).catch(() => {}));
  page.on('download', download => void download.cancel().catch(() => {}));
  await context.route('**/*', route => {
    const req = route.request();
    if (req.isNavigationRequest() && !httpUrl(req.url())) return route.abort();
    return route.continue();
  });
  page.on('popup', async popup => {
    const url = httpUrl(popup.url());
    await popup.close().catch(() => {});
    if (url) await page.goto(url.href, navigation).catch(() => fail(socket, 'Couldn’t open the link.'));
  });

  await page.screencast.start({
    size: { width: 1920, height: 1200 }, quality: 78,
    onFrame({ data }) { deliver(data); },
  });
  return page;
}

let active: WebSocket | undefined;
server.on('connection', socket => {
  let browser: Browser | undefined;
  let page: Page | undefined;
  let queue = Promise.resolve();
  const timer = setTimeout(() => socket.close(1008, 'Pairing timeout'), 10_000);
  socket.on('error', () => socket.terminate());
  socket.on('close', () => {
    clearTimeout(timer);
    if (active === socket) active = undefined;
    void browser?.close().catch(() => {});
  });
  socket.on('message', async (raw, binary) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(String(raw)); } catch { socket.close(1008, 'Expected JSON'); return; }
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!msg || typeof msg !== 'object' || binary) { socket.close(1008); return; }
    if (active !== socket) {
      const supplied = typeof msg.code === 'string' ? Buffer.from(msg.code) : Buffer.alloc(0);
      if (msg.a !== 'pair' || supplied.length !== code.length || !timingSafeEqual(supplied, Buffer.from(code))) {
        socket.close(1008, 'Invalid pairing code');
        return;
      }
      if (active) { socket.close(1008, 'Local browser already in use'); return; }
      active = socket;
      clearTimeout(timer);
      try {
        browser = await chromium.launch({
          channel: 'chrome', headless: true, chromiumSandbox: true, args: ['--mute-audio'],
          handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
        });
        if (socket.readyState !== WebSocket.OPEN) { await browser.close(); return; }
        browser.on('disconnected', () => socket.close(1011, 'Browser closed'));
        page = await openPage(browser, socket);
        send(socket, { t: 'ready' });
      } catch {
        fail(socket, 'Couldn’t start an isolated browser. Check that Google Chrome is installed.');
        socket.close(1011, 'Could not start Chrome');
      }
      return;
    }
    if (!page) return;
    const tab = page;
    queue = queue.then(() => control(tab, msg)).catch(() => fail(socket, 'Couldn’t complete that action. Check the address or try again.'));
  });
});
