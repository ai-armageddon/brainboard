// A user-selected tab or a browser surface captured on the driver’s device. Only signaling uses the board socket.
import { ensureBoard } from './boards';
import { account, browserDo, canEdit, events, sendTabSignal, session } from './net';
import type { LivePage, RtcSignal, TabSignal } from './protocol';
import { toast } from './ui';

interface PublishOptions extends LivePage { replace?: string }

// LAN viewers can receive WebRTC even on browsers that reserve randomUUID for HTTPS.
function newId() {
  return crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
}

interface Capture {
  id: string;
  stream: MediaStream;
  /** Provided by the in-board source, which already has its own local display. */
  cleanup?: () => void;
  confirm?: (success: boolean) => void;
  announced: boolean;
  board: string | null;
  owner?: string;
  replace?: string;
}

function dispose(stream: MediaStream, cleanup?: () => void) {
  for (const track of stream.getTracks()) track.stop();
  try { cleanup?.(); } catch (err) { console.warn('[brainboard tab] cleanup failed', err); }
}

interface Watch {
  driver: string;
  share: string;
  board: string;
  viewer: string;
  retries: number;
  timer: number;
}

interface Link {
  peer: string;
  share: string;
  connection: string;
  pc: RTCPeerConnection;
  watch?: Watch;
  stream?: MediaStream;
  timeout: number;
  disconnected: number;
  sentDescription: boolean;
  localIce: Extract<RtcSignal, { kind: 'ice' }>['candidate'][];
  remoteIce: RTCIceCandidateInit[];
}

export function initTabShare(video: HTMLVideoElement, button: HTMLButtonElement, status: HTMLElement, retry: HTMLButtonElement) {
  let visible = false, choosing = false;
  let generation = 0, ackTimer = 0;
  let local: Capture | null = null;
  const isPublishing = () => !!local?.cleanup;
  let watching: Watch | null = null;
  const links = new Map<string, Link>();
  function active(watch: Watch) {
    return visible && watching === watch && session.status === 'live' && session.boardId === watch.board &&
      session.you?.id === watch.viewer && session.browser?.driver === watch.driver && session.browser.tabShare === watch.share;
  }
  function current(link: Link) {
    if (links.get(link.peer) !== link || !session.peers.has(link.peer)) return false;
    if (link.watch) return active(link.watch);
    return visible && session.status === 'live' && canEdit() && local?.id === link.share &&
      local.board === session.boardId && local.owner === session.you?.id &&
      session.browser?.tabShare === local.id && session.browser.driver === local.owner;
  }
  const signal = (link: Link, data: TabSignal['data']) => sendTabSignal(link.peer, { share: link.share, connection: link.connection, data });

  function drop(link: Link, notify = false) {
    if (links.get(link.peer) !== link) return;
    if (notify) signal(link, { kind: 'bye' });
    clearTimeout(link.timeout);
    clearTimeout(link.disconnected);
    links.delete(link.peer);
    link.pc.close();
  }
  function releaseCapture(notify = true) {
    clearTimeout(ackTimer);
    if (!local) return;
    const capture = local;
    local = null;
    if (notify && capture.announced && capture.board === session.boardId && capture.owner === session.you?.id) {
      browserDo({ a: 'stop-tab', share: capture.id });
    }
    // A pending handoff owns no outgoing connections yet. Leave the existing feed intact.
    for (const link of links.values()) if (!link.watch) drop(link);
    if (video.srcObject === capture.stream) video.srcObject = null;
    capture.confirm?.(false);
    dispose(capture.stream, capture.cleanup);
  }
  function reconnect(watch: Watch) {
    if (!active(watch)) return;
    clearTimeout(watch.timer);
    video.srcObject = null;
    retry.hidden = false;
    if (watch.retries >= 4) {
      status.textContent = 'Couldn’t connect to the shared tab.';
      return;
    }
    status.textContent = 'Reconnecting to the shared tab…';
    const delay = 1000 * 2 ** watch.retries++;
    watch.timer = window.setTimeout(() => watchDriver(watch), delay);
  }
  function failed(link: Link) {
    if (!current(link)) return;
    drop(link, true);
    if (link.watch) reconnect(link.watch);
  }
  function linkFor(peer: string, share: string, connection: string, watch?: Watch): Link {
    const old = links.get(peer);
    if (old) drop(old);
    const pc = new RTCPeerConnection({ iceServers: account.ice });
    const link: Link = {
      peer, share, connection, pc, watch, timeout: 0, disconnected: 0,
      sentDescription: false, localIce: [], remoteIce: [],
    };
    link.timeout = window.setTimeout(() => failed(link), 20000);
    links.set(peer, link);
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !current(link)) return;
      const ice = { candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex };
      if (link.sentDescription) signal(link, { kind: 'ice', candidate: ice });
      else link.localIce.push(ice);
    };
    pc.onconnectionstatechange = () => {
      if (!current(link)) return;
      clearTimeout(link.disconnected);
      if (pc.connectionState === 'connected' && !watch) {
        clearTimeout(link.timeout);
        // Give late joiners a fresh frame even if nothing on the canvas changed.
        const track = local?.stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
        track?.requestFrame?.();
      }
      if (pc.connectionState === 'disconnected') link.disconnected = window.setTimeout(() => failed(link), 6000);
      if (pc.connectionState === 'failed') failed(link);
    };
    pc.ontrack = ({ track, streams }) => {
      if (!watch || !current(link) || track.kind !== 'video') return;
      link.stream = streams[0] ?? new MediaStream([track]);
      video.srcObject = link.stream;
      track.addEventListener('ended', () => failed(link), { once: true });
      void video.play().catch(() => failed(link));
    };
    return link;
  }

  function watchDriver(watch: Watch) {
    if (!active(watch)) return;
    clearTimeout(watch.timer);
    if (typeof RTCPeerConnection === 'undefined') {
      status.textContent = 'This browser cannot receive live tabs.';
      return;
    }
    if (!session.peers.has(watch.driver)) return reconnect(watch);
    let link: Link | undefined;
    try {
      link = linkFor(watch.driver, watch.share, newId(), watch);
      link.pc.addTransceiver('video', { direction: 'recvonly' });
      const attempt = link;
      void describe(attempt, 'offer').catch(() => failed(attempt));
    } catch {
      if (link) drop(link);
      reconnect(watch);
    }
  }

  function stopWatching() {
    if (!watching) return;
    clearTimeout(watching.timer);
    const link = links.get(watching.driver);
    if (link?.watch === watching) drop(link, true);
    watching = null;
    status.textContent = '';
    retry.hidden = true;
    video.srcObject = null;
  }

  async function describe(link: Link, type: 'offer' | 'answer') {
    const { pc } = link;
    const description = type === 'offer' ? await pc.createOffer() : await pc.createAnswer();
    if (!current(link)) return;
    await pc.setLocalDescription(description);
    if (!current(link)) return;
    signal(link, { kind: type, sdp: pc.localDescription!.sdp });
    link.sentDescription = true;
    for (const candidate of link.localIce.splice(0)) signal(link, { kind: 'ice', candidate });
  }
  async function receive(msg: TabSignal & { from: string }) {
    const s = session.browser;
    if (!visible || !s?.tabShare || s.tabShare !== msg.share || !s.driver) return;
    let link = links.get(msg.from);
    const data = msg.data;
    try {
      if (data.kind === 'offer') {
        if (!canEdit() || local?.id !== msg.share || local.owner !== session.you?.id || local.board !== session.boardId ||
            s.driver !== session.you?.id || !session.peers.has(msg.from)) return;
        link = linkFor(msg.from, msg.share, msg.connection);
        link.pc.addTrack(local.stream.getVideoTracks()[0], local.stream);
      }
      if (!link || !current(link) || link.connection !== msg.connection) return;
      if (data.kind === 'bye') {
        if (link.watch) failed(link); else drop(link);
      } else if (data.kind === 'ice') {
        if (link.pc.remoteDescription) await link.pc.addIceCandidate(data.candidate);
        else link.remoteIce.push(data.candidate);
      } else {
        if (data.kind === 'answer' && msg.from !== s.driver) return;
        await link.pc.setRemoteDescription({ type: data.kind, sdp: data.sdp });
        if (!current(link)) return;
        for (const candidate of link.remoteIce.splice(0)) await link.pc.addIceCandidate(candidate);
        if (data.kind === 'offer') await describe(link, 'answer');
      }
    } catch { if (link) failed(link); }
  }

  function sync(open: boolean) {
    visible = open;
    const s = session.browser, me = session.you?.id;
    const driving = !s || s.driver === me;
    const share = s?.tabShare;
    if (!open || !driving || !canEdit()) {
      generation++;
      choosing = false;
    }
    if (local) {
      const pendingHandoff = local.confirm && local.replace && local.replace === share;
      const changedBoard = local.board && (local.board !== session.boardId || local.owner !== me);
      if (!open || !canEdit() || changedBoard || (!driving && !pendingHandoff)) {
        releaseCapture(!open && driving);
      } else if (driving && local.announced && local.id === share && local.confirm) {
        clearTimeout(ackTimer);
        local.confirm(true);
        local.confirm = undefined;
      } else if (!local.confirm && local.id !== share) {
        releaseCapture(false);
      }
    }
    button.hidden = account.browserRelay || !canEdit() || !driving;
    button.disabled = !local && (choosing || !navigator.mediaDevices?.getDisplayMedia || typeof RTCPeerConnection === 'undefined');
    button.title = button.disabled && !choosing ? 'Tab sharing requires a supported desktop browser and HTTPS or localhost.' : '';
    button.textContent = local ? 'Stop sharing tab' : choosing ? 'Choosing tab…' : 'Share a tab';
    if (watching && !active(watching)) stopWatching();
    for (const link of links.values()) {
      if (!current(link)) {
        drop(link);
        if (link.watch) reconnect(link.watch);
      }
    }
    if (!watching && open && share && s.driver && !driving && session.status === 'live' && session.boardId && me) {
      watching = { driver: s.driver, share, board: session.boardId, viewer: me, retries: 0, timer: 0 };
      status.textContent = 'Connecting to the shared tab…';
      retry.hidden = true;
      watchDriver(watching);
    }
    // Never preview a captured board panel over itself. Keep watching during a handoff.
    const preview = local && !isPublishing() && share === local.id ? local.stream : null;
    video.hidden = !(watching || preview);
    if (!watching && video.srcObject !== preview) video.srcObject = preview;
  }

  function canDrive(replace?: string) {
    const s = session.browser;
    if (replace) return !!s && !!s.driver && s.driver !== session.you?.id && s.tabShare === replace;
    return !s || s.driver === session.you?.id;
  }

  function canStart(replace?: string) {
    return visible && !local && !choosing && canEdit() && account.browser && !account.browserRelay &&
      typeof RTCPeerConnection !== 'undefined' && canDrive(replace);
  }

  function stop() {
    generation++;
    choosing = false;
    releaseCapture();
    sync(visible);
  }

  // Reserve the stream before awaiting board creation. Stop, a board switch, or another
  // driver taking control can cancel this exact attempt while it waits for the server.
  function begin(stream: MediaStream, cleanup?: () => void, options?: PublishOptions): Promise<boolean> {
    const track = stream.getVideoTracks()[0];
    if (!canStart(options?.replace) || track?.readyState !== 'live') {
      dispose(stream, cleanup);
      return Promise.resolve(false);
    }
    return new Promise(resolve => {
      const capture: Capture = {
        stream, id: newId(), cleanup, confirm: resolve, announced: false, replace: options?.replace,
        board: session.boardId, owner: session.you?.id,
      };
      local = capture;
      track.addEventListener('ended', () => { if (local === capture) stop(); }, { once: true });
      sync(visible);
      void ensureBoard().then(board => {
        if (local !== capture) return;
        if (!board || board !== session.boardId || session.status !== 'live' || !visible || !canEdit() ||
            track.readyState !== 'live' || !session.you || !canDrive(capture.replace)) {
          stop();
          return;
        }
        capture.board = board;
        capture.owner = session.you.id;
        capture.announced = true;
        ackTimer = window.setTimeout(() => {
          if (local === capture && capture.confirm) {
            stop();
            toast('The tab share could not start.');
          }
        }, 5000);
        browserDo({ ...options, a: 'share-tab', share: capture.id });
      }).catch(() => { if (local === capture) stop(); });
    });
  }

  /** Takes ownership of the supplied stream and releases its source even on failed startup. */
  function publish(stream: MediaStream, cleanup: () => void, options?: PublishOptions): Promise<boolean> {
    return begin(stream, cleanup, options);
  }

  async function start() {
    if (local) { stop(); return; }
    if (!canStart()) return;
    const attempt = ++generation;
    choosing = true;
    sync(visible);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser', frameRate: { ideal: 15, max: 30 } }, audio: false,
        selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude',
      } as DisplayMediaStreamOptions);
      if (attempt !== generation) { dispose(stream); return; }
      if (stream.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser') {
        dispose(stream);
        toast('Choose a browser tab to share.');
        return;
      }
      choosing = false;
      if (!await begin(stream) && attempt === generation) toast('Couldn’t start sharing this tab.');
    } catch (e) {
      if (attempt === generation && !['NotAllowedError', 'AbortError'].includes((e as Error).name)) toast('Couldn’t capture that browser tab.');
    } finally {
      if (attempt === generation) {
        choosing = false;
        sync(visible);
      }
    }
  }
  function reset() {
    generation++;
    choosing = false;
    releaseCapture();
    stopWatching();
    for (const link of links.values()) drop(link, true);
    video.srcObject = null;
  }
  // Connected ICE alone says nothing about whether the viewer has received video.
  video.addEventListener('playing', () => {
    if (!watching) return;
    const link = links.get(watching.driver);
    if (!link || !current(link) || video.srcObject !== link.stream || !video.videoWidth) return;
    clearTimeout(link.timeout);
    watching.retries = 0;
    status.textContent = '';
    retry.hidden = true;
  });
  button.addEventListener('click', () => void start());
  retry.addEventListener('click', () => {
    if (!watching) return;
    watching.retries = 0;
    retry.hidden = true;
    status.textContent = 'Connecting to the shared tab…';
    watchDriver(watching);
  });
  events.addEventListener('tab-rtc', e => void receive((e as CustomEvent<TabSignal & { from: string }>).detail));
  events.addEventListener('board-leaving', reset);
  events.addEventListener('status', () => { if (session.status === 'offline') reset(); });
  window.addEventListener('pagehide', reset);
  return { sync, reset, publish, stop, isPublishing };
}
