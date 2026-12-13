import './stickers.css';
import './play.css';
import { icon } from '../icons';
import { doodleArt, heart, yarnArt } from './art';
import { initDJ } from './dj';
import { initDraw, locate } from './draw';
import { CAPACITY, INK, KITTENS, ROOM_URL, SOCKET_PATH, W, type Action, type Game, type Outgoing, type Point } from './room';

const el = (id: string) => document.getElementById(id)!;
const gate = el('gate'),
  popup = el('popup') as HTMLDialogElement;
const choices = [el('left'), el('right')];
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
let game: Game | undefined;
let socket: WebSocket | undefined;
let you = '',
  offset = 0,
  chosen: number | undefined,
  toolHint = '';
let toastTimer = 0,
  reconnect = 0,
  retries = 0;
const now = () => Date.now() + offset;
const cursors = new Map<string, HTMLElement>();

function notify(message: string) {
  const toast = el('toast');
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2900);
}
function send(action: Action) {
  if (game && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(action));
}

document.querySelectorAll<HTMLElement>('[data-icon]').forEach(e => {
  e.innerHTML = icon(e.dataset.icon!);
});
document.querySelector('.doodles')!.innerHTML = doodleArt;
el('yarn').innerHTML = yarnArt;
el('score').querySelector('.ball')!.innerHTML = yarnArt;
const dj = initDJ(send, now, notify);
const draw = initDraw(send, msg => {
  toolHint = msg;
  hint();
});

function burst(target: HTMLElement, symbol: string, count = 9) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const rect = target.getBoundingClientRect();
  for (let i = 0; i < count; i++) {
    const particle = document.createElement('b');
    particle.style.left = rect.left + rect.width / 2 + 'px';
    particle.style.top = rect.top + rect.height / 2 + 'px';
    particle.textContent = i % 3 ? symbol : '✨';
    el('effects').append(particle);
    const dir = Math.random() * 2 * Math.PI;
    const x = Math.cos(dir) * (40 + Math.random() * 90),
      y = Math.sin(dir) * 90;
    particle.animate(
      [
        { transform: 'scale(.4)', opacity: 0 },
        { transform: `translate(${x}px, ${y - 30}px) rotate(20deg)`, opacity: 1, offset: 0.4 },
        { transform: `translate(${x * 1.3}px, ${y - 120}px) rotate(-20deg) scale(.45)`, opacity: 0 },
      ],
      680 + Math.random() * 350,
    ).onfinish = () => particle.remove();
  }
}

function cursor(id: string, p: Point) {
  if (!game || id === you) return;
  let tag = cursors.get(id);
  if (!tag) {
    const bot = game.bots.find(b => b.id === id);
    const who = bot ?? game.players.find(u => u.id === id);
    if (!who) return;
    tag = document.createElement('div');
    tag.className = bot ? 'cursor bot' : 'cursor';
    tag.style.setProperty('--color', INK[who.color]);
    tag.innerHTML =
      '<svg viewBox="0 0 30 30" aria-hidden="true"><path fill="currentColor" stroke="#241a40" stroke-width="2" stroke-linejoin="round" d="M2 2L28 12 16 16 12 28Z"/></svg><span></span>';
    tag.querySelector('span')!.textContent = who.name;
    if (bot) tag.querySelector('span')!.insertAdjacentHTML('beforeend', '<small>BOT</small>');
    cursors.set(id, tag);
    el('cursors').append(tag);
  }
  tag.classList.toggle('flip', p.x > W * 0.74);
  locate(tag, p, tag.classList.contains('bot') ? 'bot' : undefined);
}

function roster() {
  if (!game) return;
  const { players, bots } = game;
  el('count').textContent = players.length + ' / ' + CAPACITY;
  el('roster').setAttribute('aria-label', `View players, ${players.length} of ${CAPACITY} people`);
  el('population').textContent = `${players.length} of ${CAPACITY} people · ${bots.length} bots`;
  el('alias').textContent = players.find(u => u.id === you)?.name ?? '';
  for (const [id, tag] of cursors)
    if (![...players, ...bots].some(p => p.id === id)) {
      tag.remove();
      cursors.delete(id);
    }
  const rows = el('people').querySelector('.list')!;
  rows.replaceChildren();
  for (const p of [...players, ...bots]) {
    const row = document.createElement('div');
    row.innerHTML = `<i class="km-cat" data-cat="${p.cat}"></i><span></span><small></small>`;
    row.querySelector('span')!.textContent = p.name;
    row.querySelector('small')!.textContent = [
      p.id === you && 'You',
      p.id === game.music.dj && 'DJ',
      !('score' in p) && 'Bot',
    ]
      .filter(Boolean)
      .join(' · ');
    rows.append(row);
  }
  scores();
}

function scores() {
  if (!game) return;
  const { players, wins } = game;
  el('score').querySelector('b')!.textContent = (players.find(p => p.id === you)?.score ?? 0) + ' caught';
  if (el('leaders').hidden) return;
  const rows = el('leaders').querySelector('.list')!;
  rows.replaceChildren();
  for (const p of [...players].sort((a, b) => b.score - a.score)) {
    const row = document.createElement('div');
    row.innerHTML = `<i class="km-cat" data-cat="${p.cat}"></i><span></span><b>${p.score}</b>`;
    row.querySelector('span')!.textContent = p.name + (p.id === you ? ' (you)' : '');
    rows.append(row);
  }
  el('wins').innerHTML = wins
    .map((n, i) => `<div title="${KITTENS[i]}"><i class="km-cat" data-cat="${i}"></i>${n}</div>`)
    .join('');
}

function hint() {
  if (!game) return;
  const { match } = game;
  el('hint').textContent =
    toolHint ||
    (match.result
      ? 'Next round coming up…'
      : chosen !== undefined
        ? 'You picked ' + KITTENS[match.cats[chosen]] + '! Now catch the yarn.'
        : 'Tap a kitten to vote');
}
function matchUI() {
  if (!game) return;
  const { round, cats, votes, result } = game.match;
  const winner = result === 'left' ? 0 : result === 'right' ? 1 : -1;
  el('question').textContent =
    result === null
      ? prompts[(round - 1) % prompts.length]
      : winner === -1
        ? 'It’s a tie!'
        : KITTENS[cats[winner]] + ' wins!';
  el('round').textContent = 'Round ' + round;
  choices.forEach((b, i) => {
    const name = KITTENS[cats[i]];
    b.querySelector<HTMLElement>('.km-cat')!.dataset.cat = String(cats[i]);
    b.querySelector('.name')!.textContent = name;
    b.querySelector('.votes b')!.textContent = String(votes[i]);
    b.classList.toggle('winner', winner === i);
    b.classList.toggle('loser', winner >= 0 && winner !== i);
    b.setAttribute('aria-label', `Vote for ${name}, ${votes[i]} votes`);
    b.setAttribute('aria-pressed', String(chosen === i));
    b.setAttribute('aria-disabled', String(chosen !== undefined || !!result));
  });
  hint();
  scores();
  clock();
}

function vote(side: 0 | 1) {
  if (!game || game.match.result || chosen !== undefined) return;
  send({ t: 'vote', side, round: game.match.round });
}
choices.forEach((b, i) => {
  b.innerHTML = `<span class="aura"></span><i class="km-cat"></i><span class="label"><span class="name"></span><span class="votes">${heart}<b>0</b></span></span>`;
  b.onclick = () => vote(i === 0 ? 0 : 1);
});
el('yarn').onclick = () => {
  if (game) send({ t: 'catch', id: game.yarn.id });
};

function clock() {
  if (!game) return;
  const left = Math.max(0, game.match.ends - now());
  el('clock').textContent = Math.ceil(left / 1000) + 's';
  const track = document.querySelector<HTMLElement>('.time-track i')!;
  track.style.transform = `scaleX(${Math.min(1, left / (game.match.result ? 4000 : 18000))})`;
  track.classList.toggle('urgent', left < 4500);
  dj.clock();
}
setInterval(clock, 100);

function receive(msg: Outgoing) {
  if (msg.t === 'hello') {
    game = msg.game;
    you = msg.you;
    offset = msg.now - Date.now();
    chosen = undefined;
    retries = 0;
    draw.reset(you, game.marks);
    el('cursors').replaceChildren();
    cursors.clear();
    game.bots.forEach(bot => cursor(bot.id, bot));
    roster();
    matchUI();
    dj.sync(game, you);
    locate(el('yarn'), game.yarn, 'yarn');
    el('yarn').hidden = false;
    gate.hidden = true;
    return;
  }
  if (!game) return;
  switch (msg.t) {
    case 'players':
      if (msg.players.length > game.players.length) dj.effect('join');
      game.players = msg.players;
      roster();
      break;
    case 'cursor':
      cursor(msg.id, msg);
      draw.trace(msg.id, msg, msg.pen);
      break;
    case 'remove':
      draw.remove(msg.id);
      break;
    case 'mark':
      if (msg.removed) draw.remove(msg.removed);
      draw.add(msg.mark);
      if (msg.mark.owner === you) dj.effect(msg.mark.kind === 'stamp' ? 'pop' : 'draw');
      break;
    case 'music':
      game.music = msg.music;
      dj.sync(game, you);
      roster();
      break;
    case 'match': {
      if (msg.match.round !== game.match.round) chosen = undefined;
      if (msg.voter === you) chosen = msg.side;
      game.match = msg.match;
      game.wins = msg.wins;
      matchUI();
      if (msg.side !== undefined) {
        burst(choices[msg.side], '💗', msg.voter === you ? 10 : 3);
        if (msg.voter === you) dj.effect('meow');
      }
      if (msg.match.result && msg.match.result !== 'tie') {
        burst(el(msg.match.result), '⭐', 20);
        dj.effect('win');
      }
      break;
    }
    case 'yarn': {
      const p = game.players.find(p => p.id === msg.winner);
      if (p && msg.score !== undefined) {
        p.score = msg.score;
        burst(el('yarn'), p.id === you ? '+1' : '✨', 5);
        if (p.id === you) dj.effect('catch');
        scores();
      }
      game.yarn = msg.yarn;
      locate(el('yarn'), msg.yarn, 'yarn');
      break;
    }
    case 'error':
      notify(msg.message);
      break;
  }
}

function openPanel(id: string) {
  if (!game) return;
  if (!el('video').hidden) dj.closeVideo();
  for (const section of popup.querySelectorAll('section')) section.hidden = section.id !== id;
  scores();
  dj.clock();
  popup.showModal();
}
el('roster').onclick = () => openPanel('people');
el('score').onclick = () => openPanel('leaders');
el('help').onclick = () => openPanel('rules');
el('booth').onclick = () => openPanel('dj');
el('share').onclick = async () => {
  const link = location.origin + ROOM_URL;
  try {
    await navigator.clipboard.writeText(link);
    notify('Public link copied!');
  } catch {
    window.prompt('Copy this public link', link);
  }
};
popup.addEventListener('click', e => {
  if (e.target === popup) popup.close();
});
window.addEventListener('keydown', e => {
  if (!game || popup.open || e.repeat) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    send({ t: 'undo' });
    return;
  }
  if (e.altKey || e.metaKey || e.ctrlKey) return;
  if (e.key === '1' || e.key === '2') vote(e.key === '1' ? 0 : 1);
  if (e.key === 'Escape') draw.select('vote');
});

function connect() {
  clearTimeout(reconnect);
  el('retry').hidden = true;
  gate.hidden = false;
  gate.querySelector('h2')!.textContent = 'Joining Meow Land…';
  gate.querySelector('p')!.textContent = '';
  const ws = (socket = new WebSocket(location.origin.replace(/^http/, 'ws') + SOCKET_PATH));
  const timeout = window.setTimeout(() => {
    if (!game) ws.close();
  }, 12000);
  ws.onmessage = event => {
    if (ws !== socket) return;
    clearTimeout(timeout);
    receive(JSON.parse(event.data));
  };
  ws.onclose = event => {
    clearTimeout(timeout);
    if (ws !== socket) return;
    game = undefined;
    socket = undefined;
    dj.pause();
    popup.close();
    gate.hidden = false;
    const full = event.code === 4425;
    gate.querySelector('h2')!.textContent = full ? `All ${CAPACITY} spots are taken` : 'Connection lost';
    const auto = !full && retries < 4;
    gate.querySelector('p')!.textContent = full
      ? 'Try again when a kitten leaves.'
      : auto
        ? 'Rejoining the board…'
        : 'Check your connection and try again.';
    el('retry').hidden = auto;
    if (auto) reconnect = window.setTimeout(connect, 800 * 2 ** retries++);
  };
}
el('retry').onclick = connect;
window.addEventListener('pagehide', () => {
  clearTimeout(reconnect);
  socket?.close();
  socket = undefined;
  game = undefined;
  dj.pause();
});
window.addEventListener('pageshow', e => {
  if (e.persisted) connect();
});
connect();
