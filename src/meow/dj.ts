import { icon } from '../icons';
import { makeAudio, SONGS } from './audio';
import type { Action, Game, Music } from './room';

function videoId(text: string) {
  try {
    const url = new URL(text);
    if (!['https:', 'http:'].includes(url.protocol)) return;
    const host = url.hostname.replace(/^(www|m|music)\./, '');
    const [path, id] = url.pathname.slice(1).split('/');
    const result =
      host === 'youtu.be'
        ? path
        : host !== 'youtube.com'
          ? null
          : path === 'watch'
            ? url.searchParams.get('v')
            : ['shorts', 'embed', 'live'].includes(path)
              ? id
              : null;
    if (result && /^[\w-]{11}$/.test(result)) return result;
  } catch {
    /* Show an inline validation error. */
  }
}

export const musicPanel = `
  <section id="km-dj" hidden>
    <h2>DJ booth</h2>
    <p id="km-dj-status"></p>
    <button id="km-claim" class="primary"></button>
    <h3>Room soundtrack</h3>
    <div id="km-tracks"></div>
    <form id="km-link" hidden>
      <label for="km-youtube">YouTube video</label>
      <div><input id="km-youtube" type="url" required maxlength="1024" placeholder="Paste a YouTube link"><button class="primary">Share</button></div>
      <p>Each listener chooses whether to watch. Sharing a new video stops the previous one.</p>
    </form>
    <div id="km-screen" hidden><button id="km-view" class="primary">Watch DJ video</button><button id="km-end">Stop sharing</button></div>
    <h3>My sound</h3>
    <div class="km-volume">
      <label><input type="checkbox" id="km-music"> Music</label>
      <input id="km-volume" type="range" aria-label="Music volume" min="0" max="1" step=".05">
    </div>
    <label><input type="checkbox" id="km-sfx"> Sound effects</label>
  </section>`;

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById('km-' + id) as T;
export function initDJ(send: (action: Action) => void, now: () => number, notify: (text: string) => void) {
  const audio = makeAudio();
  const music = byId<HTMLInputElement>('music'),
    volume = byId<HTMLInputElement>('volume'),
    sfx = byId<HTMLInputElement>('sfx');
  const sound = byId('sound'),
    booth = byId('booth'),
    claim = byId<HTMLButtonElement>('claim');
  const video = byId<HTMLInputElement>('youtube');
  const player = document.createElement('dialog');
  player.id = 'km-video';
  player.className = 'panel';
  player.setAttribute('aria-label', 'DJ video');
  player.innerHTML = `<button class="cbtn" aria-label="Close video">${icon('close', 18)}</button><div></div>`;
  document.body.append(player);
  byId('watch').hidden = true;
  const tracks = byId('tracks');
  let active: Music | undefined;
  let self = '',
    dj = '',
    unlocked = false;

  music.checked = sfx.checked = true;
  volume.value = '.4';
  try {
    music.checked = localStorage.getItem('km-music') !== 'off';
    sfx.checked = localStorage.getItem('km-sfx') !== 'off';
    volume.value = localStorage.getItem('km-volume') ?? '.4';
  } catch {
    /* Preferences only last this visit. */
  }
  function remember() {
    try {
      localStorage.setItem('km-music', music.checked ? 'on' : 'off');
      localStorage.setItem('km-sfx', sfx.checked ? 'on' : 'off');
      localStorage.setItem('km-volume', volume.value);
    } catch {
      /* Private mode. */
    }
  }

  function listen() {
    const playing = unlocked && music.checked && +volume.value > 0 && active && !player.open;
    audio.volume(+volume.value);
    if (playing && active) audio.play(active.track, (now() - active.start) / 1000);
    else audio.stop();
    sound.innerHTML = icon(playing ? 'sound' : 'soundOff', 18);
    const tip = player.open ? 'Return to music' : playing ? 'Mute music' : 'Play music';
    sound.dataset.tip = tip;
    sound.setAttribute('aria-label', tip);
    booth.dataset.tip = active ? 'DJ booth · ' + SONGS[active.track] : 'DJ booth';
  }
  const gestures = new AbortController();
  async function unlock() {
    if (unlocked) return;
    try {
      await audio.unlock();
      unlocked = true;
      gestures.abort();
      listen();
    } catch {
      notify('Audio unavailable. Tap the speaker to try again.');
    }
  }
  // Browsers require a local gesture. A DJ can never unmute someone else's device.
  document.addEventListener(
    'pointerdown',
    e => {
      if (!sound.contains(e.target as Node) && !byId('gate').contains(e.target as Node)) void unlock();
    },
    { capture: true, signal: gestures.signal },
  );
  document.addEventListener(
    'keydown',
    e => {
      if (e.target !== sound) void unlock();
    },
    { capture: true, signal: gestures.signal },
  );
  function closeVideo() {
    player.close();
    player.querySelector('div')!.replaceChildren();
    listen();
  }
  sound.onclick = () => {
    music.checked = !unlocked || !music.checked || player.open || !+volume.value;
    if (!+volume.value) volume.value = '.4';
    void unlock();
    closeVideo();
    remember();
  };
  volume.oninput = () => {
    music.checked = +volume.value > 0;
    listen();
    remember();
  };
  music.onchange = () => {
    if (music.checked && !+volume.value) volume.value = '.4';
    if (music.checked) closeVideo();
    else listen();
    remember();
  };
  sfx.onchange = () => {
    remember();
    if (sfx.checked) audio.effect('meow');
  };
  claim.onclick = () => send({ t: self === active?.dj ? 'leave-dj' : 'dj' });
  SONGS.forEach((name, track) => {
    const b = document.createElement('button');
    b.textContent = name;
    b.onclick = () => send({ t: 'track', track });
    tracks.append(b);
  });
  video.oninput = () => video.setCustomValidity('');
  byId('link').onsubmit = e => {
    e.preventDefault();
    const id = videoId(video.value);
    if (!id) {
      video.setCustomValidity('Paste a YouTube watch, Shorts or youtu.be link.');
      video.reportValidity();
      return;
    }
    send({ t: 'video', video: id });
    video.value = '';
  };
  function watch() {
    // Only contact YouTube after the listener opts in. Keep its controls visible.
    if (!active?.video || document.hidden) return;
    byId<HTMLDialogElement>('popup').close();
    const frame = document.createElement('iframe');
    const start = Math.max(0, Math.floor((now() - active.videoStart) / 1000));
    frame.title = 'DJ’s YouTube video';
    frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    frame.src = 'https://www.youtube-nocookie.com/embed/' + active.video + '?autoplay=1&playsinline=1&start=' + start;
    player.querySelector('div')!.replaceChildren(frame);
    if (!player.open) player.show();
    listen();
  }
  byId('end').onclick = () => send({ t: 'video', video: null });
  byId('watch').onclick = byId('view').onclick = watch;
  player.querySelector('button')!.onclick = closeVideo;
  player.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape') closeVideo();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && player.open) closeVideo();
    if (!document.hidden) listen();
  });

  function clock() {
    if (!active || byId('dj').hidden) return;
    const who = active.dj === self ? 'Your turn' : dj + ' is DJing';
    const status = active.dj
      ? who + ' · ' + Math.max(0, Math.ceil((active.until - now()) / 1000)) + 's left'
      : 'Pick the room’s music for two minutes. Everyone controls their own volume.';
    if (byId('dj-status').textContent !== status) byId('dj-status').textContent = status;
  }
  function sync(game: Game, you: string) {
    self = you;
    const state = game.music;
    const changed = state.video !== active?.video || state.videoStart !== active?.videoStart;
    active = state;
    dj = game.players.find(p => p.id === state.dj)?.name ?? 'Someone';
    const mine = state.dj === self;
    claim.disabled = !!state.dj && !mine;
    claim.textContent = mine ? 'Leave DJ booth' : state.dj ? 'Booth occupied' : 'Be the DJ';
    tracks.querySelectorAll('button').forEach((b, i) => {
      b.disabled = !mine;
      b.setAttribute('aria-pressed', String(i === state.track));
    });
    byId('link').hidden = !mine;
    byId('watch').hidden = byId('screen').hidden = !state.video;
    byId('end').hidden = !mine;
    if (state.video && changed) notify(dj + ' shared a YouTube video. Tap ▶ to watch.');
    if (changed) closeVideo();
    else listen();
    clock();
  }
  function pause() {
    active = undefined;
    byId('watch').hidden = true;
    video.value = '';
    closeVideo();
  }
  listen();
  return {
    sync,
    clock,
    pause,
    closeVideo,
    effect(name: Parameters<typeof audio.effect>[0]) {
      if (sfx.checked && !document.hidden) audio.effect(name);
    },
  };
}
