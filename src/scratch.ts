import { stopEditing } from './actions';
import { saveScratchBoard, session } from './net';
import { S } from './state';
import { toast } from './ui';
import { uploadsPending } from './uploading';

export function openScratch() {
  window.open('/?scratch', '_blank', 'noopener');
}

const dialog = document.querySelector<HTMLDialogElement>('#scratch-dialog')!;
const form = dialog.querySelector('form')!;
const name = form.querySelector('input')!;
const title = form.querySelector('h2')!;
const message = form.querySelector('p')!;
const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
const cancel = form.querySelector<HTMLButtonElement>('[type=button]')!;
let saving = false;

export function showScratchDialog(action: 'save' | 'discard') {
  if (!session.scratch || document.querySelector('dialog[open], .auth-backdrop, body.shooting')) return;
  stopEditing();
  if (uploadsPending() && action === 'save') return toast('Wait for the images to finish loading.');
  const discard = action === 'discard';
  title.textContent = discard ? 'Discard scratch board?' : 'Save scratch board';
  message.textContent = discard
    ? 'This clears everything in this tab. You can’t undo it.'
    : 'This will create a regular board and turn on autosave.';
  name.parentElement!.hidden = discard;
  name.disabled = discard;
  name.value = session.boardName;
  submit.textContent = discard ? 'Discard' : 'Save board';
  submit.value = action;
  dialog.showModal();
  if (discard) cancel.focus();
  else name.select();
}

export function initScratch() {
  document.body.classList.add('scratch');
  document.querySelector('#hint .hint-title')!.textContent = 'Scratch board';
  document.querySelector('#hint .hint-sub')!.textContent = 'Closing or reloading this tab clears your work. Save it to keep a copy.';
  document.getElementById('scratch-save')!.addEventListener('click', () => showScratchDialog('save'));
  document.getElementById('scratch-discard')!.addEventListener('click', () => showScratchDialog('discard'));
  dialog.addEventListener('cancel', e => { if (saving) e.preventDefault(); });
  dialog.addEventListener('keydown', e => e.stopPropagation());
  cancel.addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (saving) return;
    if (submit.value === 'discard') {
      location.replace('/?scratch');
      return;
    }
    if (uploadsPending()) { message.textContent = 'Wait for the images to finish loading, then save again.'; return; }
    if (!name.value.trim()) { name.focus(); return; }
    saving = true;
    submit.disabled = cancel.disabled = name.disabled = true;
    submit.textContent = 'Saving…';
    try {
      const board = await saveScratchBoard(name.value.trim());
      try { localStorage.setItem('bb-cam-' + board.id, JSON.stringify(S.cam)); } catch { /* storage unavailable */ }
      location.replace('/#' + encodeURIComponent(board.id));
    } catch (err) {
      saving = false;
      message.textContent = `Couldn’t save this board. Your work is still here. ${(err as Error).message}`;
      submit.disabled = cancel.disabled = name.disabled = false;
      submit.textContent = 'Try again';
    }
  });
}
