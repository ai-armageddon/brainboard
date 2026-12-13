import '@fontsource/bangers/latin-400.css';
import './style.css';
import { icon } from '../icons';
import type { PlayHost } from '../play';
import { S } from '../state';
import { toast } from '../ui';
import { doodles, face, gridLines, ink } from './art';
import { createConnection } from './connection';
import { makeDialog } from './dialog';
import { PATH, REACTIONS, type Game, type Identity, type Mark } from './room';

const marks = ['X', 'O'] as const;
const motion = matchMedia('(prefers-reduced-motion: no-preference)');
const ready = (g: Game) => marks.every(side => g.seats[side]?.awayUntil === 0);

export function mount(host: PlayHost) {
  const { world, dock } = host;
  const arena = document.createElement('section');
  arena.className = 'ttt';
  arena.setAttribute('aria-label', 'Tic-Tac-Toe');
  arena.innerHTML = `
    ${doodles}
    <h1><span>Tic</span> Tac <span>Toe</span></h1>
    <div class="ttt-caption"></div>
    <div class="ttt-grid" role="group" aria-label="Tic-Tac-Toe board">${gridLines}</div>
    <div class="ttt-status" role="status">Joining the game…</div>
    <div class="ttt-actions">
      <div class="ttt-markers" role="group" aria-label="Choose a mark" hidden>
        <button data-action="marker">${icon('pen', 23)}Marker</button>
        <button data-action="sticker" aria-label="Sticker">${face('X')}Sticker</button>
      </div>
      <button data-action="rematch" hidden>Rematch</button>
      <div class="ttt-watching" hidden>You’re watching</div>
    </div>
    <div class="ttt-bursts" aria-hidden="true"></div>`;
  world.append(arena);

  const commands = document.createElement('div');
  commands.className = 'ttt-commands';
  commands.innerHTML = `
    <button class="cbtn" data-action="private" aria-label="Start private game" title="Start private game">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
        <rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 15v2"/>
      </svg>Private game
    </button>
    <button class="cbtn" data-action="invite">${icon('link', 17)}Invite</button>
    <button class="cbtn" data-action="react" aria-label="Send a reaction" title="Send a reaction">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9"/><path d="M8.5 14q3.5 5 7 0M9 9v1M15 9v1"/>
      </svg>
    </button>
    <button class="cbtn" data-action="sound"></button>
    <button class="cbtn" data-action="help" aria-label="How to play" title="How to play">?</button>`;
  dock.append(commands);

  const el = (cls: string) => arena.querySelector<HTMLElement>('.ttt-' + cls)!;
  const button = (action: string) =>
    (['marker', 'sticker', 'rematch'].includes(action) ? arena : commands).querySelector<HTMLButtonElement>(
      `[data-action="${action}"]`,
    )!;
  const dialog = makeDialog(sticker => room.send({ t: 'react', sticker }));
  const grid = el('grid');
  let game: Game | undefined;
  let me: Identity;
  let offset = 0;
  let sticker = false;
  let sound = true;
  let audio: AudioContext | undefined;
  try {
    sticker = localStorage.getItem('ttt-sticker') === '1';
    sound = localStorage.getItem('ttt-mute') !== '1';
  } catch {
    /* use the defaults */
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

  for (const scope of [arena, commands]) {
    scope.addEventListener('pointerdown', enableSound);
    scope.addEventListener('keydown', enableSound);
  }

  for (const mark of marks) {
    const box = document.createElement('section');
    box.className = 'ttt-player ttt-' + mark;
    box.setAttribute('aria-label', 'Player ' + mark);
    box.innerHTML = `
      <div class="ttt-mascot" aria-hidden="true">${face(mark)}</div>
      <div class="ttt-note">
        <div class="ttt-name"><b>${mark}</b><span></span></div>
        <strong></strong>
        <button hidden></button>
      </div>`;
    box.querySelector('button')!.onclick = () => {
      if (!game) return;
      if (me.seat === mark) {
        dialog.confirm(
          'Give up your seat?',
          'This ends the match and resets the score. You’ll stay here to watch.',
          'Give up seat',
          () => room.send({ t: 'stand' }),
        );
      } else if (me.canSit.includes(mark)) room.send({ t: 'sit', seat: mark });
      else dialog.share(me);
    };
    arena.append(box);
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
      const seat = g.seats[mark];
      const box = el(mark);
      const btn = box.querySelector('button')!;
      const yours = me.seat === mark;
      box.classList.toggle('turn', ready(g) && !g.result && g.turn === mark);
      box.classList.toggle('won', g.result === mark);
      box.classList.toggle('vacant', !seat);
      const name = box.querySelector('.ttt-name span')!;
      name.textContent = seat ? seat.name + (yours ? ' (you)' : '') : 'Open seat';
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
      btn.hidden = !yours && (!!seat || (!canJoin && !canInvite));
      stat.hidden = !seat && !btn.hidden;
      btn.textContent = yours ? 'Give up seat' : canJoin ? 'Play as ' + mark : 'Invite player';
    }
  }

  function headline(g: Game) {
    const away = marks.find(side => g.seats[side]?.awayUntil);
    const empty = marks.find(side => !g.seats[side]);
    if (away) {
      const seconds = Math.max(0, Math.ceil((g.seats[away]!.awayUntil - Date.now() - offset) / 1000));
      return `Holding ${away}’s seat · ${seconds}s`;
    }
    if (empty)
      return me.seat ? 'Waiting for an opponent' : me.canSit.length ? 'A seat is open!' : 'Waiting for players';
    if (g.result === 'draw') return 'It’s a draw!';
    if (g.result) return g.result === me.seat ? 'You win!' : `${g.result} wins!`;
    return me.seat === g.turn ? `Your turn, ${g.turn}!` : `${g.turn}’s turn`;
  }
  setInterval(() => {
    if (game && marks.some(side => game?.seats[side]?.awayUntil)) el('status').textContent = headline(game);
  }, 1000);

  function render(g: Game) {
    const old = game;
    game = g;
    const label = me.watchKey ? 'Private' : 'Public';
    el('caption').textContent =
      `${label} · Round ${g.round} · ${g.score.draws} ${g.score.draws === 1 ? 'draw' : 'draws'} · ${g.spectators} watching`;
    el('status').textContent = headline(g);
    el('status').dataset.mark = ready(g) ? g.result ?? g.turn : '';
    showSeats(g);
    tools();
    el('markers').hidden = !me.seat || !!g.result;
    if (me.seat) button('sticker').querySelector('img')!.src = '/tictactoe/' + me.seat.toLowerCase() + '.svg';
    el('watching').hidden = !!me.seat;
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
        [{ transform: 'translateY(-25px)' }, { transform: 'translateY(590px) rotate(' + Math.random() * 980 + 'deg)' }],
        { duration: 1250 + Math.random() * 1300, delay: Math.random() * 420, fill: 'both' },
      ).onfinish = () => piece.remove();
    }
  }
  function react(index: number, name: string, seat: Mark | null) {
    const tag = document.createElement('span');
    tag.className = 'ttt-reaction';
    tag.innerHTML = '<b></b><small></small>';
    tag.querySelector('b')!.textContent = REACTIONS[index];
    tag.querySelector('small')!.textContent = seat ? 'Player ' + seat : name;
    const left = Math.random() < 0.5;
    tag.style.left = (left ? 13 + Math.random() * 13 : 74 + Math.random() * 13) + '%';
    el('bursts').append(tag);
    window.setTimeout(() => tag.remove(), 2100);
  }

  function newGame() {
    room.leave();
    history.replaceState(null, '', PATH + '#new');
    location.reload();
  }
  button('private').onclick = () => {
    if (me?.seat)
      dialog.confirm(
        'Start a private game?',
        'You’ll give up this seat and get a new board with a link for your opponent.',
        'Start private game',
        newGame,
      );
    else newGame();
  };
  button('invite').onclick = () => {
    if (game) dialog.share(me);
  };
  button('react').onclick = dialog.cheer;
  button('help').onclick = dialog.help;
  button('rematch').onclick = () => room.send({ t: 'rematch' });

  window.addEventListener('keydown', e => {
    if (
      !game ||
      e.defaultPrevented ||
      e.repeat ||
      e.metaKey ||
      e.altKey ||
      e.ctrlKey ||
      e.shiftKey ||
      S.editing ||
      S.tool !== 'select' ||
      S.selected.size ||
      !/^[1-9]$/.test(e.key)
    )
      return;
    const target = e.target;
    if (
      !(target instanceof HTMLElement) ||
      (target !== document.body && !target.closest('#viewport')) ||
      target.closest('input, select, textarea, [contenteditable]') ||
      document.querySelector(
        'dialog[open], .auth-backdrop, #home:not([hidden]), #menu:not([hidden]), #shortcuts:not([hidden])',
      )
    )
      return;
    const cell = cells[Number(e.key) - 1];
    if (cell.disabled) return;
    e.preventDefault();
    enableSound();
    cell.click();
  });
  const room = createConnection(
    (event, joining) => {
      switch (event.t) {
        case 'board':
          host.receive(event.data);
          break;
        case 'hello':
          me = event.me;
          offset = event.now - Date.now();
          render(event.game);
          if (joining === 'create') dialog.share(me);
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
          toast(event.message);
          break;
      }
    },
    () => {
      dialog.close();
      game = undefined;
      host.offline();
    },
  );
  host.connect(data => room.send({ t: 'board', data }));
  host.onLeave = () => room.leave();
  room.connect();
}
