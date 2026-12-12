// Browsing, history and the optional companion belong to this driver. Peers only receive the live video.
import { DEFAULT_BROWSER_SEARCH, httpUrl } from './browser-address';
import { showResults } from './browser-results';
import { connectLocalBrowser } from './local-browser';
import { toast } from './ui';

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

export function createBoardBrowser(surface: HTMLElement, update: () => void, stopSharing: () => void) {
  let helper: ReturnType<typeof connectLocalBrowser> | undefined;
  let controller: AbortController | undefined;
  let active = '', title = '', back = false, fwd = false;
  let history: string[] = [];
  let index = -1;
  let revision = 0;

  function visit(url: string) {
    if (!httpUrl(url)) return;
    if (helper) { helper.navigate(url); return; }
    history = [...history.slice(Math.max(0, index - 48), index + 1), url];
    show(history.length - 1);
  }

  function show(at: number) {
    const url = history[at];
    if (!url) return;
    index = at;
    active = url;
    back = index > 0;
    fwd = index + 1 < history.length;
    title = '';
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const dest = new URL(url);
    const terms = dest.searchParams.get('q') ?? '';
    const images = dest.hostname === 'openverse.org' && dest.pathname === '/search/image';
    const wiki = dest.hostname === 'en.wikipedia.org' && dest.pathname === '/w/index.php' && dest.searchParams.has('search');
    const google = ['www.google.com', 'google.com', 'images.google.com'].includes(dest.hostname);
    if (images || wiki) {
      const results = document.createElement('div');
      surface.replaceChildren(results);
      void showResults(results, images ? 'images' : 'wiki', images ? terms : dest.searchParams.get('search')!, visit, signal);
    } else if (google) {
      const notice = document.createElement('div');
      notice.className = 'bw-start';
      const heading = document.createElement('b');
      heading.textContent = 'Use local Chrome for Google';
      const info = document.createElement('p');
      info.textContent = 'Choose Local Chrome below to open Google here. You can also search images directly on the board.';
      const alternative = document.createElement('button');
      alternative.className = 'bw-submit';
      alternative.textContent = 'Search Openverse images';
      alternative.onclick = () => visit(imageAddress(terms));
      notice.append(heading, info, alternative);
      surface.replaceChildren(notice);
    } else {
      const frame = document.createElement('iframe');
      frame.className = 'bw-frame';
      frame.title = 'Web page';
      frame.referrerPolicy = 'no-referrer';
      // Wikipedia articles arrive as full HTML. Their account scripts require cookies in an opaque frame.
      frame.setAttribute('sandbox', dest.hostname === 'en.wikipedia.org' ? 'allow-forms' : 'allow-scripts allow-forms');
      frame.src = url;
      surface.replaceChildren(frame);
    }
    update();
  }

  function imageAddress(terms: string) {
    if (helper) return terms ? 'https://www.google.com/search?udm=2&q=' + encodeURIComponent(terms) : 'https://images.google.com/';
    return 'https://openverse.org/search/image?q=' + encodeURIComponent(terms);
  }

  function historyAction(action: 'back' | 'fwd' | 'reload') {
    if (helper) helper.history(action);
    else show(index + (action === 'back' ? -1 : action === 'fwd' ? 1 : 0));
  }

  function clear() {
    revision++;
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

  function pair(code: string, url: string, complete: (error?: string) => void) {
    const attempt = ++revision;
    let paired = false;
    let failure = '';
    const client = connectLocalBrowser(code, {
      ready() {
        if (attempt !== revision) { client.close(); return; }
        paired = true;
        controller?.abort();
        surface.replaceChildren(client.canvas);
        active = '';
        title = '';
        back = fwd = false;
        complete();
        update();
        if (url) client.navigate(url);
      },
      page(url, name, previous, next) {
        if (!httpUrl(url) || client !== helper) return;
        active = url;
        title = name;
        back = previous;
        fwd = next;
        update();
      },
      error(message) {
        if (client !== helper) return;
        if (!paired) failure = message;
        else toast(message);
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
    get title() { return title; },
    get back() { return back; },
    get fwd() { return fwd; },
    get connected() { return !!helper?.canvas.isConnected; },
    searchTemplate(config: string) {
      if (config !== DEFAULT_BROWSER_SEARCH) return config;
      return helper ? 'https://www.google.com/search?q=%s' : 'https://en.wikipedia.org/w/index.php?search=%s';
    },
    imageAddress, visit, historyAction, pair, clear,
    cancelPair() { if (helper && !helper.canvas.isConnected) helper.close(); },
    async capture() {
      const before = revision;
      const stream = helper?.canvas.isConnected ? helper.canvas.captureStream(15) : await capturePanel(surface);
      if (before !== revision) { stream.getTracks().forEach(track => track.stop()); return; }
      return stream;
    },
  };
}
