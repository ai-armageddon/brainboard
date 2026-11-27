// Rehearse the recorder UI using the example board. All state belongs to this page.
const practice = document.querySelector<HTMLElement>('.record-practice')!;
const options = practice.querySelector<HTMLFieldSetElement>('fieldset')!;
const tabAudio = options.querySelector<HTMLInputElement>('[name=tabAudio]')!;
const microphone = options.querySelector<HTMLInputElement>('[name=mic]')!;
const autoSave = options.querySelector<HTMLInputElement>('[name=media]')!;
const readout = practice.querySelector<HTMLElement>('.rec-readout')!;
const feedback = practice.querySelector<HTMLElement>('[role=status]')!;
const button = (action: string) => practice.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
const start = button('start'), pause = button('pause'), stop = button('stop');
const local = button('download'), media = button('media');
const again = practice.querySelector<HTMLButtonElement>('.reset')!;
let elapsed = 0, since = 0;
let ticking = 0, pendingSave = 0;
let audio = '';

function paintTime() {
  const seconds = Math.floor((elapsed + (since ? performance.now() - since : 0)) / 1000);
  readout.textContent = `${since ? 'Recording' : 'Paused'} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function reset() {
  clearInterval(ticking);
  clearTimeout(pendingSave);
  pendingSave = since = elapsed = 0;
  options.disabled = false;
  tabAudio.checked = microphone.checked = false;
  autoSave.checked = true;
  start.hidden = false;
  pause.hidden = stop.hidden = local.hidden = media.hidden = again.hidden = readout.hidden = true;
  pause.textContent = 'Pause';
  local.disabled = media.disabled = false;
  local.textContent = 'Save locally';
  feedback.textContent = '';
}

function saveToMedia() {
  pendingSave = 0;
  media.textContent = 'Saved to Media';
  media.disabled = true;
  feedback.textContent = local.disabled ? 'You practiced saving both a local copy and a Media copy.'
    : 'The practice take is now in simulated Media. You can also practice saving a local copy.';
}

start.addEventListener('click', () => {
  audio = [tabAudio.checked && 'tab audio', microphone.checked && 'microphone'].filter(Boolean).join(' and ') || 'no audio';
  options.disabled = true;
  start.hidden = true;
  pause.hidden = stop.hidden = readout.hidden = false;
  since = performance.now();
  paintTime();
  ticking = window.setInterval(paintTime, 250);
  feedback.textContent = `Practice recording started with ${audio}.`;
  pause.focus();
});
pause.addEventListener('click', () => {
  if (since) {
    elapsed += performance.now() - since;
    since = 0;
    pause.textContent = 'Resume';
    feedback.textContent = 'Practice recording paused.';
  } else {
    since = performance.now();
    pause.textContent = 'Pause';
    feedback.textContent = 'Practice recording resumed.';
  }
  paintTime();
});
stop.addEventListener('click', () => {
  clearInterval(ticking);
  pause.hidden = stop.hidden = readout.hidden = true;
  local.hidden = media.hidden = again.hidden = false;
  media.textContent = autoSave.checked ? 'Don’t save' : 'Save to Media';
  feedback.textContent = autoSave.checked
    ? 'Preview ready. Choose “Don’t save” within six seconds to skip the simulated Media save.'
    : `Preview ready with ${audio}. Automatic Media save is off.`;
  if (autoSave.checked) pendingSave = window.setTimeout(saveToMedia, 6000);
  (autoSave.checked ? media : local).focus();
});
media.addEventListener('click', () => {
  if (!pendingSave) { saveToMedia(); return; }
  clearTimeout(pendingSave);
  pendingSave = 0;
  media.textContent = 'Save to Media';
  feedback.textContent = 'Automatic Media save cancelled. Save locally to keep just the practice download.';
  local.focus();
});
local.addEventListener('click', () => {
  local.disabled = true;
  local.textContent = 'Saved locally';
  if (pendingSave) feedback.textContent = 'Local save practiced. The automatic Media save is still pending.';
  else if (media.disabled) feedback.textContent = 'You practiced saving both a local copy and a Media copy.';
  else feedback.textContent = microphone.checked
    ? 'Done. You practiced a local-only take with narration.'
    : 'Local-only save practiced. Try again with Microphone checked to include narration.';
  (media.disabled ? again : media).focus();
});
again.addEventListener('click', () => { reset(); microphone.focus(); });
window.addEventListener('pagehide', reset);
practice.hidden = false;
document.querySelector<HTMLElement>('.practice-link')!.hidden = false;
export {};
