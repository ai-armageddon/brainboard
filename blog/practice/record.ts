import { panBoard } from './pan-board';

const practice = document.querySelector<HTMLElement>('.record-practice')!;
const options = practice.querySelector<HTMLFieldSetElement>('fieldset')!;
const tabAudio = options.querySelector<HTMLInputElement>('[name=tabAudio]')!;
const mic = options.querySelector<HTMLInputElement>('[name=mic]')!;
const canvas = practice.querySelector('canvas')!;
const preview = practice.querySelector('video')!;
const readout = practice.querySelector<HTMLElement>('.rec-readout')!;
const feedback = practice.querySelector<HTMLElement>('[role=status]')!;
const start = practice.querySelector<HTMLButtonElement>('[data-action=start]')!;
const stop = practice.querySelector<HTMLButtonElement>('[data-action=stop]')!;
const play = practice.querySelector<HTMLButtonElement>('[data-action=play]')!;
const again = practice.querySelector<HTMLButtonElement>('.reset')!;
const board = panBoard(canvas);

interface Take {
  streams: MediaStream[];
  mixer?: AudioContext;
  recorder?: MediaRecorder;
  timer?: number;
}
let active: Take | undefined;
let previewURL = '';
let boardReady = false;
const supported = typeof MediaRecorder !== 'undefined' && typeof canvas.captureStream === 'function';

function release(take: Take) {
  clearInterval(take.timer);
  for (const stream of take.streams) for (const track of stream.getTracks()) track.stop();
  if (take.mixer && take.mixer.state !== 'closed') void take.mixer.close();
}

function clearPreview() {
  preview.pause();
  preview.removeAttribute('src');
  preview.load();
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = '';
}

function setup() {
  clearPreview();
  preview.hidden = play.hidden = again.hidden = stop.hidden = readout.hidden = true;
  canvas.hidden = start.hidden = options.hidden = false;
  start.disabled = !boardReady || !supported;
  options.disabled = false;
  play.textContent = 'Play preview';
  board.paint();
}

// Permissions can resolve after the reader has left the page.
function own(take: Take, stream: MediaStream) {
  take.streams.push(stream);
  if (active !== take) {
    for (const track of stream.getTracks()) track.stop();
    throw new Error('Capture ended.');
  }
  return stream;
}

async function record() {
  if (active || !boardReady || !supported) return;
  const take: Take = { streams: [] };
  active = take;
  start.disabled = options.disabled = true;
  let failed = false;
  try {
    const tracks: MediaStreamTrack[] = [];
    if (tabAudio.checked) {
      feedback.textContent = 'Choose this tab and enable its audio in the sharing picker.';
      const tab = own(take, await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: true }));
      const track = tab.getAudioTracks()[0];
      if (!track) throw new Error('Tab audio wasn’t shared. Enable audio in the picker or uncheck Tab audio to continue.');
      tracks.push(track);
    }
    if (mic.checked) {
      feedback.textContent = 'Allow microphone access to include your narration.';
      const voice = own(take, await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } }));
      const track = voice.getAudioTracks()[0];
      if (!track) throw new Error('Microphone unavailable. Choose another input or uncheck Microphone.');
      tracks.push(track);
    }
    const output = own(take, canvas.captureStream(20));
    if (tracks.length === 1) output.addTrack(tracks[0]);
    if (tracks.length === 2) {
      const mixer = take.mixer = new AudioContext();
      const mix = mixer.createMediaStreamDestination();
      for (const track of tracks) mixer.createMediaStreamSource(new MediaStream([track])).connect(mix);
      await mixer.resume();
      if (active !== take) throw new Error('Capture ended.');
      output.addTrack(mix.stream.getAudioTracks()[0]);
    }

    const recorder = take.recorder = new MediaRecorder(output);
    const chunks: Blob[] = [];
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onerror = () => { failed = true; if (recorder.state !== 'inactive') recorder.stop(); };
    recorder.onstop = () => {
      if (active !== take) return;
      active = undefined;
      release(take);
      setup();
      if (failed || !chunks.length) {
        feedback.textContent = 'The recording could not be played. Try a new take.';
        return;
      }
      const blob = new Blob(chunks, { type: recorder.mimeType || chunks[0].type });
      previewURL = URL.createObjectURL(blob);
      preview.src = previewURL;
      canvas.hidden = options.hidden = start.hidden = true;
      preview.hidden = play.hidden = again.hidden = false;
      feedback.textContent = 'Your preview is ready.';
      play.focus({ preventScroll: true });
    };
    recorder.start(500);
    start.hidden = true;
    stop.disabled = false;
    stop.hidden = readout.hidden = false;
    canvas.focus({ preventScroll: true });
    feedback.textContent = 'Recording. Drag the board or use the arrow keys to pan.';
    const began = performance.now();
    const frame = () => {
      // Repaint stationary frames too so an unmoving board still produces a playable video.
      board.paint();
      const seconds = Math.floor((performance.now() - began) / 1000);
      const label = `Recording · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      if (readout.textContent !== label) readout.textContent = label;
    };
    frame();
    take.timer = window.setInterval(frame, 50);
  } catch (error) {
    if (active !== take) return;
    release(take);
    active = undefined;
    setup();
    feedback.textContent = error instanceof DOMException && error.name === 'NotAllowedError'
      ? 'Audio permission was declined. Try again or uncheck that audio source.'
      : error instanceof Error ? error.message : 'Couldn’t start the recording.';
  }
}

start.addEventListener('click', () => void record());
stop.addEventListener('click', () => {
  if (active?.recorder?.state !== 'recording') return;
  stop.disabled = true;
  active.recorder.stop();
});
play.addEventListener('click', async () => {
  if (!preview.paused) { preview.pause(); return; }
  try {
    if (preview.ended) preview.currentTime = 0;
    await preview.play();
  } catch { feedback.textContent = 'Playback failed. Try recording again.'; }
});
preview.addEventListener('play', () => { play.textContent = 'Pause preview'; });
preview.addEventListener('pause', () => { play.textContent = preview.ended ? 'Replay preview' : 'Play preview'; });
preview.addEventListener('ended', () => { play.textContent = 'Replay preview'; });
preview.addEventListener('contextmenu', e => e.preventDefault());
again.addEventListener('click', () => {
  setup();
  feedback.textContent = '';
  start.focus();
});
window.addEventListener('pagehide', () => {
  const take = active;
  active = undefined;
  if (take?.recorder?.state === 'recording') take.recorder.stop();
  if (take) release(take);
  setup();
  feedback.textContent = '';
});

practice.hidden = false;
document.querySelector<HTMLElement>('.practice-link')!.hidden = false;
tabAudio.disabled = !navigator.mediaDevices?.getDisplayMedia;
mic.disabled = !navigator.mediaDevices?.getUserMedia;
void board.ready.then(() => {
  boardReady = true;
  start.disabled = !supported;
  if (!supported) feedback.textContent = 'To record a preview, open this guide in a browser with canvas recording support.';
}).catch(() => { feedback.textContent = 'The practice board could not load. Reload the guide to try again.'; });
