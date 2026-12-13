import './menu.css';

const menu = document.getElementById('menu')!;
const trigger = document.getElementById('menu-btn')!;
const items = document.getElementById('menu-items')!;
const input = menu.querySelector<HTMLInputElement>('#menu-query')!;
const clear = menu.querySelector<HTMLButtonElement>('.menu-filter button')!;
const empty = menu.querySelector<HTMLElement>('.menu-empty')!;
const recent = document.getElementById('recent-menu')!;
const list = document.getElementById('board-list')!;

const aliases: Record<string, string> = {
  'public-fun': 'discover find a board games kittens cats meow land music DJ tic tac toe tictactoe noughts crosses spectator',
  archives: 'archived deleted boards restore trash recover',
  'delete-board': 'archive remove',
  theme: 'appearance light dark auto settings',
  writing: 'spellcheck autocorrect writing settings',
  vim: 'keyboard bindings settings',
  'contributor-dots': 'collaboration settings',
  account: 'profile login logout settings',
  shortcuts: 'hotkeys settings',
  record: 'video capture',
  media: 'recordings screenshots',
};

function updateGlow() {
  menu.classList.toggle('has-more', menu.scrollHeight - menu.scrollTop - menu.clientHeight > 2);
}

function visibleItems() {
  return [...items.querySelectorAll<HTMLElement>('button:not(:disabled), a')].filter(el => el.getClientRects().length);
}

function filterMenu() {
  const query = input.value.trim().toLowerCase();
  const words = query.split(/\s+/);
  clear.hidden = !input.value;
  menu.classList.toggle('filtering', !!query);
  // Filtering must not change the visibility set by permissions, scratch mode or account state.
  for (const row of items.querySelectorAll<HTMLElement>('button, a')) {
    const action = row.dataset.action ?? '';
    const label = [row.textContent, action.replaceAll('-', ' '), aliases[action]].join(' ').toLowerCase();
    row.toggleAttribute('data-filtered', !!query && !words.every(word => label.includes(word)));
  }
  recent.toggleAttribute('data-filtered', !!query && !list.querySelector('button:not([data-filtered])'));
  empty.hidden = !query || visibleItems().length > 0;
  if (!empty.hidden) empty.textContent = list.ariaBusy === 'true' ? 'Checking recent boards…' : 'No matching menu items';
  updateGlow();
}

function resetFilter() {
  input.value = '';
  filterMenu();
  menu.scrollTop = 0;
}

export function hideMenu() {
  menu.hidden = true;
  trigger.classList.remove('open');
  trigger.setAttribute('aria-expanded', 'false');
  if (input.value) resetFilter();
}

export function showMenu(load: boolean) {
  menu.hidden = false;
  trigger.classList.add('open');
  trigger.setAttribute('aria-expanded', 'true');
  if (load) {
    recent.hidden = false;
    list.ariaBusy = 'true';
    list.innerHTML = '<div class="menu-placeholder" aria-hidden="true"></div>'.repeat(3);
  }
  resetFilter();
  if (!matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true });
}

let recentMarkup = '';
export function showRecentRows(html: string) {
  if (menu.hidden) return;
  const first = list.ariaBusy === 'true';
  list.ariaBusy = 'false';
  recent.hidden = !html;
  if (first || recentMarkup !== html) {
    recentMarkup = html;
    list.innerHTML = html;
    if (first) for (const row of list.children) row.classList.add('arriving');
  }
  filterMenu();
}

export function initMenu() {
  const resize = new ResizeObserver(updateGlow);
  resize.observe(menu);
  resize.observe(items);
  menu.addEventListener('scroll', updateGlow, { passive: true });
  input.addEventListener('input', () => {
    menu.scrollTop = 0;
    filterMenu();
  });
  clear.addEventListener('click', e => {
    e.stopPropagation();
    resetFilter();
    input.focus();
  });
  menu.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (input.value) { resetFilter(); input.focus(); }
      else { hideMenu(); trigger.focus(); }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const rows = [input, ...visibleItems()];
      const index = rows.indexOf(document.activeElement as HTMLElement);
      rows[(index + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].focus();
    } else if (e.key === 'Enter' && e.target === input && input.value.trim()) {
      e.preventDefault();
      const first = visibleItems()[0];
      if (first?.classList.contains('danger')) first.focus();
      else first?.click();
    }
  });
}
