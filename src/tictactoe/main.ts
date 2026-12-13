import '@fontsource/bangers/latin-400.css';
import '@fontsource-variable/fredoka';
import './style.css';
import { icon } from '../icons';
import { customIcons, face, flourishes, ink } from './art';
import { createConnection, inviteUrl } from './connection';
import { PATH, REACTIONS, type Game, type Identity, type Mark } from './room';

const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const marks = ['X', 'O'] as const;
const sheet = el('sheet') as HTMLDialogElement;
const grid = el('grid');
const motion = matchMedia('(prefers-reduced-motion: no-preference)');
let game: Game | undefined;
let me: Identity;
let offset = 0,
  sticker = false,
  sound = true;
let toastTimer = 0;
let audio: AudioContext | undefined;
try {
  sticker = localStorage.getItem('ttt-sticker') === '1';
  sound = localStorage.getItem('ttt-mute') !== '1';
} catch {
  /* use the defaults */
}

function notify(message: string) {
  clearTimeout(toastTimer);
  el('toast').textContent = message;
  el('toast').hidden = false;
  toastTimer = window.setTimeout(() => (el('toast').hidden = true), 2800);
}

function enableSound() {
  if (!sound || !window.AudioContext) return;
  audio ??= new AudioContext();
  if (audio.state === 'suspended') void audio.resume().catch(() => {});
}

function ping(...notes: number[]) {
  if (!sound || !audio || audio.state !== 'running' || document.hidden) return;
  const ctx = audio;
  notes.forEach((note, i) => {
    const start = ctx.currentTime + i * 0.09;
    const node = ctx.createOscillator(),
      gain = ctx.createGain();
    node.type = 'triangle';
    node.frequency.setValueAtTime(note, start);
    node.frequency.exponentialRampToValueAtTime(note * 1.12, start + 0.1);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.15, start + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.19);
    node.connect(gain).connect(ctx.destination);
    node.start(start);
    node.stop(start + 0.2);
  });
}
document.addEventListener('pointerdown', enableSound);
document.addEventListener('keydown', enableSound);

for (const holder of document.querySelectorAll<HTMLElement>('[data-icon]')) {
  const id = holder.dataset.icon!;
  holder.innerHTML = customIcons[id]
    ? `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${customIcons[id]}</svg>`
    : icon(id, 20);
}
el('stage').insertAdjacentHTML('afterbegin', flourishes);
for (const mark of marks) {
  const box = el(mark);
  box.innerHTML = `
    <div class="mascot" aria-hidden="true">${face(mark)}</div>
    <div class="card">
      <div class="player-name"><b>${mark}</b><span></span></div>
      <strong></strong>
      <button class="seat-btn"></button>
    </div>`;
  box.querySelector('button')!.onclick = () => {
    if (me.canSit.includes(mark)) room.send({ t: 'sit', seat: mark });
    else share();
  };
}

function soundButton() {
  button('sound').innerHTML = icon(sound ? 'sound' : 'soundOff', 21);
  button('sound').title = sound ? 'Mute sounds' : 'Enable sounds';
  button('sound').setAttribute('aria-label', button('sound').title);
}
soundButton();
button('sound').onclick = () => {
  sound = !sound;
  try {
    localStorage.setItem('ttt-mute', sound ? '0' : '1');
  } catch {
    /* temporary */
  }
  soundButton();
  enableSound();
  ping(587, 783);
};

const positions = [
  'Top left',
  'Top middle',
  'Top right',
  'Middle left',
  'Center',
  'Middle right',
  'Bottom left',
  'Bottom middle',
  'Bottom right',
];
const cells = positions.map((name, cell) => {
  const b = document.createElement('button');
  b.setAttribute('aria-label', name);
  b.onclick = () => {
    if (game && !b.disabled) room.send({ t: 'move', cell, round: game.round, sticker });
  };
  grid.append(b);
  return b;
});
function ready(g: Game) {
  return marks.every(side => g.seats[side]?.awayUntil === 0);
}
function showCells(g: Game) {
  const mine = ready(g) && !g.result && me.seat === g.turn;
  grid.dataset.turn = g.turn;
  cells.forEach((b, cell) => {
    const mark = g.cells[cell];
    b.disabled = !mine || !!mark;
    b.classList.toggle('winning', g.line.includes(cell));
    b.classList.toggle('last', cell === g.last && !g.result);
    b.setAttribute('aria-label', positions[cell] + (mark ? ', ' + mark : ', empty'));
    const useSticker = mark ? g.stickers.includes(cell) : sticker;
    // Preserve settled marks when the turn changes or a new spectator joins.
    const key = [mark || (mine ? g.turn + '-preview' : 'empty'), useSticker, g.round].join('-');
    if (b.dataset.value === key) return;
    b.dataset.value = key;
    b.dataset.mark = mark ?? '';
    b.innerHTML = mark || mine ? (useSticker ? face(mark || g.turn) : ink(mark || g.turn)) : '';
  });
  const line = el('strike');
  if (g.line.length !== 3) line.removeAttribute('d');
  else {
    const point = (index: number) => (index % 3) * 100 + 50 + ' ' + (Math.floor(index / 3) * 100 + 50);
    line.setAttribute('d', 'M' + point(g.line[0]) + 'L' + point(g.line[2]));
  }
}
function tools() {
  button('marker').setAttribute('aria-pressed', String(!sticker));
  button('sticker').setAttribute('aria-pressed', String(sticker));
  if (game) showCells(game);
}
for (const name of ['marker', 'sticker'])
  button(name).onclick = () => {
    sticker = name === 'sticker';
    try {
      localStorage.setItem('ttt-sticker', sticker ? '1' : '0');
    } catch {
      /* temporary */
    }
    tools();
  };

function showSeats(g: Game) {
  for (const mark of marks) {
    const seat = g.seats[mark],
      box = el(mark),
      btn = box.querySelector('button')!;
    const yours = me.seat === mark;
    box.classList.toggle('turn', ready(g) && !g.result && g.turn === mark);
    box.classList.toggle('won', g.result === mark);
    box.classList.toggle('vacant', !seat);
    box.querySelector('.player-name span')!.textContent = yours ? 'You' : seat?.name ?? 'Open seat';
    const wins = g.score[mark];
    const stat = box.querySelector('strong')!;
    stat.textContent = seat?.awayUntil
      ? 'Reconnecting…'
      : g.rematch.includes(mark)
        ? 'Rematch ready'
        : !seat
          ? 'Waiting…'
          : wins + (wins === 1 ? ' win' : ' wins');
    const canJoin = me.canSit.includes(mark);
    const canInvite = me.seat && (!me.watchKey || (me.opponentKey && mark === 'O'));
    btn.hidden = !!seat || (!canJoin && !canInvite);
    stat.hidden = !btn.hidden;
    btn.textContent = canJoin ? 'Play as ' + mark : 'Invite player';
  }
}

function headline(g: Game) {
  const away = marks.find(side => g.seats[side]?.awayUntil);
  const empty = marks.find(side => !g.seats[side]);
  if (away) {
    const seconds = Math.max(0, Math.ceil((g.seats[away]!.awayUntil - Date.now() - offset) / 1000));
    return `Holding ${away}’s seat · ${seconds}s`;
  }
  if (empty) return me.seat ? 'Waiting for an opponent' : me.canSit.length ? 'A seat is open!' : 'Waiting for players';
  if (g.result === 'draw') return 'It’s a draw!';
  if (g.result) return g.result === me.seat ? 'You win!' : `${g.result} wins!`;
  return me.seat === g.turn ? `Your turn, ${g.turn}!` : `${g.turn}’s turn`;
}
setInterval(() => {
  if (game && marks.some(side => game?.seats[side]?.awayUntil)) el('headline').textContent = headline(game);
}, 1000);

function render(g: Game) {
  const old = game;
  game = g;
  el('visibility').textContent = me.watchKey ? 'Private game' : 'Public board';
  const start = el('private');
  start.querySelector('span')!.textContent = me.watchKey && me.seat ? 'New game' : 'Private game';
  // Put the private game action right beside the viewing status for the crowd.
  const target = me.seat ? document.querySelector('header')! : el('actions');
  if (start.parentElement !== target) target.insertBefore(start, me.seat ? el('invite') : el('stand'));
  el('watchers').querySelector('b')!.textContent = String(g.spectators);
  el('watchers').title = `${g.spectators} watching · You’re ${me.name}`;
  el('watchers').setAttribute('aria-label', g.spectators + ' watching');
  el('round').textContent = `Round ${g.round}  ·  ${g.score.draws} ${g.score.draws === 1 ? 'draw' : 'draws'}`;
  el('headline').textContent = headline(g);
  el('headline').dataset.mark = ready(g) ? g.result ?? g.turn : '';
  showSeats(g);
  tools();
  el('stand').hidden = !me.seat;
  el('tools').hidden = !me.seat || !!g.result;
  el('audience').hidden = !!me.seat;
  button('rematch').hidden = !me.seat || !g.result;
  if (me.seat && g.result) {
    const asked = g.rematch.includes(me.seat);
    button('rematch').textContent = asked ? 'Waiting for rematch…' : g.rematch.length ? 'Accept rematch' : 'Rematch';
    button('rematch').disabled = asked || !ready(g);
  }
  if (!old || old.round !== g.round) return;
  if (g.result && !old.result) {
    if (g.result === 'draw') ping(480, 380);
    else {
      ping(523, 659, 784, 1046);
      celebrate();
    }
  } else if (g.last !== null && g.last !== old.last) ping(g.cells[g.last] === 'X' ? 440 : 590);
}

function celebrate() {
  if (!motion.matches) return;
  for (let i = 0; i < 36; i++) {
    const piece = document.createElement('i');
    piece.style.background = ['#ff6145', '#4e79ff', '#ffce31', '#6fccad'][i % 4];
    piece.style.left = Math.random() * 100 + '%';
    el('bursts').append(piece);
    piece.animate(
      [{ transform: 'translateY(-25px)' }, { transform: 'translateY(105vh) rotate(' + Math.random() * 980 + 'deg)' }],
      { duration: 1250 + Math.random() * 1300, delay: Math.random() * 420, fill: 'both' },
    ).onfinish = () => piece.remove();
  }
}
REACTIONS.forEach((label, sticker) => {
  const b = document.createElement('button');
  b.textContent = label;
  b.title = 'Send ' + label;
  b.setAttribute('aria-label', b.title);
  b.onclick = () => room.send({ t: 'react', sticker });
  el('cheers').append(b);
});
function react(index: number, name: string, seat: Mark | null) {
  const tag = document.createElement('span');
  tag.className = 'reaction';
  tag.innerHTML = '<b></b><small></small>';
  tag.querySelector('b')!.textContent = REACTIONS[index];
  tag.querySelector('small')!.textContent = seat ? 'Player ' + seat : name;
  const left = Math.random() < 0.5;
  tag.style.left = (left ? 13 + Math.random() * 13 : 74 + Math.random() * 13) + '%';
  el('bursts').append(tag);
  window.setTimeout(() => tag.remove(), 2100);
}

function openSheet(id: string, title: string) {
  el('dialog-title').textContent = title;
  for (const section of sheet.querySelectorAll('section')) section.hidden = section.id !== id;
  if (!sheet.open) sheet.showModal();
}
sheet.addEventListener('click', e => {
  if (e.target === sheet) {
    const r = sheet.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) sheet.close();
  }
});
function share() {
  openSheet('sharing', me.watchKey ? 'Invite to private game' : 'Invite to Tic-Tac-Toe');
  el('about').textContent = me.watchKey
    ? 'Only people with a link can enter. The game expires after 30 minutes empty.'
    : 'Anyone can find this public board. Start a private game for a reserved opponent spot.';
  el('copy-status').textContent = '';
  el('opponent').hidden = !!me.watchKey && !me.opponentKey;
  el('seat-note').textContent = me.watchKey
    ? 'Send this to one friend. It gives them the O seat.'
    : 'The first two players get seats. Everyone else watches.';
  setLink('opponent', me.opponentKey ? inviteUrl(me.opponentKey) : inviteUrl());
  setLink('spectator', inviteUrl(me.watchKey, true));
}
function setLink(id: string, url: string) {
  const group = el(id);
  const input = group.querySelector('input')!;
  input.value = group.hidden ? '' : url;
  input.onfocus = () => input.select();
  group.querySelector('button')!.onclick = async () => {
    try {
      await navigator.clipboard.writeText(url);
      el('copy-status').textContent = id === 'opponent' ? 'Player link copied' : 'Watch link copied';
    } catch {
      input.focus();
      input.select();
      el('copy-status').textContent = 'Link selected. Copy it to share.';
    }
  };
}
function confirmAction(title: string, text: string, label: string, action: () => void) {
  openSheet('confirm', title);
  el('confirm').querySelector('p')!.textContent = text;
  const button = el('confirm').querySelector('button')!;
  button.textContent = label;
  button.onclick = () => {
    sheet.close();
    action();
  };
}
function newGame() {
  room.leave();
  history.replaceState(null, '', PATH + '#new');
  location.reload();
}
button('private').onclick = () => {
  if (me.seat)
    confirmAction(
      'Start a private game?',
      'You’ll give up this seat and get a new board with a link for your opponent.',
      'Start private game',
      newGame,
    );
  else newGame();
};
button('invite').onclick = share;
button('rules').onclick = () => openSheet('help', 'How to play');
button('stand').onclick = () =>
  confirmAction(
    'Give up your seat?',
    'This ends the match and resets the score. You’ll stay here to watch.',
    'Give up seat',
    () => room.send({ t: 'stand' }),
  );
button('rematch').onclick = () => room.send({ t: 'rematch' });
el('exit').onclick = e => {
  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) room.leave();
};
window.addEventListener('keydown', e => {
  if (sheet.open || !game || e.repeat || e.metaKey || e.altKey || e.ctrlKey) return;
  if (/^[1-9]$/.test(e.key)) cells[Number(e.key) - 1].click();
});

const room = createConnection(
  (event, joining) => {
    switch (event.t) {
      case 'hello':
        me = event.me;
        render(event.game);
        if (joining === 'create') share();
        break;
      case 'me':
        me = event.me;
        if (game) render(game);
        break;
      case 'state':
        render(event.game);
        break;
      case 'react':
        react(event.sticker, event.name, event.seat);
        break;
      case 'error':
        notify(event.message);
        break;
    }
  },
  () => {
    sheet.close();
    game = undefined;
  },
);
(el('gate') as HTMLDialogElement).showModal();
room.connect();
