const boards = [
  { name: 'Photo desk', notes: ['Send the contact sheet by Thursday.', 'Pick the photo for the opening spread.'] },
  { name: 'Friday edition', notes: ['Send the print proof by Thursday at noon.', 'Review the draft before it goes to print.'] },
  { name: 'Cover artwork', notes: ['Try a two-color illustration for the cover.', 'Review the artwork with the editor.'] },
];
type Match = { board: typeof boards[number]; note?: string };
const practice = document.querySelector<HTMLElement>('.search-practice')!;
const scope = practice.querySelector<HTMLSelectElement>('#sample-scope')!;
const input = practice.querySelector<HTMLInputElement>('#sample-query')!;
const list = practice.querySelector<HTMLElement>('#sample-results')!;
const boardView = practice.querySelector<HTMLElement>('.sample-board')!;
const reset = boardView.querySelector<HTMLButtonElement>('.reset')!;
const feedback = practice.querySelector<HTMLElement>('[role=status]')!;
let currentBoard = boards[0];
let results: Match[] = [];
let active = 0;

function showBoard(match?: Match, opened = false) {
  boardView.hidden = !match;
  if (!match) return;
  boardView.querySelector('h3')!.textContent = (opened ? '' : 'Preview · ') + match.board.name;
  boardView.querySelector('ul')!.replaceChildren(...match.board.notes.map(note => {
    const li = document.createElement('li');
    li.textContent = note;
    li.classList.toggle('matched', note === match.note);
    return li;
  }));
  reset.hidden = !opened;
}

function select(index: number) {
  active = index;
  for (const [i, option] of Array.from(list.children).entries()) option.setAttribute('aria-selected', String(i === index));
  const option = list.children[index];
  if (option) input.setAttribute('aria-activedescendant', option.id);
  else input.removeAttribute('aria-activedescendant');
  const match = results[index];
  showBoard(match?.note && match.board === currentBoard ? match : undefined);
}

function search() {
  const query = input.value.trim().toLowerCase();
  const words = query.split(/\s+/);
  const matches = (text: string) => words.every(word => text.toLowerCase().includes(word));
  results = [];
  if (query) {
    for (const board of scope.value === 'all' ? boards : [currentBoard]) {
      if (scope.value === 'all' && matches(board.name)) results.push({ board });
      for (const note of board.notes) if (matches(note)) results.push({ board, note });
    }
  }
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  list.replaceChildren(...results.map((match, i) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.tabIndex = -1;
    option.id = 'sample-option-' + i;
    option.setAttribute('role', 'option');
    const title = document.createElement('strong');
    title.textContent = match.note ?? match.board.name;
    const detail = document.createElement('small');
    detail.textContent = match.note ? match.board.name : 'Board';
    option.append(title, detail);
    option.addEventListener('click', () => open(i));
    return option;
  }));
  select(0);
  feedback.textContent = query && !results.length ? 'No matches. Try “Thursday” or change the search scope.' : '';
}

function open(index: number) {
  const match = results[index];
  if (!match) return;
  currentBoard = match.board;
  scope.options[0].textContent = 'This board · ' + currentBoard.name;
  list.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  showBoard(match, true);
  feedback.textContent = match.note ? 'Selected “' + match.note + '” on ' + currentBoard.name + '.' : 'Opened ' + currentBoard.name + '.';
  reset.focus();
}

scope.addEventListener('change', () => { search(); input.focus(); });
input.addEventListener('input', search);
input.addEventListener('keydown', event => {
  if (event.isComposing || list.hidden || !results.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    select((active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
  }
  if (event.key === 'Enter') { event.preventDefault(); open(active); }
});
reset.addEventListener('click', () => {
  input.value = '';
  search();
  input.focus();
});
search();
practice.hidden = false;
document.querySelector<HTMLElement>('.practice-link')!.hidden = false;

export {};
