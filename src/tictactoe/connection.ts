import { PATH, SOCKET, type Action, type Event as RoomEvent, type Identity, type Mode } from './room';

type Join = Extract<Action, { t: 'join' }>;

function remember(key: string, value?: string) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch {
    /* history.state still survives reloads in this tab */
  }
}

function saved(key: string) {
  try {
    return sessionStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

const RESUME = 'ttt-public-seat';

function destination(): Join {
  const fragment = location.hash.slice(1);
  if (!fragment) return { t: 'join', mode: 'play', resume: saved(RESUME) };
  if (fragment === 'new') return { t: 'join', mode: 'create' };
  if (fragment === 'watch') return { t: 'join', mode: 'watch' };
  const params = new URLSearchParams(fragment);
  const table = params.get('table');
  // Private invitations always enter using the permission in that exact link.
  // A returning player's address contains only the watch key, never the seat key.
  const key = table ? history.state?.seat || saved('ttt:' + table) || table : params.get('invite');
  return { t: 'join', mode: 'private', key: key ?? '' };
}

export function inviteUrl(key?: string, watch = false) {
  return location.origin + PATH + (key ? '#invite=' + encodeURIComponent(key) : watch ? '#watch' : '');
}

export function createConnection(onEvent: (e: RoomEvent, joining: Mode) => void, offline: () => void) {
  let target = destination();
  let socket: WebSocket | undefined;
  let attempts = 0,
    retry = 0;
  const gate = document.createElement('dialog');
  gate.className = 'ttt-dialog sheet';
  gate.setAttribute('aria-labelledby', 'ttt-gate-title');
  gate.innerHTML = `
    <h2 id="ttt-gate-title">Joining Tic-Tac-Toe…</h2>
    <p></p>
    <div class="ttt-row"><button class="primary" hidden>Retry</button><a href="/?public-fun">Public fun</a></div>`;
  document.body.append(gate);
  const retryBtn = gate.querySelector('button')!;
  gate.onkeydown = e => e.stopPropagation();
  const title = gate.querySelector('h2')!;
  const detail = gate.querySelector('p')!;
  gate.oncancel = e => e.preventDefault();

  function credentials(me: Identity) {
    if (target.mode === 'play') {
      target.resume = me.resume;
      remember(RESUME, me.resume);
    } else if (me.watchKey) {
      const seat = me.privateKey || (me.seat || me.canSit.length ? target.key : undefined);
      if (seat) {
        target = { t: 'join', mode: 'private', key: seat };
        remember('ttt:' + me.watchKey, seat);
        history.replaceState({ seat }, '', PATH + '#table=' + encodeURIComponent(me.watchKey));
      } else {
        // A duplicate player invite that arrived after the seat was taken is just a viewer.
        target = { t: 'join', mode: 'private', key: me.watchKey };
        history.replaceState(null, '', inviteUrl(me.watchKey));
      }
    }
  }
  function send(msg: Action) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  }
  function connect() {
    clearTimeout(retry);
    retryBtn.hidden = true;
    if (gate.open) detail.textContent = 'Connecting…';
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + SOCKET);
    socket = ws;
    const timer = window.setTimeout(() => ws.close(), 12000);
    ws.onopen = () => ws.send(JSON.stringify(target));
    ws.onmessage = message => {
      if (socket !== ws) return;
      const event: RoomEvent = JSON.parse(message.data);
      const mode = target.mode;
      if (event.t === 'hello') {
        clearTimeout(timer);
        attempts = 0;
        gate.close();
      }
      if (event.t === 'hello' || event.t === 'me') credentials(event.me);
      onEvent(event, mode);
    };
    ws.onclose = event => {
      clearTimeout(timer);
      if (socket !== ws) return;
      socket = undefined;
      offline();
      const invalid = [4400, 4404].includes(event.code);
      const busy = event.code === 4429;
      const auto = !invalid && !busy && attempts < 5;
      title.textContent = invalid ? 'Game unavailable' : busy ? 'Game full' : 'Connection lost';
      detail.textContent = invalid
        ? 'This private link is invalid or the game has expired.'
        : busy
          ? 'There’s no room right now. Try again in a moment.'
          : auto
            ? 'Reconnecting to the board…'
            : 'Check your connection and try again.';
      retryBtn.hidden = invalid || auto;
      if (!gate.open) gate.showModal();
      if (auto) retry = window.setTimeout(connect, Math.min(4000, 450 * 2 ** attempts++));
    };
  }
  function disconnect(leave: boolean) {
    clearTimeout(retry);
    if (leave) {
      send({ t: 'leave' });
      if (target.mode === 'play') remember(RESUME);
    }
    socket?.close();
    socket = undefined;
  }
  retryBtn.onclick = connect;
  window.addEventListener('pagehide', () => disconnect(false));
  window.addEventListener('pageshow', e => {
    if (e.persisted) connect();
  });
  window.addEventListener('hashchange', () => location.reload());
  return { connect, send, leave: () => disconnect(true) };
}
