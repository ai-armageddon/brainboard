import { icon } from '../icons';
import { DIRECTORY_URL, ROOM_URL, type Listing } from './room';
import './stickers.css';
import './discover.css';

export function publicGames(root: HTMLElement, scratch: boolean) {
  root.innerHTML = `
    <article class="km-listing">
      <div class="km-hero">
        <div class="km-status"><span role="status">Checking room…</span><span data-bots></span></div>
        <div class="km-cast" aria-hidden="true">
          <i data-cat="1" class="km-cat"></i><i data-cat="2" class="km-cat"></i><i data-cat="0" class="km-cat"></i>
        </div>
        <div class="km-info">
          <span>MEOW LAND</span>
          <h3 class="km-logo">Kittens <em>MAXX</em></h3>
          <p>Pick your favorite kitten, race for yarn and doodle together. Take a turn as the room DJ.</p>
          <a referrerpolicy="no-referrer" ${scratch ? 'target="_blank" rel="noopener"' : ''}>Join board ${icon('chevronRight', 18)}</a>
        </div>
      </div>
    </article>
    <p class="km-disclosure">${icon('users', 18)}<span>Anyone can join. You get a kitten nickname. Your profile stays private. The board resets when everyone leaves.</span></p>`;
  const status = root.querySelector<HTMLElement>('[role=status]')!;
  const bots = root.querySelector<HTMLElement>('[data-bots]')!;
  const button = root.querySelector('a')!;
  let pending = false;
  return async () => {
    if (pending) return;
    pending = true;
    try {
      const response = await fetch(DIRECTORY_URL, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (!response.ok) throw new Error();
      const { count, capacity, bots: countBots }: Listing = await response.json();
      status.dataset.open = String(count < capacity);
      status.textContent = `${count} / ${capacity} people`;
      bots.textContent = `+ ${countBots} bots`;
      if (count >= capacity) {
        button.textContent = 'Board full';
        button.removeAttribute('href');
        return;
      }
      button.innerHTML = 'Join board ' + icon('chevronRight', 18);
      button.href = ROOM_URL;
    } catch {
      status.textContent = 'Room unavailable';
      status.dataset.open = 'false';
      bots.textContent = '';
      button.textContent = 'Reconnecting…';
      button.removeAttribute('href');
    } finally {
      pending = false;
    }
  };
}
