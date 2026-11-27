const practice = document.querySelector<HTMLElement>('.flow-practice')!;
const grid = practice.querySelector<HTMLElement>('.bubble-grid')!;
const feedback = practice.querySelector<HTMLElement>('[role=status]')!;
const right = practice.querySelector<HTMLButtonElement>('[data-add=right]')!;
const below = practice.querySelector<HTMLButtonElement>('[data-add=below]')!;

interface Bubble { col: number; row: number; input: HTMLInputElement }
let bubbles: Bubble[] = [];
let selected: Bubble;

function available(col: number, row: number) {
  return col < 4 && row < 3 && !bubbles.some(b => b.col === col && b.row === row);
}

function select(bubble: Bubble) {
  selected?.input.parentElement?.classList.remove('selected');
  selected = bubble;
  bubble.input.parentElement!.classList.add('selected');
  right.disabled = !available(bubble.col + 1, bubble.row);
  below.disabled = !available(bubble.col, bubble.row + 1);
}

function create(col: number, row: number, direction: string, focus: boolean) {
  const node = document.createElement('div');
  node.className = 'practice-bubble ' + direction;
  node.style.gridArea = `${row + 1} / ${col + 1}`;
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 60;
  input.placeholder = 'Name this step';
  input.setAttribute('aria-label', `Bubble in row ${row + 1}, column ${col + 1}`);
  node.append(input);
  grid.append(node);
  const bubble = { col, row, input };
  bubbles.push(bubble);
  input.addEventListener('focus', () => select(bubble));
  select(bubble);
  if (focus) input.focus();
  return bubble;
}

function add(direction: 'right' | 'below') {
  const col = selected.col + Number(direction === 'right');
  const row = selected.row + Number(direction === 'below');
  if (!available(col, row)) return false;
  const parent = selected.input.value.trim() || 'the selected bubble';
  create(col, row, direction, true);
  feedback.textContent = `Connected a new step ${direction === 'right' ? 'to the right of' : 'below'} “${parent}”.`;
  return true;
}

function reset(focus = false) {
  grid.replaceChildren();
  bubbles = [];
  create(0, 0, 'start', focus).input.value = 'Draft the story';
  feedback.textContent = focus ? 'Fresh board. Name the first bubble or add a connected step.' : '';
}

grid.addEventListener('keydown', event => {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === 'Tab' && add(event.shiftKey ? 'below' : 'right')) event.preventDefault();
  if (event.key === 'Escape' || event.key === 'Enter') {
    event.preventDefault();
    const action = practice.querySelector<HTMLButtonElement>('.practice-controls button:not(:disabled)')!;
    action.focus();
  }
});
right.addEventListener('click', () => add('right'));
below.addEventListener('click', () => add('below'));
practice.querySelector('.reset')!.addEventListener('click', () => reset(true));
reset();
practice.hidden = false;
document.querySelector<HTMLElement>('.practice-link')!.hidden = false;

export {};
