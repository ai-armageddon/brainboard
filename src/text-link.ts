import { canEditText, liveText, startEditing } from './actions';
import { textLink } from './format';
import { canEdit, collect, events, session } from './net';
import { textElOf } from './render';
import { S, getItem, requestRender } from './state';
import { linkUrl } from './text-runs';

export function editTextLink() {
  if (session.play) return;
  const dialog = document.querySelector<HTMLDialogElement>('#text-link-dialog')!;
  const id = S.editing ?? [...S.selected][0];
  if (dialog.open || !canEdit() || !canEditText(getItem(id))) return;
  if (!S.editing) startEditing(id);
  const root = textElOf(id);
  const selection = getSelection();
  if (!root || !selection?.rangeCount) return;
  const range = selection.getRangeAt(0).cloneRange();
  if (!root.contains(range.commonAncestorContainer)) return;
  const node = range.commonAncestorContainer;
  const anchor = (node instanceof Element ? node : node.parentElement)?.closest('a[href]');
  if (range.collapsed && anchor) range.selectNodeContents(anchor);
  const links = [...root.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(a => range.intersectsNode(a));

  const form = dialog.querySelector('form')!;
  const input = form.querySelector('input')!;
  const remove = form.querySelector<HTMLButtonElement>('[data-remove]')!;
  input.value = (anchor ?? (links.length === 1 ? links[0] : null))?.getAttribute('href') ?? linkUrl(range.toString().trim()) ?? '';
  input.setCustomValidity('');
  remove.hidden = !links.length;
  const listener = new AbortController();
  const opts = { signal: listener.signal };
  const close = () => dialog.close();
  let action: 'apply' | 'remove' | undefined;
  let href: string | undefined;
  form.addEventListener('submit', e => {
    e.preventDefault();
    href = linkUrl(input.value.trim());
    if (!href) {
      input.setCustomValidity('Enter an http://, https:// or mailto: address.');
      input.reportValidity();
      return;
    }
    action = 'apply';
    close();
  }, opts);
  input.addEventListener('input', () => input.setCustomValidity(''), opts);
  remove.addEventListener('click', () => { action = 'remove'; close(); }, opts);
  form.querySelector('[data-cancel]')!.addEventListener('click', close, opts);
  dialog.addEventListener('keydown', e => e.stopPropagation(), opts);
  dialog.addEventListener('paste', e => e.stopPropagation(), opts);
  events.addEventListener('board-leaving', close, opts);
  events.addEventListener('role', () => { if (!canEdit()) close(); }, opts);
  dialog.addEventListener('close', () => {
    listener.abort();
    if (!canEdit() || S.editing !== id || !root.isConnected || !root.contains(range.commonAncestorContainer)) return;
    root.focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(range);
    if (!action) return;
    if (action === 'remove') document.execCommand('unlink');
    else if (!range.collapsed) document.execCommand('createLink', false, href);
    else {
      const a = textLink(href!);
      a.textContent = href!;
      document.execCommand('insertHTML', false, a.outerHTML);
    }
    liveText();
    collect();
    requestRender();
  }, opts);
  dialog.showModal();
  input.select();
}
