const boards = [
  { name: 'Friday edition', notes: ['Send the print proof by Thursday at noon.', 'Review the draft before it goes to print.'] },
  { name: 'Cover artwork', notes: ['Try a two-color illustration for the cover.', 'Review the artwork with the editor.'] },
  { name: 'Photo desk', notes: ['Pick the photo for the opening spread.', 'Send the contact sheet by Thursday.'] },
];
const practice = document.querySelector<HTMLElement>('.search-practice')!;
const input = practice.querySelector<HTMLInputElement>('#sample-query')!;
const list = practice.querySelector<HTMLElement>('#sample-results')!;
const boardView = practice.querySelector<HTMLElement>('.sample-board')!;
const feedback = practice.querySelector<HTMLElement>('[role=status]')!;
let results: typeof boards = [];
let active = 0;

function select(index: number) {
  active = index;
  for (const [i, option] of Array.from(list.children).entries()) option.setAttribute('aria-selected', String(i === index));
  const option = list.children[index];
  if (option) input.setAttribute('aria-activedescendant', option.id);
  else input.removeAttribute('aria-activedescendant');
}

function search() {
  const words = input.value.trim().toLowerCase().split(/\s+/);
  const matches = (text: string) => words.every(word => text.toLowerCase().includes(word));
  results = boards.filter(board => matches(board.name) || board.notes.some(matches));
  boardView.hidden = true;
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  list.replaceChildren(...results.map((board, i) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.tabIndex = -1;
    option.id = 'sample-option-' + i;
    option.setAttribute('role', 'option');
    const title = document.createElement('strong');
    title.textContent = board.name;
    const excerpt = document.createElement('small');
    excerpt.textContent = board.notes.find(matches) ?? board.notes[0];
    option.append(title, excerpt);
    option.addEventListener('click', () => open(i));
    return option;
  }));
  select(0);
  feedback.textContent = results.length ? '' : 'No matches. Try one word from the note, such as “proof”.';
}

function open(index: number) {
  const board = results[index];
  if (!board) return;
  list.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  boardView.hidden = false;
  boardView.querySelector('h3')!.textContent = board.name;
  boardView.querySelector('ul')!.replaceChildren(...board.notes.map(note => {
    const li = document.createElement('li');
    li.textContent = note;
    return li;
  }));
  feedback.textContent = board === boards[0] ? 'Found it. The print proof is due Thursday at noon.' : 'This board has a different assignment. Search again for “proof”.';
  boardView.querySelector<HTMLButtonElement>('.reset')!.focus();
}

input.addEventListener('input', search);
input.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.key === 'Escape') { search(); return; }
  if (list.hidden || !results.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    select((active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
  }
  if (event.key === 'Enter') { event.preventDefault(); open(active); }
});
boardView.querySelector('.reset')!.addEventListener('click', () => {
  input.value = '';
  search();
  input.focus();
});
search();
practice.hidden = false;
document.querySelector<HTMLElement>('.practice-link')!.hidden = false;

export {};
