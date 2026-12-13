// The palette invokes the same controls as the toolbar and menu so their normal behavior applies.
import { S } from './state';
import { screenToWorld, selectIds, selectionItems, stopEditing } from './actions';
import { pasteFromMenu } from './input';
import { render as renderBoard, textElOf, viewport } from './render';
import type { Pt } from './types';
import { matchElement } from './element-search';
import { elementBox, showSearchPreview } from './search-preview';
import { goToView } from './views';
import { navigateToBoard } from './boards';
import { closeHome } from './home';
import { icon } from './icons';
import { api, canEdit, events, session } from './net';
import { closePopovers, toast } from './ui';

interface Result { name: string; detail: string; symbol: string; previewId?: string; run: () => void }

function commands(query: string, contextAt: Pt | null, textSelected: boolean): Result[] {
  const words = query.toLowerCase().split(/\s+/);
  const results: Result[] = [];
  function add(row: Result, keywords = '') {
    const searchable = (row.name + ' ' + keywords).toLowerCase();
    if (words.every(word => searchable.includes(word))) results.push(row);
  }
  function addButton(button: HTMLButtonElement, detail: string) {
    if (button.disabled || button.dataset.action === 'search' || button.closest('[hidden]:not(#menu)')) return;
    if ((session.invite || session.play) && button.closest('.owner-only')) return;
    if (!canEdit() && button.classList.contains('edit-tool')) return;
    if (getComputedStyle(button).display === 'none') return;
    const label = button.cloneNode(true) as HTMLElement;
    label.querySelectorAll('kbd, .muted, [data-version]').forEach(el => el.remove());
    const name = button.getAttribute('aria-label') || button.title || label.textContent!.trim();
    add({ name, detail, symbol: button.dataset.icon || 'chevronRight', run: () => { if (button.isConnected) button.click(); } },
      [button.dataset.tool, button.dataset.action, button.dataset.act, button.dataset.arrange, button.dataset.tip,
        button.dataset.color && 'color', button.dataset.font && 'font', button.dataset.shape, button.dataset.corners].join(' '));
  }
  if (contextAt) {
    if (canEdit() && S.selected.size) {
      const selector = query ? '#ctxbar.show button' : '#ctxbar.show button[data-act], #ctxbar.show button[data-arrange]';
      for (const button of document.querySelectorAll<HTMLButtonElement>(selector)) addButton(button, 'Selection');
    }
    if (S.editing ? textSelected : selectionItems().length > 0) {
      for (const command of ['copy', 'cut'] as const) {
        if (command === 'cut' && !canEdit()) continue;
        add({ name: command === 'copy' ? 'Copy' : 'Cut', detail: 'Clipboard', symbol: 'copy', run: () => {
          if (!document.execCommand(command)) toast('Use your keyboard shortcut to ' + command);
        } });
      }
    }
    if (canEdit()) {
      add({ name: 'Paste', detail: 'Clipboard', symbol: 'copy', run: () => { void pasteFromMenu(contextAt); } });
      if (S.editing) {
        for (const command of ['undo', 'redo']) add({ name: command === 'undo' ? 'Undo' : 'Redo', detail: 'Text', symbol: command, run: () => { document.execCommand(command); } });
      } else {
        for (const button of document.querySelectorAll<HTMLButtonElement>('#undobar button')) addButton(button, 'Board');
      }
    }
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('#toolbar button, #menu [data-action], #menu [data-release-notes]')) {
    addButton(button, button.closest('#toolbar') ? 'Tool' : 'Menu');
  }
  return results;
}

function revealElement(id: string) {
  const box = elementBox(id);
  if (!box) { toast('This element is no longer on the board'); return; }
  selectIds([id]);
  goToView({ x: box.x - 64, y: box.y - 64, w: box.w + 128, h: box.h + 128 }, 1.5);
}

export function initSearch() {
  const dialog = document.querySelector<HTMLDialogElement>('#board-search')!;
  const input = dialog.querySelector('input')!;
  const list = dialog.querySelector<HTMLElement>('[role=listbox]')!;
  const status = dialog.querySelector<HTMLElement>('[role=status]')!;
  const preview = dialog.querySelector<HTMLElement>('#search-preview')!;
  let local = false;
  let destination: { board: string; element: string } | null = null;
  const arrival = new URL(location.href);
  const arrivalId = arrival.searchParams.get('element');
  if (arrivalId && arrival.hash) {
    destination = { board: arrival.hash.slice(1), element: arrivalId };
    arrival.searchParams.delete('element');
    history.replaceState(history.state, '', arrival);
  }
  events.addEventListener('welcome', () => {
    const target = destination;
    destination = null;
    if (target && session.boardId === target.board) queueMicrotask(() => {
      if (session.boardId !== target.board) return;
      renderBoard(); // Text and edge labels need their measured bounds on the newly opened board.
      revealElement(target.element);
    });
  });
  events.addEventListener('fatal', () => { destination = null; });

  const defaultLabel = input.getAttribute('aria-label')!;
  const defaultPlaceholder = input.placeholder;
  let anchor: Pt | null = null;
  let pasteAt: Pt | null = null;
  let editorRange: Range | null = null;
  let rows: Result[] = [];
  let selected = 0;
  let timer = 0;
  let request: AbortController | undefined;

  function select(index: number, scroll = false) {
    selected = index;
    showSearchPreview(preview, rows[index]?.previewId);
    for (const [i, el] of Array.from(list.children).entries()) el.setAttribute('aria-selected', String(i === index));
    const option = list.children[index];
    if (!option) { input.removeAttribute('aria-activedescendant'); return; }
    input.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView({ block: 'nearest' });
  }

  function render(next: Result[], message: string) {
    rows = next;
    list.replaceChildren(...rows.map((row, i) => {
      const option = document.createElement('div');
      option.id = `search-option-${i}`;
      option.setAttribute('role', 'option');
      option.dataset.index = String(i);
      option.innerHTML = `${icon(row.symbol, 17)}<span><strong></strong><small></small></span>`;
      option.querySelector('strong')!.textContent = row.name;
      option.querySelector('small')!.textContent = row.detail;
      return option;
    }));
    status.textContent = message;
    status.hidden = !message;
    select(Math.min(selected, Math.max(0, rows.length - 1)));
  }

  function cancelRequest() {
    clearTimeout(timer);
    request?.abort();
  }

  function update() {
    cancelRequest();
    selected = 0;
    list.scrollTop = 0;
    const query = input.value.trim();
    const words = query.toLowerCase().split(/\s+/);
    const elements: Result[] = [];
    if (!anchor && query) {
      for (const item of S.items) {
        const excerpt = matchElement(item, words);
        if (excerpt) elements.push({ name: excerpt, detail: item.type + ' · ' + session.boardName,
          symbol: 'search', previewId: item.id, run: () => revealElement(item.id) });
      }
    }
    if (local) { render(elements, query && !elements.length ? 'No matching elements on this board' : ''); return; }
    const actions = commands(query, pasteAt, !!editorRange && !editorRange.collapsed);
    if (anchor) { render(actions, actions.length ? '' : 'No matching commands'); return; }
    const initial = [...actions, ...elements];
    if (session.scratch || session.play) { render(initial, initial.length ? '' : 'No matches on this board'); return; }
    render(initial, query ? 'Searching boards…' : '');
    if (!query) return;
    const controller = new AbortController();
    request = controller;
    timer = window.setTimeout(async () => {
      try {
        const hits = await api.searchBoards(query, controller.signal);
        if (!dialog.open || controller.signal.aborted) return;
        const boards = hits.filter(hit => !(hit.elementId && hit.id === session.boardId)).map((hit): Result => ({
          name: hit.excerpt || hit.name,
          detail: hit.elementId ? hit.name : hit.token ? 'Shared board' : 'Board',
          symbol: hit.elementId ? 'search' : hit.token ? 'users' : 'views',
          run: () => {
            destination = hit.elementId ? { board: hit.id, element: hit.elementId } : null;
            navigateToBoard(hit.id, hit.name, hit.token, hit.elementId);
          },
        }));
        render([...initial, ...boards], initial.length || boards.length ? '' : 'No matches');
      } catch {
        if (!controller.signal.aborted && dialog.open) render(initial, 'Board search is unavailable.');
      }
    }, 160);
  }

  function positionMenu() {
    if (!anchor || !dialog.open) return;
    const x = Math.max(8, Math.min(anchor.x, innerWidth - dialog.offsetWidth - 8));
    const y = Math.max(8, Math.min(anchor.y, innerHeight - dialog.offsetHeight - 8));
    dialog.style.left = x + 'px';
    dialog.style.top = y + 'px';
  }

  function open(point: Pt | null = null, target?: Element, findElements = false) {
    if (dialog.open) {
      if (local === findElements && !!anchor === !!point) { input.focus(); input.select(); return true; }
      dismiss();
    }
    if (!session.boardId && !session.draft && !session.play) return false;
    if (document.querySelector('dialog[open], .auth-backdrop, body.shooting, #overlay:not([hidden]), #share:not([hidden]), #shortcuts:not([hidden])')) return false;
    if (point && document.querySelector('#home:not([hidden])')) return false;
    if (findElements && S.editing) stopEditing();
    local = findElements;
    closeHome();
    closePopovers();
    anchor = point;
    pasteAt = point ? screenToWorld(point.x, point.y) : null;
    editorRange = null;
    if (point) {
      const editor = S.editing && textElOf(S.editing);
      const selection = getSelection();
      if (editor && selection?.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)) {
        editorRange = selection.getRangeAt(0).cloneRange();
      }
      if (target && !editor) {
        const id = target.closest<HTMLElement>('[data-id]')?.dataset.id;
        if (!id || !S.selected.has(id)) selectIds(id ? [id] : []);
      }
      renderBoard(); // The selection toolbar must match the clicked item before collecting commands.
    }
    dialog.classList.toggle('context-menu', !!point);
    dialog.setAttribute('aria-label', point ? 'Board commands' : local ? 'Find elements on this board' : 'Search Brainboard');
    input.setAttribute('aria-label', point ? 'Search commands' : local ? 'Find elements on this board' : defaultLabel);
    input.placeholder = session.scratch && !local && !point ? 'Search tools and this scratch board…' : point ? 'Search commands…' : local ? 'Find elements on this board…' : defaultPlaceholder;
    dialog.style.removeProperty('left');
    dialog.style.removeProperty('top');
    input.value = '';
    dialog.showModal();
    input.focus();
    update();
    positionMenu();
    return true;
  }

  function dismiss() {
    cancelRequest();
    dialog.close();
    showSearchPreview(preview);
    const editor = S.editing && textElOf(S.editing);
    if (editor && editorRange && editor.contains(editorRange.commonAncestorContainer)) {
      editor.focus({ preventScroll: true });
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(editorRange);
    }
    anchor = pasteAt = editorRange = null;
  }

  function activate(index: number) {
    const row = rows[index];
    if (!row) return;
    dismiss();
    row.run();
  }

  function keyboardPoint(): Pt {
    const selected = viewport.querySelector('.item.selected, .edge-label.selected');
    const box = selected?.getBoundingClientRect();
    return box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: innerWidth / 2, y: innerHeight / 2 };
  }

  document.querySelector('#menu [data-action="search"]')!.addEventListener('click', () => open());
  document.addEventListener('contextmenu', event => {
    if (event.shiftKey) return; // Native spellcheck and browser commands.
    const point = { x: event.clientX, y: event.clientY };
    let target = event.target instanceof Element ? event.target : null;
    if (anchor && dialog.open && target === dialog) {
      dismiss();
      target = document.elementFromPoint(point.x, point.y);
    }
    if (!target || target.closest('input,textarea,select,[contenteditable=true]:not(.txt)')) return;
    if (dialog.open && dialog.contains(target)) { if (anchor) event.preventDefault(); return; }
    const boardControl = target.closest('#toolbar, #ctxbar, #undobar, #zoombar, #penbar, #topbar, #board-areas');
    if (!boardControl && !viewport.contains(target)) return;
    if (open(point, boardControl ? undefined : target)) event.preventDefault();
  });
  window.addEventListener('resize', positionMenu);
  for (const name of ['board-leaving', 'fatal', 'role']) events.addEventListener(name, () => { if (dialog.open) dismiss(); });
  window.addEventListener('keydown', event => {
    if (event.target instanceof Element && event.target.closest('.bw-local')) return;
    const menuKey = !event.metaKey && !event.ctrlKey && !event.altKey &&
      ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu');
    const searchKey = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
    const key = event.key.toLowerCase();
    const target = event.target instanceof Element ? event.target : null;
    if (menuKey && target?.closest('input,textarea,select,[contenteditable=true]:not(.txt)')) return;
    if ((menuKey && open(keyboardPoint())) || (searchKey && key === 'k' && !S.editing && open()) ||
        (searchKey && key === 'f' && open(null, undefined, true))) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  dialog.addEventListener('paste', e => e.stopPropagation());
  dialog.addEventListener('cancel', e => { e.preventDefault(); dismiss(); });
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.isComposing || event.target !== input) return;
    if (event.key === 'Enter') { event.preventDefault(); activate(selected); }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length) {
      event.preventDefault();
      select((selected + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length, true);
    }
  });
  dialog.querySelector('button')!.addEventListener('click', dismiss);
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss();
  });
  list.addEventListener('click', e => {
    const option = (e.target as Element).closest<HTMLElement>('[data-index]');
    if (option) activate(Number(option.dataset.index));
  });
  list.addEventListener('pointermove', e => {
    const option = (e.target as Element).closest<HTMLElement>('[data-index]');
    if (option && Number(option.dataset.index) !== selected) select(Number(option.dataset.index));
  });
  input.addEventListener('input', update);
}
