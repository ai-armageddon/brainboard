// The chosen browser tab is captured on the driver’s device. Only signaling travels over the board socket.
import { ensureBoard } from './boards';
import { account, browserDo, canEdit, events, sendTabSignal, session } from './net';
import type { RtcSignal, TabSignal } from './protocol';
import { toast } from './ui';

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
  let local: { stream: MediaStream; id: string; confirmed: boolean } | null = null;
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
    const { stream, id } = local;
    local = null;
    for (const track of stream.getTracks()) track.stop();
    if (notify) browserDo({ a: 'stop-tab', share: id });
    for (const link of links.values()) drop(link);
    video.srcObject = null;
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
    button.hidden = account.browserRelay || !canEdit() || !driving;
    button.disabled = choosing || !navigator.mediaDevices?.getDisplayMedia || typeof RTCPeerConnection === 'undefined';
    button.title = button.disabled && !choosing ? 'Tab sharing requires a supported desktop browser and HTTPS or localhost.' : '';
    const share = s?.tabShare;
    if (local && (!open || !driving || !canEdit() || (local.confirmed && local.id !== share))) releaseCapture(false);
    button.textContent = local ? 'Stop sharing tab' : choosing ? 'Choosing tab…' : 'Share a tab';
    if (local && local.id === share) { local.confirmed = true; clearTimeout(ackTimer); }
    for (const link of links.values()) {
      if (!open || link.share !== share || !session.peers.has(link.peer)) drop(link, true);
    }
    const next = open && share && !driving && session.status === 'live' ? share : '';
    video.hidden = !(open && share);
    if (local && share === local.id && video.srcObject !== local.stream) {
      video.srcObject = local.stream;
    }
    if (next === watching) return;
    watching = next;
    status.textContent = '';
    retry.hidden = true;
    video.srcObject = local?.stream ?? null;
    if (!next || !s?.driver) return;
    status.textContent = 'Connecting to the shared tab…';
    if (typeof RTCPeerConnection === 'undefined') { status.textContent = 'This browser cannot receive live tabs.'; return; }
    const link = linkFor(s.driver, next, crypto.randomUUID());
    link.pc.addTransceiver('video', { direction: 'recvonly' });
    void describe(link, 'offer').catch(() => failed(link));
  }

  async function start() {
    if (local) { releaseCapture(); sync(visible); return; }
    if (choosing || !canEdit() || !visible || account.browserRelay || (session.browser && session.browser.driver !== session.you?.id)) return;
    const attempt = ++generation;
    choosing = true;
    sync(visible);
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'browser', frameRate: { ideal: 15, max: 30 } }, audio: false,
        selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude',
      } as DisplayMediaStreamOptions);
      const track = stream.getVideoTracks()[0];
      if (track?.getSettings().displaySurface !== 'browser') { toast('Choose a browser tab to share.'); return; }
      if (attempt !== generation || !visible) return;
      const board = await ensureBoard();
      if (!board || session.status !== 'live') { toast('Reconnect to the board to share a tab.'); return; }
      if (board !== session.boardId || !canEdit() || attempt !== generation || !visible ||
          track.readyState !== 'live' || (session.browser && session.browser.driver !== session.you?.id)) return;
      const id = crypto.randomUUID();
      local = { stream, id, confirmed: false };
      track.addEventListener('ended', () => { if (local?.id === id) { releaseCapture(); sync(visible); } }, { once: true });
      browserDo({ a: 'share-tab', share: id });
      ackTimer = window.setTimeout(() => {
        if (local?.id === id && !local.confirmed) { releaseCapture(); sync(visible); toast('The tab share could not start.'); }
      }, 5000);
    } catch (e) {
      if (!['NotAllowedError', 'AbortError'].includes((e as Error).name)) toast('Couldn’t capture that browser tab.');
    } finally {
      if (stream !== local?.stream) stream?.getTracks().forEach(t => t.stop());
      choosing = false;
      sync(visible);
    }
  }
  function reset() {
    generation++;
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
  return { sync, reset };
}
