// Only the local driver connects to the companion. The board can share the rendered canvas as video.
import { localEndpoint } from './browser-install';

interface BrowserCallbacks {
  ready: () => void;
  page: (url: string, title: string, back: boolean, fwd: boolean, scroll?: number) => void;
  error: (message: string) => void;
  closed: () => void;
}

export function connectLocalBrowser(code: string, callbacks: BrowserCallbacks) {
  const canvas = document.createElement('canvas');
  canvas.className = 'bw-local';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Local browser page. Press Escape to return to the board.');
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const socket = new WebSocket(localEndpoint(code));
  const listeners = new AbortController();
  const opts = { signal: listeners.signal };
  let ready = false, closed = false;
  let heartbeat = 0;
  let latest: ImageBitmap | undefined;
  let queued: Blob | undefined;
  let decoding = false;

  function send(command: object) {
    if (ready && !closed && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(command));
  }

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w && h) send({ a: 'resize', w, h });
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  function paint() {
    if (latest) ctx.drawImage(latest, 0, 0);
  }

  // Decode one frame at a time, skipping stale frames if a busy page outruns the decoder.
  async function frame(blob: Blob) {
    queued = blob;
    if (decoding) return;
    decoding = true;
    try {
      while (queued && !closed) {
        const next = queued;
        queued = undefined;
        const image = await createImageBitmap(next);
        if (closed) { image.close(); return; }
        latest?.close();
        latest = image;
        if (canvas.width !== image.width) canvas.width = image.width;
        if (canvas.height !== image.height) canvas.height = image.height;
        paint();
      }
    } catch {
      if (!closed) callbacks.error('Couldn’t display the local browser frame.');
    } finally { decoding = false; }
  }

  function close() {
    if (closed) return;
    closed = true;
    code = '';
    clearTimeout(timeout);
    clearInterval(heartbeat);
    observer.disconnect();
    listeners.abort();
    queued = undefined;
    latest?.close();
    latest = undefined;
    socket.close();
    callbacks.closed();
  }
  function fail(message: string) {
    if (closed) return;
    callbacks.error(message);
    close();
  }
  const timeout = window.setTimeout(() => fail('Connection timed out. Open Brainboard Browser and try again.'), 15000);
  socket.onopen = () => {
    if (closed) return;
    socket.send(JSON.stringify({ a: 'pair', code: code.trim() }));
    code = '';
  };
  socket.onmessage = ({ data }) => {
    if (closed) return;
    if (data instanceof Blob) {
      if (ready) void frame(data);
      else queued = data;
      return;
    }
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (msg?.t === 'error' && typeof msg.message === 'string') {
      if (ready) callbacks.error(msg.message);
      else fail(msg.message);
    } else if (!ready && msg?.t === 'ready') {
      ready = true;
      clearTimeout(timeout);
      // A suspended or crashed tab must not leave Chrome running on the device.
      if (msg.native) heartbeat = window.setInterval(() => send({ a: 'awake' }), 20000);
      callbacks.ready();
      if (queued) void frame(queued);
      resize();
    } else if (ready && msg?.t === 'page' && typeof msg.url === 'string' && typeof msg.title === 'string') {
      const scroll = Number.isFinite(msg.scroll) ? fraction(msg.scroll) : undefined;
      callbacks.page(msg.url, msg.title, msg.back === true, msg.fwd === true, scroll);
    }
  };
  socket.onerror = () => fail('Open Brainboard Browser from your apps to reconnect.');
  socket.onclose = () => {
    if (ready) close();
    else fail('Local browser pairing ended. Check the code and try again.');
  };
  window.addEventListener('pagehide', close, opts);

  const fraction = (v: number) => Math.min(1, Math.max(0, v));
  const point = (e: MouseEvent) => {
    const box = canvas.getBoundingClientRect();
    return {
      x: fraction((e.clientX - box.left) / Math.max(1, box.width)),
      y: fraction((e.clientY - box.top) / Math.max(1, box.height)),
    };
  };
  let pressed: { id: number; x: number; y: number; button: number; count: number } | undefined;
  let lastClick: { time: number; x: number; y: number; button: number; count: number } | undefined;
  let touch: { x: number; y: number; scrolling: boolean } | undefined;
  canvas.style.touchAction = 'none';
  function pointer(e: PointerEvent, type: 'down' | 'up' | 'move') {
    if (!ready || !e.isPrimary || (pressed && pressed.id !== e.pointerId)) return;
    const { x, y } = point(e);
    if (type === 'down') {
      if (e.button < 0 || e.button > 2 || pressed) return;
      e.preventDefault();
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      const repeat = lastClick && e.timeStamp - lastClick.time < 450 && lastClick.button === e.button &&
        Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) <= 5;
      const count = repeat && lastClick && lastClick.count < 3 ? lastClick.count + 1 : 1;
      lastClick = { time: e.timeStamp, x: e.clientX, y: e.clientY, button: e.button, count };
      pressed = { id: e.pointerId, x, y, button: e.button, count };
      // Keep touch taps distinct from scrolling. A swipe must never activate the underlying link.
      if (e.pointerType === 'touch') {
        touch = { x: e.clientX, y: e.clientY, scrolling: false };
        return;
      }
    }
    if (type === 'up' && !pressed) return;
    if (touch && pressed) {
      const dx = touch.x - e.clientX, dy = touch.y - e.clientY;
      if (Math.hypot(dx, dy) > 5) touch.scrolling = true;
      if (touch.scrolling) {
        if (dx || dy) send({ a: 'wheel', x, y, dx, dy });
        touch.x = e.clientX;
        touch.y = e.clientY;
        if (type === 'up') { touch = pressed = undefined; }
        return;
      }
      if (type !== 'up') return;
      send({ a: 'pointer', type: 'down', x, y, button: pressed.button, count: pressed.count });
      touch = undefined;
    }
    send({ a: 'pointer', type, x, y, button: pressed?.button ?? 0, count: pressed?.count ?? 1 });
    if (pressed) { pressed.x = x; pressed.y = y; }
    if (type === 'up') pressed = undefined;
  }
  function release() {
    if (!pressed) return;
    const { x, y, button, count } = pressed;
    pressed = undefined;
    if (touch) { touch = undefined; return; }
    send({ a: 'pointer', type: 'up', x, y, button, count });
  }
  canvas.addEventListener('pointerdown', e => pointer(e, 'down'), opts);
  canvas.addEventListener('pointermove', e => pointer(e, 'move'), opts);
  canvas.addEventListener('pointerup', e => pointer(e, 'up'), opts);
  canvas.addEventListener('lostpointercapture', e => { if (pressed?.id === e.pointerId) release(); }, opts);
  canvas.addEventListener('pointercancel', e => { if (pressed?.id === e.pointerId) release(); }, opts);
  window.addEventListener('blur', release, opts);
  canvas.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); }, opts);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    e.stopPropagation();
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? canvas.height : 1;
    send({ a: 'wheel', ...point(e), dx: e.deltaX * unit, dy: e.deltaY * unit });
  }, { ...opts, passive: false });

  function typeText(text: string) {
    if (text.length > 16000) return callbacks.error('Paste up to 16,000 characters at a time.');
    if (text) send({ a: 'text', text });
  }
  canvas.addEventListener('paste', e => {
    e.stopPropagation();
    e.preventDefault();
    if (document.activeElement === canvas) typeText(e.clipboardData?.getData('text/plain') ?? '');
  }, opts);
  canvas.addEventListener('keyup', e => e.stopPropagation(), opts);
  canvas.addEventListener('compositionend', e => typeText(e.data), opts);
  canvas.addEventListener('keydown', e => {
    e.stopPropagation();
    const { key, ctrlKey: ctrl, metaKey: meta, altKey: alt, shiftKey: shift } = e;
    if (e.isComposing || key === 'Dead' || key === 'Process') return;
    // Paste arrives separately, with the explicit text the user pasted into this canvas.
    if ((ctrl || meta) && key.toLowerCase() === 'v') return;
    e.preventDefault();
    if (key === 'Escape') { canvas.blur(); return; }
    if ((ctrl || meta) && key.toLowerCase() === 'r') { send({ a: 'reload' }); return; }
    if (['Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'CapsLock'].includes(key)) return;
    // Send real key events to sites with shortcuts or keydown-driven suggestion lists.
    // IME, AltGraph and Unicode input keep their exact text irrespective of Chrome's keyboard layout.
    if (Array.from(key).length === 1 && (!/^[ -~]$/.test(key) || e.getModifierState('AltGraph'))) typeText(key);
    else send({ a: 'key', key, ctrl, shift, meta, alt });
  }, opts);

  return {
    canvas,
    capture() {
      const stream = canvas.captureStream(15);
      // Only a shared stream needs fresh frames for late joiners.
      const timer = window.setInterval(() => {
        if (closed || !stream.active) window.clearInterval(timer);
        else paint();
      }, 1000);
      listeners.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
      return stream;
    },
    navigate: (url: string) => send({ a: 'nav', url }),
    scrollTo: (value: number) => { if (Number.isFinite(value)) send({ a: 'scroll', fraction: fraction(value) }); },
    history: (action: 'back' | 'fwd' | 'reload') => send({ a: action }),
    close,
  };
}
