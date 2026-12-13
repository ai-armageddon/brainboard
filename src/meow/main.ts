import './stickers.css';
import './play.css';
import { icon } from '../icons';
import type { PlayHost } from '../play';
import { toast } from '../ui';
import { heart, pencil, yarnArt } from './art';
import { initDJ, musicPanel } from './dj';
import { CAPACITY, KITTENS, ROOM_URL, SOCKET_PATH, STAMPS, type Action, type Game, type Outgoing } from './room';

const prompts = [
  'Who’s the drama queen?',
  'Who ate the homework?',
  'Who runs this house?',
  'Who deserves a treat?',
  'Who broke the internet?',
  'Who’s secretly a genius?',
  'Who stole the aux cord?',
  'Who would start a cult?',
  'Who has zero regrets?',
];

function choice(side: 'left' | 'right') {
  return `<button id="km-${side}" class="km-vote" hidden>
    <i class="km-cat" aria-hidden="true"></i>
    <span class="km-paper"><span></span>${heart}<b></b></span>
  </button>`;
}

function tool(id: string, name: string, content: string, opens = false) {
  return `<button class="cbtn km-tool" id="km-${id}" aria-label="${name}" data-tip="${name}" ${opens ? 'aria-haspopup="dialog"' : ''}>${content}</button>`;
}

function dialogs() {
  const popup = document.createElement('dialog');
  popup.id = 'km-popup';
  popup.className = 'panel sheet';
  const faces = KITTENS.map((name, i) =>
    `<button data-sticker="${i}"><i data-cat="${i}" class="km-cat"></i>${name}</button>`);
  const stamps = STAMPS.map((symbol, i) =>
    `<button data-sticker="${KITTENS.length + i}">${symbol}</button>`);
  popup.innerHTML = `
    <form method="dialog"><button class="cbtn" aria-label="Close">${icon('close', 18)}</button></form>
    <section id="km-picker" hidden>
      <h2>Kitten stickers</h2>
      <p>Add a sticker, then move or resize it on the board.</p>
      <div class="km-faces">${faces.join('')}</div>
      <div class="km-stamps">${stamps.join('')}</div>
    </section>
    <section id="km-leaders" hidden>
      <h2>Yarn Rush</h2>
      <p>Tap the pink ball before anyone else. Each catch earns a point.</p>
      <div id="km-players"></div>
      <h3>Face-off wins</h3><div id="km-wins"></div>
    </section>
    <section id="km-rules" hidden>
      <h2>Welcome to Meow Land</h2>
      <p>You’re <strong id="km-alias"></strong>. This public board holds up to ${CAPACITY} players, plus two bots. It resets when everyone leaves.</p>
      <h3>Kitten face-off</h3>
      <p>Use Select to tap a kitten or its name. Vote once per round. The kitten with the most hearts wins.</p>
      <h3>Yarn Rush</h3>
      <p>Catch the moving ball of yarn. Tap the yarn score in the toolbar to see who’s ahead.</p>
      <h3>Make your mark</h3>
      <p>Draw, write notes or add kitten stickers anywhere on the board. Use Focus game to find the kittens again.</p>
      <h3>DJ booth</h3>
      <p>Pick a tune or share a YouTube video for two minutes. Everyone chooses their own volume and whether to watch.</p>
    </section>
    ${musicPanel}
    <section id="km-gate" hidden>
      <h2></h2><p></p>
      <button id="km-retry" class="primary">Try again</button>
      <a href="/?public-fun">Back to Public fun</a>
    </section>`;
  document.body.append(popup);
  popup.addEventListener('keydown', e => e.stopPropagation());
  popup.addEventListener('cancel', e => {
    if (!popup.querySelector<HTMLElement>('#km-gate')!.hidden) e.preventDefault();
  });
  popup.addEventListener('click', e => {
    if (e.target !== popup || !popup.querySelector<HTMLElement>('#km-gate')!.hidden) return;
    const bounds = popup.getBoundingClientRect();
    if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) popup.close();
  });
  return popup;
}

// Position particles in board coordinates so they follow the camera while panning or zooming.
function burst(world: HTMLElement, target: HTMLElement, symbol: string, count: number) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const bounds = world.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  const scale = bounds.width / world.offsetWidth;
  if (!scale) return;
  for (let i = 0; i < count; i++) {
    const particle = document.createElement('span');
    particle.className = 'km-confetti';
    particle.setAttribute('aria-hidden', 'true');
    particle.style.left = (rect.left + rect.width / 2 - bounds.left) / scale + 'px';
    particle.style.top = (rect.top + rect.height / 2 - bounds.top) / scale + 'px';
    particle.textContent = i % 3 ? symbol : '✨';
    world.append(particle);
    const x = Math.random() * 210 - 105;
    const y = Math.random() * 130 - 100;
    particle.animate([
      { transform: 'scale(.4)', opacity: 0 },
      { transform: `translate(${x}px, ${y}px) rotate(20deg)`, opacity: 1, offset: .4 },
      { transform: `translate(${x * 1.3}px, ${y - 86}px) rotate(-20deg) scale(.45)`, opacity: 0 },
    ], 710).onfinish = () => particle.remove();
  }
}

export function mount(host: PlayHost) {
  const { world, dock } = host;
  world.insertAdjacentHTML('beforeend', `
    <div class="km-round"><strong>Kittens MAXX</strong><span id="km-round"></span><span id="km-clock"></span></div>
    <h2 id="km-question" aria-live="polite">Joining Meow Land…</h2>
    ${choice('left')}${choice('right')}
    <span class="km-versus" aria-hidden="true">vs</span>
    <p id="km-hint" role="status"></p>
    ${pencil}
    <button id="km-yarn" aria-label="Catch the yarn" title="Catch the yarn" hidden>${yarnArt}</button>`);
  dock.insertAdjacentHTML('beforeend', `
    ${tool('stickers', 'Kitten stickers', icon('sparkle', 18), true)}
    ${tool('score', 'Yarn Rush leaderboard', yarnArt + '<b>0</b>', true)}
    ${tool('sound', 'Play music', icon('soundOff', 18))}
    ${tool('booth', 'DJ booth', icon('headphones', 18), true)}
    ${tool('watch', 'Watch DJ video', '▶', true)}
    ${tool('share', 'Copy public link', icon('link', 17))}
    ${tool('help', 'How to play', '?', true)}`);
  const popup = dialogs();
  const get = (id: string) => document.getElementById('km-' + id)!;
  const choices = [get('left'), get('right')];
  const yarn = get('yarn');
  let game: Game | undefined;
  let socket: WebSocket | undefined;
  let you = '', offset = 0;
  let chosen: number | undefined;
  let reconnect = 0, retries = 0, timer = 0;
  const now = () => Date.now() + offset;
  function send(action: Action) {
    if (game && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(action));
  }
  host.connect(data => send({ t: 'board', data }));
  const dj = initDJ(send, now, toast);

  function scores() {
    if (!game) return;
    const { players, wins } = game;
    get('score').querySelector('b')!.textContent = String(players.find(p => p.id === you)?.score ?? 0);
    if (get('leaders').hidden || !popup.open) return;
    const rows = get('players');
    rows.replaceChildren();
    for (const p of [...players].sort((a, b) => b.score - a.score)) {
      const row = document.createElement('div');
      row.innerHTML = `<i class="km-cat" data-cat="${p.cat}"></i><span></span><b>${p.score}</b>`;
      row.querySelector('span')!.textContent = p.name + (p.id === you ? ' (you)' : '');
      rows.append(row);
    }
    get('wins').innerHTML = wins.map((n, i) =>
      `<div title="${KITTENS[i]}"><i class="km-cat" data-cat="${i}"></i>${n}</div>`).join('');
  }

  function clock() {
    if (!game) return;
    const left = Math.max(0, Math.ceil((game.match.ends - now()) / 1000));
    const text = game.match.result ? `Next in ${left}s` : `${left}s`;
    if (get('clock').textContent !== text) get('clock').textContent = text;
    if (popup.open) dj.clock();
  }

  function matchUI() {
    if (!game) return;
    const { round, cats, votes, result } = game.match;
    const winner = result === 'left' ? 0 : result === 'right' ? 1 : -1;
    const question = !result ? prompts[(round - 1) % prompts.length]
      : winner === -1 ? 'It’s a tie!' : KITTENS[cats[winner]] + ' wins!';
    if (get('question').textContent !== question) get('question').textContent = question;
    get('round').textContent = 'Round ' + round;
    choices.forEach((b, i) => {
      const name = KITTENS[cats[i]];
      b.hidden = false;
      b.querySelector<HTMLElement>('.km-cat')!.dataset.cat = String(cats[i]);
      b.querySelector('.km-paper span')!.textContent = name;
      b.querySelector('b')!.textContent = String(votes[i]);
      b.classList.toggle('km-won', winner === i);
      b.classList.toggle('km-lost', winner >= 0 && winner !== i);
      b.setAttribute('aria-label', `Vote for ${name}, ${votes[i]} ${votes[i] === 1 ? 'vote' : 'votes'}`);
      b.setAttribute('aria-pressed', String(chosen === i));
      b.setAttribute('aria-disabled', String(chosen !== undefined || !!result));
    });
    const hint = result ? 'Next round coming up…' : chosen !== undefined
      ? `You picked ${KITTENS[cats[chosen]]}! Now catch the yarn.` : 'Tap a kitten to vote';
    if (get('hint').textContent !== hint) get('hint').textContent = hint;
    scores();
    clock();
  }

  function placeYarn() {
    if (!game) return;
    yarn.hidden = false;
    yarn.style.left = game.yarn.x + 500 + 'px';
    yarn.style.top = game.yarn.y + 290 + 'px';
  }

  function receive(msg: Outgoing) {
    if (msg.t === 'board') return host.receive(msg.data);
    if (msg.t === 'hello') {
      game = msg.game;
      you = msg.you;
      offset = msg.now - Date.now();
      chosen = undefined;
      retries = 0;
      timer = window.setInterval(clock, 250);
      get('alias').textContent = game.players.find(u => u.id === you)?.name ?? '';
      matchUI();
      dj.sync(game, you);
      placeYarn();
      return;
    }
    if (!game) return;
    switch (msg.t) {
      case 'players':
        if (msg.players.length > game.players.length) dj.effect('join');
        game.players = msg.players;
        scores();
        break;
      case 'music':
        game.music = msg.music;
        dj.sync(game, you);
        break;
      case 'match':
        if (msg.match.round !== game.match.round) chosen = undefined;
        if (msg.voter === you) chosen = msg.side;
        game.match = msg.match;
        game.wins = msg.wins;
        matchUI();
        if (msg.side !== undefined) {
          burst(world, choices[msg.side], '💗', msg.voter === you ? 10 : 3);
          if (msg.voter === you) dj.effect('meow');
        }
        if (msg.match.result && msg.match.result !== 'tie') {
          burst(world, get(msg.match.result), '⭐', 18);
          dj.effect('win');
        }
        break;
      case 'yarn': {
        const player = game.players.find(p => p.id === msg.winner);
        if (player && msg.score !== undefined) {
          player.score = msg.score;
          burst(world, yarn, player.id === you ? '+1' : '✨', 5);
          if (player.id === you) dj.effect('catch');
          scores();
        }
        game.yarn = msg.yarn;
        placeYarn();
        break;
      }
      case 'error':
        toast(msg.message);
        break;
    }
  }

  function panel(id: string) {
    if (!game && id !== 'gate') return;
    dj.closeVideo();
    popup.querySelector('form')!.hidden = id === 'gate';
    for (const section of popup.querySelectorAll('section')) section.hidden = section.id !== 'km-' + id;
    popup.setAttribute('aria-label', get(id).querySelector('h2')!.textContent!);
    popup.showModal();
    scores();
    dj.clock();
  }
  choices.forEach((b, i) => b.onclick = () => {
    if (!game || game.match.result || chosen !== undefined) return;
    send({ t: 'vote', side: i === 0 ? 0 : 1, round: game.match.round });
  });
  yarn.onclick = () => { if (game) send({ t: 'catch', id: game.yarn.id }); };
  get('stickers').onclick = () => panel('picker');
  get('score').onclick = () => panel('leaders');
  get('help').onclick = () => panel('rules');
  get('booth').onclick = () => panel('dj');
  get('picker').querySelectorAll<HTMLButtonElement>('[data-sticker]').forEach(button => {
    button.onclick = () => {
      popup.close();
      host.sticker(Number(button.dataset.sticker));
      dj.effect('pop');
    };
  });
  get('share').onclick = async () => {
    const link = location.origin + ROOM_URL;
    try {
      await navigator.clipboard.writeText(link);
      toast('Public link copied!');
    } catch {
      window.prompt('Copy this public link', link);
    }
  };

  function disconnect() {
    clearTimeout(reconnect);
    clearInterval(timer);
    socket?.close();
    socket = undefined;
    game = undefined;
    host.offline();
    dj.pause();
    popup.close();
    for (const b of [...choices, yarn]) b.hidden = true;
    get('clock').textContent = get('round').textContent = get('hint').textContent = '';
  }

  function connect() {
    clearTimeout(reconnect);
    popup.close();
    get('hint').textContent = '';
    get('question').textContent = 'Joining Meow Land…';
    const ws = (socket = new WebSocket(location.origin.replace(/^http/, 'ws') + SOCKET_PATH));
    const timeout = window.setTimeout(() => { if (!game) ws.close(); }, 12000);
    ws.onmessage = e => {
      if (ws !== socket) return;
      clearTimeout(timeout);
      receive(JSON.parse(e.data));
    };
    ws.onclose = e => {
      clearTimeout(timeout);
      if (ws !== socket) return;
      disconnect();
      get('question').textContent = 'Connection lost';
      if (e.code !== 4425 && retries < 4) {
        get('hint').textContent = 'Rejoining the board…';
        reconnect = window.setTimeout(connect, 800 * 2 ** retries++);
        return;
      }
      const full = e.code === 4425;
      get('gate').querySelector('h2')!.textContent = full ? `All ${CAPACITY} spots are taken` : 'Connection lost';
      get('gate').querySelector('p')!.textContent = full ? 'Try again when a kitten leaves.' : 'Check your connection and try again.';
      panel('gate');
    };
  }
  get('retry').onclick = connect;
  host.onLeave = disconnect;
  window.addEventListener('pagehide', disconnect);
  window.addEventListener('pageshow', e => { if (e.persisted) connect(); });
  connect();
}
