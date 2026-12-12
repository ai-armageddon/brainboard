import { icon } from './icons';
import './video-player.css';

function clock(seconds: number) {
  const t = Math.floor(seconds);
  const minutes = Math.floor(t / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${minutes >= 60 ? Math.floor(minutes / 60) + ':' + pad(minutes % 60) : minutes}:${pad(t % 60)}`;
}

/** Keep playback controls clear of small writing, including the bottom of the board. */
export function videoPlayer(video: HTMLVideoElement, recording?: { duration: number; audio: boolean }) {
  const kind = recording ? 'recording' : 'demo';
  const player = document.createElement('div');
  player.className = 'video-player';
  player.innerHTML = `
    <div class="video-controls">
      <button type="button" class="video-play" aria-label="Play ${kind}">
        <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
          <path d="M4 3.1q0-1.6 1.5-.8l10 5.9q1.2.8 0 1.6l-10 5.9Q4 16.5 4 15z"/>
          <path d="M3 2h4.5v14H3zm7.5 0H15v14h-4.5z"/>
        </svg>
      </button>
      <input type="range" aria-label="Seek in ${kind}" min="0" step="0.1" value="0" disabled>
      <span class="video-time"></span>
      ${recording?.audio ? `<button type="button" class="video-sound" aria-label="Mute">${icon('sound', 18)}</button>` : ''}
      <button type="button" class="video-full" aria-label="Enter fullscreen">${icon('fit', 22)}</button>
    </div>`;
  const play = player.querySelector('button')!;
  const seek = player.querySelector('input')!;
  const time = player.querySelector('span')!;
  const full = player.querySelector<HTMLButtonElement>('.video-full')!;
  const sound = player.querySelector<HTMLButtonElement>('.video-sound');
  if (sound) {
    sound.addEventListener('click', () => { video.muted = !video.muted; });
    video.addEventListener('volumechange', () => {
      sound.innerHTML = icon(video.muted ? 'soundOff' : 'sound', 18);
      sound.setAttribute('aria-label', video.muted ? 'Unmute' : 'Mute');
    });
  }
  video.replaceWith(player);
  player.prepend(video);
  video.controls = false;
  video.preload = 'metadata';

  function toggle() {
    play.focus({ preventScroll: true });
    if (video.paused) void video.play().catch(error => {
      if (error.name !== 'AbortError') fallback();
    });
    else video.pause();
  }
  function fallback() {
    // Retain the poster and the browser's own error or playback UI.
    video.controls = true;
    player.querySelector('.video-controls')?.remove();
    video.removeEventListener('click', toggle);
  }
  const updatePlay = () => {
    play.classList.toggle('playing', !video.paused);
    play.setAttribute('aria-label', (video.ended ? 'Replay ' : video.paused ? 'Play ' : 'Pause ') + kind);
  };
  let frame = 0;
  const updateTime = () => {
    cancelAnimationFrame(frame);
    const { currentTime } = video;
    const duration = Number(seek.max);
    if (!duration) return;
    seek.value = String(currentTime);
    seek.style.setProperty('--played', `${100 * currentTime / duration}%`);
    const label = `${clock(currentTime)} / ${clock(duration)}`;
    if (label !== time.textContent) {
      time.textContent = label;
      seek.setAttribute('aria-valuetext', label);
    }
    if (!video.paused && player.isConnected) frame = requestAnimationFrame(updateTime);
  };
  const setDuration = () => {
    // WebM takes can have no duration in their header until the end is reached.
    const known = Number.isFinite(video.duration);
    const seconds = known ? video.duration : recording?.duration;
    if (!seconds) return;
    seek.max = String(seconds);
    seek.disabled = !known;
    updateTime();
  };
  play.addEventListener('click', toggle);
  video.addEventListener('click', toggle);
  player.addEventListener('keydown', event => {
    if (video.controls || event.target instanceof HTMLButtonElement || event.key !== ' ') return;
    event.preventDefault();
    if (!event.repeat) toggle();
  });
  video.addEventListener('error', fallback, { once: true });
  for (const event of ['play', 'pause', 'ended', 'seeked']) video.addEventListener(event, updatePlay);
  for (const event of ['play', 'pause', 'seeked']) video.addEventListener(event, updateTime);
  video.addEventListener('durationchange', setDuration);
  seek.addEventListener('input', () => { video.currentTime = seek.valueAsNumber; });
  setDuration();

  if (document.fullscreenEnabled) {
    full.addEventListener('click', () => {
      if (document.fullscreenElement === player) void document.exitFullscreen();
      else void player.requestFullscreen().catch(() => { full.hidden = true; });
    });
    player.addEventListener('fullscreenchange', () => {
      const active = document.fullscreenElement === player;
      full.innerHTML = icon(active ? 'shrink' : 'fit', 22);
      full.setAttribute('aria-label', active ? 'Exit fullscreen' : 'Enter fullscreen');
    });
  } else if ('webkitEnterFullscreen' in video && typeof video.webkitEnterFullscreen === 'function') {
    full.addEventListener('click', video.webkitEnterFullscreen.bind(video));
  } else full.hidden = true;
  if (video.error) fallback();
}

// Article markup still has native controls when JavaScript is unavailable.
document.querySelectorAll<HTMLVideoElement>('.guide-film > video').forEach(video => videoPlayer(video));
