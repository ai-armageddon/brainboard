import { navigateToBoard, openDraft } from './boards';
import { boardsChanged, closeHome } from './home';
import { icon } from './icons';
import { api, events, session, type ArchivedBoard } from './net';
import { ARCHIVE_DAYS } from './protocol';
import { toast } from './ui';
import './archives.css';

const panel = document.getElementById('archives-body')!;
let revision = 0;

function confirmRemoval(name: string, permanent: boolean): Promise<boolean> {
  const dialog = document.createElement('dialog');
  dialog.className = 'archive-confirm';
  dialog.setAttribute('aria-labelledby', 'archive-title');
  dialog.setAttribute('aria-describedby', 'archive-explanation');
  dialog.innerHTML = `
    <form method="dialog">
      <h2 id="archive-title"></h2>
      <p id="archive-explanation">${permanent
        ? 'This removes the board and its sharing links permanently. You can’t undo this.'
        : `You can restore this board for ${ARCHIVE_DAYS} days. Shared links stop working until you restore it.`}</p>
      <footer>
        <button autofocus value="cancel">Cancel</button>
        <button value="confirm" class="${permanent ? 'danger' : ''}">${permanent ? 'Delete permanently' : 'Move to Archives'}</button>
      </footer>
    </form>`;
  dialog.querySelector('h2')!.textContent = permanent ? `Delete “${name}” forever?` : `Move “${name}” to Archives?`;
  for (const type of ['keydown', 'copy', 'cut', 'paste']) dialog.addEventListener(type, e => e.stopPropagation());
  document.body.append(dialog);
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'confirm');
    }, { once: true });
  });
}

// The server can retire the live socket before the HTTP response reaches us.
function archived(id: string) {
  if (session.boardId !== id) return;
  openDraft();
  boardsChanged(id);
  toast(`Moved to Archives. You have ${ARCHIVE_DAYS} days to restore this board.`);
}

export async function archiveCurrentBoard() {
  const id = session.boardId;
  if (!id || session.invite || !await confirmRemoval(session.boardName, false) || session.boardId !== id) return;
  try {
    await api.archiveBoard(id);
    archived(id);
  } catch (err) {
    if (session.boardId === id) toast(`Couldn’t archive the board. ${(err as Error).message}`);
  }
}

export function initArchives() {
  events.addEventListener('archived', event => archived((event as CustomEvent<string>).detail));
  panel.innerHTML = `
    <div class="archive-head">
      <p>Boards stay here for ${ARCHIVE_DAYS} days. Restoring a board reactivates its sharing links.</p>
      <input type="search" class="home-search" placeholder="Search archives…" aria-label="Search archives" autocomplete="off">
    </div>
    <div class="archive-feedback" role="status"></div>
    <div class="archive-list"></div>`;
}

export async function showArchives() {
  const current = ++revision;
  const search = panel.querySelector('input')!;
  const feedback = panel.querySelector<HTMLElement>('.archive-feedback')!;
  const list = panel.querySelector<HTMLElement>('.archive-list')!;
  search.value = '';
  search.oninput = null;
  if (!matchMedia('(pointer: coarse)').matches) search.focus();
  list.replaceChildren();
  feedback.textContent = 'Loading archives…';
  let boards: ArchivedBoard[];
  try {
    boards = await api.archives();
  } catch {
    if (current !== revision) return;
    feedback.innerHTML = 'Couldn’t load archives. <button class="link-btn">Try again</button>';
    feedback.querySelector('button')!.onclick = () => void showArchives();
    return;
  }
  if (current !== revision) return;
  feedback.replaceChildren();
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  function render() {
    const query = search.value.toLowerCase().trim();
    const matching = boards.filter(b => b.name.toLowerCase().includes(query));
    search.hidden = !boards.length;
    if (!matching.length) {
      list.innerHTML = `<div class="archives-empty">${icon('archive', 32)}<b>${boards.length ? 'No matching boards' : 'Archives are empty'}</b></div>`;
      return;
    }
    list.replaceChildren(...matching.map(board => {
      const row = document.createElement('div');
      row.className = 'archive-row';
      row.innerHTML = `
        <div><b></b><small></small></div>
        <button class="restore">${icon('undo', 16)} Restore</button>
        <button class="delete">${icon('trash', 16)} Delete permanently</button>`;
      row.querySelector('b')!.textContent = board.name;
      const info = row.querySelector('small')!;
      info.textContent = `Archived ${date.format(new Date(board.archivedAt))} · Deletes ${date.format(new Date(board.expiresAt))}`;
      info.title = `Permanently deleted ${new Date(board.expiresAt).toLocaleString()}`;
      row.querySelector('.restore')!.addEventListener('click', () => void change(board, false));
      row.querySelector('.delete')!.addEventListener('click', () => void change(board, true));
      return row;
    }));
  }
  async function change(board: ArchivedBoard, permanent: boolean) {
    if (permanent && !await confirmRemoval(board.name, true)) return;
    list.inert = true;
    feedback.textContent = permanent ? 'Deleting…' : 'Restoring…';
    try {
      if (permanent) await api.deleteArchivedBoard(board);
      else {
        await api.restoreBoard(board);
        boardsChanged();
      }
      if (current !== revision) return;
      boards = boards.filter(b => b.id !== board.id);
      render();
      feedback.textContent = permanent ? 'Board permanently deleted.' : 'Board restored. ';
      if (!permanent) {
        const open = document.createElement('button');
        open.className = 'link-btn';
        open.textContent = 'Open board';
        open.onclick = () => { closeHome(); navigateToBoard(board.id, board.name); };
        feedback.append(open);
      }
    } catch (err) {
      if (current === revision) {
        feedback.textContent = (err as Error).message + ' ';
        const refresh = document.createElement('button');
        refresh.className = 'link-btn';
        refresh.textContent = 'Refresh archives';
        refresh.onclick = () => void showArchives();
        feedback.append(refresh);
      }
    } finally {
      list.inert = false;
    }
  }
  search.oninput = render;
  render();
}
