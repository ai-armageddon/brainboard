import { icon } from '../icons';
import { LISTING, PATH, type Listing as MatchListing } from '../tictactoe/room';
import { DIRECTORY_URL, ROOM_URL, type Listing } from './room';
import './stickers.css';
import './discover.css';

// Each listing refreshes independently. A slow game shouldn't stall the other count.
function poll<T>(url: string, update: (value: T | null) => void) {
  let pending = false;
  return async () => {
    if (pending) return;
    pending = true;
    try {
      const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      update(response.ok ? await response.json() : null);
    } catch {
      update(null);
    } finally {
      pending = false;
    }
  };
}

function counter(card: HTMLElement) {
  const live = card.querySelector<HTMLElement>('[role=status]')!;
  const [main, detail] = live.querySelectorAll('span');
  return (count: string, extra: string, open: boolean) => {
    live.dataset.open = String(open);
    if (main.textContent !== count) main.textContent = count;
    if (detail.textContent !== extra) detail.textContent = extra;
  };
}

export function publicGames(root: HTMLElement, scratch: boolean) {
  const safe = `referrerpolicy="no-referrer" ${scratch ? 'target="_blank" rel="noopener"' : ''}`;
  const counts = '<div class="km-status" role="status"><span>Checking room…</span><span></span></div>';
  root.innerHTML = `
    <div class="km-shelf">
      <article class="km-listing km-land" aria-labelledby="km-title">
        ${counts}
        <div class="km-cast" aria-hidden="true">
          <svg viewBox="0 0 310 184" fill="#ffe370">
            <path d="M53 17Q55 32 66 34Q55 36 53 51Q51 36 40 34Q51 32 53 17ZM259 21Q261 31 269 33Q261 35 259 45Q257 35 249 33Q257 31 259 21Z"/>
            <path fill="#ef91ff" d="M80 14Q81 21 86 22Q81 23 80 30Q79 23 74 22Q79 21 80 14ZM235 36Q236 43 241 44Q236 45 235 52Q234 45 229 44Q234 43 235 36Z"/>
          </svg>
          <i data-cat="1" class="km-cat"></i><i data-cat="2" class="km-cat"></i><i data-cat="0" class="km-cat"></i>
        </div>
        <span class="km-series">Meow Land</span>
        <h3 id="km-title" class="km-logo">Kittens <em>MAXX</em></h3>
        <p>Vote for kittens, chase yarn and doodle together. Take a turn as the room DJ.</p>
        <div class="km-actions">
          <a ${safe} class="km-primary" href="${ROOM_URL}" tabindex="0"><span>Join board</span> ${icon('chevronRight', 18)}</a>
        </div>
      </article>
      <article class="km-listing km-table" aria-labelledby="xo-title">
        ${counts}
        <div class="km-cast" aria-hidden="true">
          <img src="/tictactoe/x.svg" alt=""><img src="/tictactoe/o.svg" alt="">
          <strong>VS</strong>
        </div>
        <span class="km-series">Three in a row</span>
        <h3 id="xo-title" class="km-logo">Tic-<em>Tac</em>-Toe</h3>
        <p>Claim a seat or cheer from the sidelines. Start a private game to play a friend.</p>
        <div class="km-actions">
          <a ${safe} class="km-play km-primary" href="${PATH}">Play ${icon('chevronRight', 16)}</a>
          <a ${safe} class="km-watch" href="${PATH}#watch">${icon('eye', 17)} Watch</a>
          <a ${safe} class="km-private" href="${PATH}#new">${icon('plus', 16)} Private game</a>
        </div>
      </article>
    </div>
    <p class="km-disclosure">${icon('users', 18)}<span>Public games use nicknames. Your profile stays private. Kittens MAXX resets when everyone leaves.</span></p>`;

  const kittens = root.querySelector<HTMLElement>('.km-land')!;
  const reportKittens = counter(kittens);
  const join = kittens.querySelector('a')!;
  const label = join.querySelector('span')!;
  const refreshKittens = poll<Listing>(DIRECTORY_URL, room => {
    if (!room) return reportKittens('Live count unavailable', '', false);
    const full = room.count >= room.capacity;
    reportKittens(`${room.count} / ${room.capacity} people`, `+ ${room.bots} ${room.bots === 1 ? 'bot' : 'bots'}`, !full);
    if (full && join.hasAttribute('href')) {
      join.removeAttribute('href');
      join.setAttribute('aria-disabled', 'true');
      label.textContent = 'Board full';
    } else if (!full && !join.hasAttribute('href')) {
      join.href = ROOM_URL;
      join.removeAttribute('aria-disabled');
      label.textContent = 'Join board';
    }
  });

  const table = root.querySelector<HTMLElement>('.km-table')!;
  const reportMatch = counter(table);
  const play = table.querySelector<HTMLAnchorElement>('.km-play')!;
  const watch = table.querySelector<HTMLAnchorElement>('.km-watch')!;
  const refreshMatch = poll<MatchListing>(LISTING, room => {
    if (!room) return reportMatch('Live count unavailable', '', false);
    const held = room.reserved ?? 0;
    const full = room.players + held >= 2;
    reportMatch(`${room.players} / 2 playing${held ? ` · ${held} held` : ''}`, `${room.spectators} watching`, !full);
    // The full public table still accepts spectators. Private tables never affect the listing.
    if (full && document.activeElement === play) watch.focus({ preventScroll: true });
    play.hidden = full;
    watch.classList.toggle('km-primary', full);
  });
  return () => Promise.all([refreshKittens(), refreshMatch()]);
}
