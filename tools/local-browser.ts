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
const suppliedCode = process.env.BRAINBOARD_PAIR_CODE;
if (suppliedCode !== undefined && !/^[a-fA-F0-9]{32}$/.test(suppliedCode)) throw new Error('BRAINBOARD_PAIR_CODE must contain 32 hexadecimal characters.');
const code = suppliedCode ?? randomBytes(16).toString('hex');
delete process.env.BRAINBOARD_PAIR_CODE; // Keep the launcher's secret out of Chrome's environment.
const server = new WebSocketServer({
  host, port, path: '/', maxPayload: 64 * 1024,
  verifyClient: ({ req }: { req: IncomingMessage }) => req.headers.host === host + ':' + port && req.headers.origin === board.origin,
});
server.on('listening', () => {
  console.log(`Brainboard local browser for ${board.origin} on ws://${host}:${port}`);
  if (!suppliedCode) console.log(`Pairing code: ${code}`);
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

type Command = Record<string, unknown>;

async function movePointer(page: Page, { x, y }: Command) {
  const area = page.viewportSize();
  if (!area || typeof x !== 'number' || typeof y !== 'number' || x < 0 || x > 1 || y < 0 || y > 1) return false;
  await page.mouse.move(x * (area.width - 1), y * (area.height - 1));
  return true;
}

async function control(page: Page, msg: Command) {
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
      if (!await movePointer(page, msg)) return;
      const button = msg.button === 2 ? 'right' : msg.button === 1 ? 'middle' : 'left';
      const clickCount = msg.count === 2 || msg.count === 3 ? msg.count : 1;
      if (msg.type === 'down') await page.mouse.down({ button, clickCount });
      if (msg.type === 'up') await page.mouse.up({ button, clickCount });
      break;
    }
    case 'wheel':
      if (typeof msg.dx === 'number' && typeof msg.dy === 'number') {
        if (msg.x !== undefined) await movePointer(page, msg);
        await page.mouse.wheel(bounds(msg.dx, -10000, 10000), bounds(msg.dy, -10000, 10000));
      }
      break;
    case 'scroll':
      if (typeof msg.fraction === 'number' && Number.isFinite(msg.fraction)) {
        const fraction = Math.min(1, Math.max(0, msg.fraction));
        await page.waitForLoadState('domcontentloaded', { timeout: 3500 });
        await page.evaluate(`window.scrollTo({ top: Math.max(0, document.scrollingElement.scrollHeight - innerHeight) * ${fraction}, behavior: 'instant' })`);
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
  let reportId = 0;
  async function report() {
    const id = ++reportId;
    const [{ entries, currentIndex }, { cssLayoutViewport, cssContentSize }] = await Promise.all([
      session.send('Page.getNavigationHistory'), session.send('Page.getLayoutMetrics'),
    ]);
    if (id !== reportId) return;
    const extent = Math.max(0, cssContentSize.height - cssLayoutViewport.clientHeight);
    const scroll = extent ? Math.min(1, Math.max(0, cssLayoutViewport.pageY / extent)) : 0;
    const entry = entries[currentIndex];
    if (!entry || !httpUrl(entry.url)) return;
    const state = {
      t: 'page', url: entry.url, title: entry.title.slice(0, 240), scroll,
      back: !!httpUrl(entries[currentIndex - 1]?.url ?? ''), fwd: currentIndex < entries.length - 1,
    };
    const value = JSON.stringify(state);
    if (value !== lastPage) { lastPage = value; send(socket, state); }
  }
  const update = (navigated = false) => {
    // Reopening the same address still needs to acknowledge the driver's navigation.
    if (navigated) lastPage = '';
    void report().catch(() => {});
  };
  let presented = 0;
  let reportTimer: NodeJS.Timeout | undefined;
  let frameTimer: NodeJS.Timeout | undefined;
  let newest: Buffer | undefined;
  function flushFrame() {
    frameTimer = undefined;
    if (!newest || socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount < 1024 * 1024) {
      socket.send(newest);
      presented++;
      newest = undefined;
    }
    // Cap the loopback stream at 30 fps. Keep the last changed frame even after a busy render.
    frameTimer = setTimeout(flushFrame, 33).unref();
    if (!reportTimer) reportTimer = setTimeout(() => { reportTimer = undefined; update(); }, 160).unref();
  }
  function deliver(frame: Buffer) {
    newest = frame;
    if (!frameTimer) flushFrame();
  }
  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame()) return;
    if (frame.url().startsWith('chrome-error://')) { update(); return; }
    if (!httpUrl(frame.url())) {
      fail(socket, 'Only HTTP and HTTPS pages are supported.');
      socket.close(1008, 'Unsupported page');
      return;
    }
    update();
  });
  // Chrome can stop painting after a popup closes or issue one last frame from
  // the previous document. Refresh once after the new page settles.
  let refreshTimer: NodeJS.Timeout | undefined;
  function refreshAfterNavigation() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      if (page.isClosed() || !httpUrl(page.url())) return;
      const frame = presented;
      const still = await page.screenshot({ type: 'jpeg', quality: 78, timeout: 3000 }).catch(() => null);
      if (still && frame === presented) deliver(still);
    }, 350).unref();
  }
  page.on('load', () => {
    update();
    refreshAfterNavigation();
  });
  page.on('close', () => {
    clearTimeout(refreshTimer);
    clearTimeout(reportTimer);
    clearTimeout(frameTimer);
    socket.close(1000, 'Browser tab closed');
  });
  page.on('crash', () => socket.close(1011, 'Browser tab crashed'));
  page.on('filechooser', chooser => void chooser.setFiles([]).catch(() => {}));
  page.on('download', download => void download.cancel().catch(() => {}));
  // Page routing wins over context routing, including for child frames. The context route
  // handles only extra windows, even before Playwright can associate a request with a popup.
  await page.route('**/*', route => {
    const req = route.request();
    if (req.isNavigationRequest() && !httpUrl(req.url())) return route.abort();
    return route.continue();
  });
  await context.route('**/*', async route => {
    const req = route.request();
    await route.abort();
    if (!req.isNavigationRequest()) return;
    const url = req.method() === 'GET' && httpUrl(req.url());
    if (!url) return fail(socket, 'This link can’t open in the panel.');
    // The popup never sends the request. Follow the original link once, in the paired page.
    await page.goto(url.href, navigation).catch(() => fail(socket, 'Couldn’t open the link.'));
  });
  page.on('popup', async popup => {
    if (popup.url() === 'about:blank') {
      // Some sites create an empty window and set its address after an asynchronous action.
      await popup.waitForURL(url => url.href !== 'about:blank', { waitUntil: 'commit', timeout: 5000 }).catch(() => {});
    }
    await popup.close().catch(() => {});
    if (!page.isClosed()) {
      await page.bringToFront().catch(() => {});
      refreshAfterNavigation();
    }
  });

  await page.screencast.start({
    size: { width: 1920, height: 1200 }, quality: 78,
    onFrame({ data }) { deliver(data); },
  });
  return { page, update };
}

/** Navigation can interrupt a slow page load. Each generation keeps its own ordered inputs. */
function inputQueue(tab: Awaited<ReturnType<typeof openPage>>, socket: WebSocket) {
  const pending: Command[] = [];
  let generation = 0;
  let running: Command | undefined;
  const navigates = (msg: Command) => msg.a === 'nav' || msg.a === 'back' || msg.a === 'fwd' || msg.a === 'reload';
  async function drain(id: number) {
    while (generation === id && pending.length && socket.readyState === WebSocket.OPEN) {
      const msg = pending.shift()!;
      running = msg;
      try {
        await control(tab.page, msg);
        if (generation === id && navigates(msg)) tab.update(true);
      } catch {
        if (generation === id) {
          tab.update();
          fail(socket, 'Couldn’t complete that action. Check the address or try again.');
        }
      }
    }
    if (generation === id) running = undefined;
  }
  return (msg: Command) => {
    if (navigates(msg)) {
      const resize = pending.findLast(cmd => cmd.a === 'resize');
      pending.length = 0;
      if (resize) pending.push(resize);
      if (running && (navigates(running) || running.a === 'scroll')) {
        generation++;
        running = undefined;
      }
    }
    const last = pending.at(-1);
    if (last && last.a === msg.a && (msg.a === 'resize' || (msg.a === 'pointer' && msg.type === 'move' && last.type === 'move'))) {
      pending.pop();
    } else if (last?.a === 'wheel' && msg.a === 'wheel' && typeof msg.dx === 'number' && typeof msg.dy === 'number') {
      msg.dx += Number(last.dx) || 0;
      msg.dy += Number(last.dy) || 0;
      pending.pop();
    }
    if (pending.length >= 256) {
      fail(socket, 'This page is still loading. Try the action again.');
      return;
    }
    pending.push(msg);
    if (!running) void drain(generation);
  };
}

let active: WebSocket | undefined;
server.on('connection', socket => {
  let browser: Browser | undefined;
  let enqueue: ((msg: Command) => void) | undefined;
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
        enqueue = inputQueue(await openPage(browser, socket), socket);
        send(socket, { t: 'ready' });
      } catch {
        fail(socket, 'Couldn’t start an isolated browser. Check that Google Chrome is installed.');
        socket.close(1011, 'Could not start Chrome');
      }
      return;
    }
    enqueue?.(msg);
  });
});
