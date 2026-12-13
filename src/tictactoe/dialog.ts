import { icon } from '../icons';
import { inviteUrl } from './connection';
import { REACTIONS, type Identity } from './room';

export function makeDialog(react: (index: number) => void) {
  const sheet = document.createElement('dialog');
  sheet.className = 'ttt-dialog sheet';
  sheet.setAttribute('aria-labelledby', 'ttt-dialog-title');
  sheet.innerHTML = `
    <div class="sheet-head">
      <h2 id="ttt-dialog-title"></h2>
      <button class="cbtn" aria-label="Close">${icon('close', 18)}</button>
    </div>
    <section data-section="share">
      <p data-about></p>
      <div data-link="opponent">
        <h3>Opponent</h3><p data-seat></p>
        <div class="ttt-row"><input readonly aria-label="Opponent link"><button class="primary">Copy player link</button></div>
      </div>
      <div data-link="spectator">
        <h3>Spectators</h3>
        <p>Watch the game and cheer without taking a seat.</p>
        <div class="ttt-row"><input readonly aria-label="Spectator link"><button class="primary">Copy watch link</button></div>
      </div>
      <p role="status"></p>
    </section>
    <section data-section="confirm"><p></p><button class="primary"></button></section>
    <section data-section="cheer" aria-label="Reactions"></section>
    <section data-section="help">
      <p>Take turns getting three in a row, across, down or diagonally. Both players need to agree to a rematch.</p>
      <h3>Take a turn</h3>
      <p>Choose the Select tool, then tap an empty square or press 1–9 from the top left. A marker and a character sticker both count as a move.</p>
      <h3>Share the canvas</h3>
      <p>Players can draw and leave notes around the game. Spectators can send a cheer. A watch link keeps you in the crowd even if a player leaves.</p>
      <h3>Private game</h3>
      <p>Start your own game to reserve a seat for a friend. Share the opponent link with them and the watch link with your audience.</p>
    </section>`;
  document.body.append(sheet);
  sheet.onkeydown = e => e.stopPropagation();
  sheet.querySelector('button')!.onclick = () => sheet.close();
  sheet.onclick = e => {
    if (e.target !== sheet) return;
    const r = sheet.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) sheet.close();
  };
  function open(id: string, title: string) {
    sheet.querySelector('h2')!.textContent = title;
    for (const section of sheet.querySelectorAll('section')) section.hidden = section.dataset.section !== id;
    if (!sheet.open) sheet.showModal();
  }
  const status = sheet.querySelector('[role=status]')!;
  function link(id: string, address?: string) {
    const group = sheet.querySelector<HTMLElement>(`[data-link="${id}"]`)!;
    const input = group.querySelector('input')!;
    group.hidden = !address;
    input.value = address ?? '';
    input.onfocus = () => input.select();
    group.querySelector('button')!.onclick = async () => {
      if (!address) return;
      try {
        await navigator.clipboard.writeText(address);
        status.textContent = id === 'opponent' ? 'Player link copied' : 'Watch link copied';
      } catch {
        input.focus();
        input.select();
        status.textContent = 'Link selected. Copy it to share.';
      }
    };
  }
  function share(me: Identity) {
    sheet.querySelector('[data-about]')!.textContent = me.watchKey
      ? 'Only people with a link can enter. The private game expires after 30 minutes empty.'
      : 'Anyone can find this public board. Start a private game to reserve a seat for a friend.';
    status.textContent = '';
    sheet.querySelector('[data-seat]')!.textContent = me.watchKey
      ? 'Send this to one friend to give them the O seat.'
      : 'The first two players get seats. Everyone else watches.';
    link('opponent', me.watchKey && !me.opponentKey ? undefined : inviteUrl(me.opponentKey));
    link('spectator', inviteUrl(me.watchKey, true));
    open('share', me.watchKey ? 'Invite to private game' : 'Invite to Tic-Tac-Toe');
  }
  function confirm(title: string, text: string, label: string, action: () => void) {
    const section = sheet.querySelector('[data-section="confirm"]')!;
    section.querySelector('p')!.textContent = text;
    const button = section.querySelector('button')!;
    button.textContent = label;
    button.onclick = () => {
      sheet.close();
      action();
    };
    open('confirm', title);
  }
  REACTIONS.forEach((label, index) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.setAttribute('aria-label', 'Send ' + label);
    button.onclick = () => {
      sheet.close();
      react(index);
    };
    sheet.querySelector('[data-section="cheer"]')!.append(button);
  });
  return {
    share,
    confirm,
    close: () => sheet.close(),
    help: () => open('help', 'How to play'),
    cheer: () => open('cheer', 'Send a reaction'),
  };
}
