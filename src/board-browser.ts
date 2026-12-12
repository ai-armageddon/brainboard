// Browsing and history belong to the driver. Peers receive video and a limited navigation snapshot.
import { httpUrl, sharedAddress } from './browser-address';
import { showResults } from './browser-results';
import { connectLocalBrowser } from './local-browser';
import { toast } from './ui';
import type { LivePage } from './protocol';

interface CaptureTrack extends MediaStreamTrack {
  restrictTo?: (target: unknown) => Promise<void>;
}
interface CaptureWindow extends Window {
  RestrictionTarget?: { fromElement: (element: HTMLElement) => Promise<unknown> };
}

/** Only publish the restricted panel after Chrome confirms the capture target. */
async function capturePanel(surface: HTMLElement) {
  const target = (window as CaptureWindow).RestrictionTarget;
  if (!target || !navigator.mediaDevices?.getDisplayMedia) {
    throw new Error('Use desktop Chrome or connect local Chrome to share this panel.');
  }
  // Upscaling a captured cross-origin frame can cause Chrome to route clicks to the outer page.
  const box = surface.getBoundingClientRect();
  const width = Math.floor(box.width), height = Math.floor(box.height);
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      displaySurface: 'browser', frameRate: { ideal: 20, max: 30 },
      width: { ideal: width, max: width }, height: { ideal: height, max: height },
    },
    audio: false, preferCurrentTab: true, selfBrowserSurface: 'include',
    surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude',
  } as DisplayMediaStreamOptions);
  try {
    const track = stream.getVideoTracks()[0] as CaptureTrack;
    if (!track?.restrictTo || track.getSettings().displaySurface !== 'browser') throw new Error();
    await track.restrictTo(await target.fromElement(surface));
    return stream;
  } catch {
    stream.getTracks().forEach(track => track.stop());
    throw new Error('Select this Brainboard tab to share just the browser panel.');
  }
}

export function needsChrome(address: string) {
  const u = httpUrl(address);
  return !!u && ['www.google.com', 'google.com', 'images.google.com'].includes(u.hostname);
}

export const imageSearch = 'https://openverse.org/search/image?q=';
const gallery = location.origin + '/image-search.html';

function galleryUrl(url: string, resume?: LivePage) {
  const hash = new URLSearchParams({ q: new URL(url).searchParams.get('q') ?? '' });
  if (resume?.position) hash.set('position', String(resume.position));
  if (resume?.image) hash.set('image', resume.image);
  return gallery + '#' + hash;
}

export function createBoardBrowser(surface: HTMLElement, update: () => void, stopSharing: () => void) {
  let helper: ReturnType<typeof connectLocalBrowser> | undefined;
  let controller: AbortController | undefined;
  let active = '', title = '', back = false, fwd = false;
  let history: LivePage[] = [];
  let index = -1;
  let revision = 0;
  let position = 0, image: string | undefined;
  let loading = false, loaded = false;
  let resolveNavigation: ((success: boolean) => void) | undefined;

  function finish(success: boolean) {
    loading = false;
    loaded = success;
    resolveNavigation?.(success);
    resolveNavigation = undefined;
    update();
  }

  function visit(url: string, resume?: LivePage) {
    if (!httpUrl(url)) return;
    if (helper) {
      resolveNavigation?.(false);
      resolveNavigation = undefined;
      controller?.abort();
      controller = new AbortController();
      loading = true;
      const client = helper;
      const timer = window.setTimeout(() => {
        if (loading && helper === client) {
          toast('Chrome took too long to load this address.');
          finish(false);
        }
      }, 18000);
      controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
      // Keep the existing Chrome video track when switching to the built-in image picker.
      if (url.startsWith(imageSearch)) client.navigate(galleryUrl(url, resume));
      else {
        client.navigate(url);
        if (resume?.position) client.scrollTo(resume.position);
      }
      update();
      return;
    }
    history = [...history.slice(Math.max(0, index - 48), index + 1), { url, position: resume?.position, image: resume?.image }];
    show(history.length - 1);
  }

  function show(at: number) {
    const next = history[at];
    if (!next) return;
    index = at;
    active = next.url;
    position = next.position ?? 0;
    image = next.image;
    back = index > 0;
    fwd = index + 1 < history.length;
    title = '';
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const dest = new URL(active);
    const terms = dest.searchParams.get('q') ?? '';
    const images = dest.hostname === 'openverse.org' && dest.pathname === '/search/image';
    const wiki = dest.hostname === 'en.wikipedia.org' && dest.pathname === '/w/index.php' && dest.searchParams.has('search');
    loading = true;
    if (images || wiki) {
      const results = document.createElement('div');
      surface.replaceChildren(results);
      void showResults(results, images ? 'images' : 'wiki', images ? terms : dest.searchParams.get('search')!, visit, signal,
        { position, image }, (fraction, id) => {
          if (signal.aborted) return;
          position = next.position = fraction;
          image = next.image = id;
          update();
        }).then(() => { if (!signal.aborted) finish(true); });
    } else {
      const frame = document.createElement('iframe');
      frame.className = 'bw-frame';
      frame.title = 'Web page';
      frame.referrerPolicy = 'no-referrer';
      // Wikipedia articles arrive as full HTML. Their account scripts require cookies in an opaque frame.
      frame.setAttribute('sandbox', dest.hostname === 'en.wikipedia.org' ? 'allow-forms' : 'allow-scripts allow-forms');
      const timeout = window.setTimeout(() => {
        if (loading) { finish(false); toast('This page is slow. Try Full browser for sites that block embedding.'); }
      }, 15000);
      signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
      frame.addEventListener('load', () => {
        clearTimeout(timeout);
        if (!signal.aborted) finish(true);
      }, { once: true });
      frame.src = active;
      surface.replaceChildren(frame);
    }
    update();
  }

  function historyAction(action: 'back' | 'fwd' | 'reload') {
    if (helper) helper.history(action);
    else show(index + (action === 'back' ? -1 : action === 'fwd' ? 1 : 0));
  }

  function clear() {
    revision++;
    resolveNavigation?.(false);
    resolveNavigation = undefined;
    loaded = loading = false;
    position = 0;
    image = undefined;
    controller?.abort();
    const old = helper;
    helper = undefined;
    old?.close();
    active = title = '';
    history = [];
    index = -1;
    back = fwd = false;
    surface.replaceChildren();
  }

  function pair(code: string, complete: (error?: string) => void) {
    const attempt = ++revision;
    let paired = false;
    let failure = '';
    const client = connectLocalBrowser(code, {
      ready() {
        if (attempt !== revision) { client.close(); return; }
        paired = true;
        controller?.abort();
        resolveNavigation?.(false);
        resolveNavigation = undefined;
        loaded = loading = false;
        surface.replaceChildren(client.canvas);
        active = '';
        title = '';
        back = fwd = false;
        complete();
        update();
      },
      page(url, name, previous, next, fraction) {
        if (!httpUrl(url) || client !== helper) return;
        active = url;
        title = name;
        back = previous;
        fwd = next;
        position = fraction ?? 0;
        image = undefined;
        if (url.startsWith(gallery + '#')) {
          const params = new URLSearchParams(new URL(url).hash.slice(1));
          active = imageSearch + encodeURIComponent(params.get('q') ?? '');
          position = Number(params.get('position')) || 0;
          image = params.get('image') || undefined;
        }
        finish(true);
      },
      error(message) {
        if (client !== helper) return;
        if (!paired) failure = message;
        else { finish(false); toast(message); }
      },
      closed() {
        if (client !== helper) return;
        helper = undefined;
        if (paired) { stopSharing(); clear(); }
        else complete(failure || 'Check the pairing code and make sure the local browser is running.');
        update();
      },
    });
    helper = client;
  }

  return {
    get url() { return active; },
    get loading() { return loading; },
    get snapshot(): LivePage { return { url: sharedAddress(active), position, image, chrome: !!helper?.canvas.isConnected }; },
    ready() {
      if (!loading) return Promise.resolve(loaded && !!active);
      return new Promise<boolean>(resolve => { resolveNavigation = resolve; });
    },
    get title() { return title; },
    get back() { return back; },
    get fwd() { return fwd; },
    get connected() { return !!helper?.canvas.isConnected; },
    visit, historyAction, pair, clear,
    cancelPair() { if (helper && !helper.canvas.isConnected) helper.close(); },
    async capture() {
      const before = revision;
      const stream = helper?.canvas.isConnected ? helper.canvas.captureStream(15) : await capturePanel(surface);
      if (before !== revision) { stream.getTracks().forEach(track => track.stop()); return; }
      return stream;
    },
  };
}
