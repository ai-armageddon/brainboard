// A user-selected tab or a browser surface captured on the driver’s device. Only signaling uses the board socket.
import { ensureBoard } from './boards';
import { account, browserDo, canEdit, events, sendTabSignal, session } from './net';
import type { RtcSignal, TabSignal } from './protocol';
import { toast } from './ui';

interface Capture {
  id: string;
  stream: MediaStream;
  /** Provided by the in-board source, which already has its own local display. */
  cleanup?: () => void;
  confirm?: (success: boolean) => void;
  announced: boolean;
}

function dispose(stream: MediaStream, cleanup?: () => void) {
  for (const track of stream.getTracks()) track.stop();
  try { cleanup?.(); } catch (err) { console.warn('[brainboard tab] cleanup failed', err); }
}

interface Link {
  peer: string;
  share: string;
  connection: string;
  pc: RTCPeerConnection;
  timeout: number;
  sentDescription: boolean;
  localIce: Extract<RtcSignal, { kind: 'ice' }>['candidate'][];
  remoteIce: RTCIceCandidateInit[];
}

export function initTabShare(video: HTMLVideoElement, button: HTMLButtonElement, status: HTMLElement, retry: HTMLButtonElement) {
  let visible = false, choosing = false;
  let generation = 0, ackTimer = 0;
  let local: Capture | null = null;
  const isPublishing = () => !!local?.cleanup;
  let watching = '';
  const links = new Map<string, Link>();
  const current = (link: Link) => links.get(link.peer) === link && session.browser?.tabShare === link.share;
  const signal = (link: Link, data: TabSignal['data']) => sendTabSignal(link.peer, { share: link.share, connection: link.connection, data });

  function drop(link: Link, notify = false) {
    if (links.get(link.peer) !== link) return;
    if (notify) signal(link, { kind: 'bye' });
    clearTimeout(link.timeout);
    links.delete(link.peer);
    link.pc.close();
  }
  function releaseCapture(notify = true) {
    clearTimeout(ackTimer);
    if (!local) return;
    const capture = local;
    local = null;
    if (notify && capture.announced) browserDo({ a: 'stop-tab', share: capture.id });
    for (const link of links.values()) drop(link);
    video.srcObject = null;
    capture.confirm?.(false);
    dispose(capture.stream, capture.cleanup);
  }
  function failed(link: Link) {
    if (!current(link)) return;
    drop(link, true);
    if (local) return;
    video.srcObject = null;
    status.textContent = 'Couldn’t connect to the shared tab.';
    retry.hidden = false;
  }
  function linkFor(peer: string, share: string, connection: string): Link {
    const old = links.get(peer);
    if (old) drop(old);
    const pc = new RTCPeerConnection({ iceServers: account.ice });
    const link: Link = { peer, share, connection, pc, timeout: 0, sentDescription: false, localIce: [], remoteIce: [] };
    link.timeout = window.setTimeout(() => failed(link), 20000);
    links.set(peer, link);
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate || !current(link)) return;
      const ice = { candidate: candidate.candidate, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex };
      if (link.sentDescription) signal(link, { kind: 'ice', candidate: ice });
      else link.localIce.push(ice);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') clearTimeout(link.timeout);
      if (pc.connectionState === 'failed') failed(link);
    };
    pc.ontrack = ({ track, streams }) => {
      if (!current(link) || local || track.kind !== 'video') return;
      video.srcObject = streams[0] ?? new MediaStream([track]);
      void video.play().catch(() => failed(link));
    };
    return link;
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
        if (local?.id !== msg.share || s.driver !== session.you?.id || !session.peers.has(msg.from)) return;
        link = linkFor(msg.from, msg.share, msg.connection);
        link.pc.addTrack(local.stream.getVideoTracks()[0], local.stream);
      }
      if (!link || !current(link) || link.connection !== msg.connection) return;
      if (data.kind === 'bye') {
        if (local) drop(link); else failed(link);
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
      if (local) releaseCapture(!open && driving);
    }
    if (local && local.id === share && local.confirm) {
      clearTimeout(ackTimer);
      local.confirm(true);
      local.confirm = undefined;
    } else if (local && !local.confirm && local.id !== share) {
      releaseCapture(false);
    }
    button.hidden = account.browserRelay || !canEdit() || !driving;
    button.disabled = !local && (choosing || !navigator.mediaDevices?.getDisplayMedia || typeof RTCPeerConnection === 'undefined');
    button.title = button.disabled && !choosing ? 'Tab sharing requires a supported desktop browser and HTTPS or localhost.' : '';
    button.textContent = local ? 'Stop sharing tab' : choosing ? 'Choosing tab…' : 'Share a tab';
    for (const link of links.values()) {
      if (!open || link.share !== share || !session.peers.has(link.peer)) drop(link, true);
    }
    const next = open && share && !driving && session.status === 'live' ? share : '';
    // Showing a cropped capture over its source would capture the preview recursively.
    const preview = local && !isPublishing() && share === local.id ? local.stream : null;
    video.hidden = !(next || preview);
    if (!next && video.srcObject !== preview) video.srcObject = preview;
    if (next === watching) return;
    watching = next;
    status.textContent = '';
    retry.hidden = true;
    video.srcObject = preview;
    if (!next || !s?.driver) return;
    status.textContent = 'Connecting to the shared tab…';
    if (typeof RTCPeerConnection === 'undefined') { status.textContent = 'This browser cannot receive live tabs.'; return; }
    const link = linkFor(s.driver, next, crypto.randomUUID());
    link.pc.addTransceiver('video', { direction: 'recvonly' });
    void describe(link, 'offer').catch(() => failed(link));
  }

  function canStart() {
    return visible && !local && !choosing && canEdit() && account.browser && !account.browserRelay &&
      typeof RTCPeerConnection !== 'undefined' && (!session.browser || session.browser.driver === session.you?.id);
  }

  function stop() {
    generation++;
    choosing = false;
    releaseCapture();
    sync(visible);
  }

  // Reserve the stream before awaiting board creation. Stop, a board switch, or another
  // driver taking control can cancel this exact attempt while it waits for the server.
  function begin(stream: MediaStream, cleanup?: () => void): Promise<boolean> {
    const track = stream.getVideoTracks()[0];
    if (!canStart() || track?.readyState !== 'live' || !crypto.randomUUID) {
      dispose(stream, cleanup);
      return Promise.resolve(false);
    }
    return new Promise(resolve => {
      const capture: Capture = { stream, id: crypto.randomUUID(), cleanup, confirm: resolve, announced: false };
      local = capture;
      track.addEventListener('ended', () => { if (local === capture) stop(); }, { once: true });
      sync(visible);
      void ensureBoard().then(board => {
        if (local !== capture) return;
        if (!board || board !== session.boardId || session.status !== 'live' || !visible || !canEdit() ||
            track.readyState !== 'live' || (session.browser && session.browser.driver !== session.you?.id)) {
          stop();
          return;
        }
        capture.announced = true;
        ackTimer = window.setTimeout(() => {
          if (local === capture && capture.confirm) {
            stop();
            toast('The tab share could not start.');
          }
        }, 5000);
        browserDo({ a: 'share-tab', share: capture.id });
      }).catch(() => { if (local === capture) stop(); });
    });
  }

  /** Takes ownership of the supplied stream and releases its source even on failed startup. */
  function publish(stream: MediaStream, cleanup: () => void): Promise<boolean> {
    return begin(stream, cleanup);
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
    watching = '';
    status.textContent = '';
    retry.hidden = true;
    for (const link of links.values()) drop(link, true);
    video.srcObject = null;
  }
  video.addEventListener('playing', () => { status.textContent = ''; retry.hidden = true; });
  button.addEventListener('click', () => void start());
  retry.addEventListener('click', () => { watching = ''; sync(visible); });
  events.addEventListener('tab-rtc', e => void receive((e as CustomEvent<TabSignal & { from: string }>).detail));
  events.addEventListener('board-leaving', reset);
  events.addEventListener('status', () => { if (session.status === 'offline') reset(); });
  window.addEventListener('pagehide', reset);
  return { sync, reset, publish, stop, isPublishing };
}
