// A self-contained illustration of a single add_items call. No server or live boards.
const practice = document.querySelector<HTMLElement>('.agent-practice')!;
const feedback = practice.querySelector<HTMLElement>('[role=status]')!;
const count = practice.querySelector<HTMLElement>('[data-count]')!;
const diagram = practice.querySelector<HTMLElement>('[data-diagram]')!;
const approve = practice.querySelector<HTMLButtonElement>('[data-approve]')!;
const reject = practice.querySelector<HTMLButtonElement>('[data-reject]')!;
const undo = practice.querySelector<HTMLButtonElement>('[data-undo]')!;
const reset = practice.querySelector<HTMLButtonElement>('.reset')!;

type State = 'view' | 'suggest' | 'edit' | 'approved' | 'rejected' | 'undone';
const outcomes: Record<State, string> = {
  view: 'The agent can read the three notes and describe the decision. Brainboard withholds the add_items tool.',
  suggest: 'The owner can see the proposed diagram. Everyone else still sees just the three notes.',
  edit: 'The agent added all seven items in one call. Everyone on the board sees the diagram immediately.',
  approved: 'You approved one batch. The whole team can now see both paths.',
  rejected: 'You rejected the proposal. The original notes are unchanged.',
  undone: 'You reversed the whole batch. The three notes are still here.',
};

function show(state: State) {
  const pending = state === 'suggest';
  const applied = state === 'edit' || state === 'approved';
  count.textContent = pending ? '3 notes · 7 changes pending' : applied ? '3 notes · 7 items added' : '3 notes · No changes';
  diagram.hidden = !pending && !applied;
  diagram.classList.toggle('pending', pending);
  approve.hidden = reject.hidden = !pending;
  undo.hidden = !applied;
  feedback.textContent = outcomes[state];
}

const permission = () => practice.querySelector<HTMLInputElement>('input:checked')!.value as State;
practice.addEventListener('change', () => show(permission()));
approve.onclick = () => { show('approved'); undo.focus(); };
reject.onclick = () => { show('rejected'); reset.focus(); };
undo.onclick = () => { show('undone'); reset.focus(); };
reset.onclick = () => show(permission());
show(permission());
for (const el of practice.querySelectorAll<HTMLElement>('[data-interactive]')) el.hidden = false;
document.querySelector<HTMLAnchorElement>('.practice-link')!.hidden = false;
if (location.hash === '#practice') practice.scrollIntoView();

export {};
