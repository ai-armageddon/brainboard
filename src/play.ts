import type { ServerMsg } from './protocol';
import type { PlayMessage } from './play-route';

import './play.css';
import { animateCam, screenToWorld, selectIds, setTool, stopCamAnim, stopEditing, uid } from './actions';
import { userMovedCamera } from './collab';
import { icon } from './icons';
import { canEdit, connectPlayBoard, events, playBoardOffline, receivePlayBoard, session } from './net';
import { PLAY_AREA } from './play-route';
import { applyCamera, viewport, world } from './render';
import { changed, checkpoint, S } from './state';
import { STAMPS } from './meow/room';
import { closePopovers } from './ui';

export interface PlayHost {
  /** 1000 × 580 game layout, in world units, centred on the board origin. */
  world: HTMLDivElement;
  /** Persistent controls beside the button to reframe the game. */
  dock: HTMLDivElement;
  connect(send: (data: PlayMessage) => void): void;
  receive(data: ServerMsg): void;
  offline(): void;
  sticker(index: number): void;
  onLeave?: () => void;
}

const byId = (id: string) => document.getElementById(id)!;
let placed = 0;

function placeSticker(index: number) {
  if (!canEdit()) return;
  const size = 116 / S.cam.z;
  const center = screenToWorld(innerWidth / 2, innerHeight / 2);
  const x = center.x + ((placed % 2 ? -1 : 1) * innerWidth * 0.31) / S.cam.z - size / 2;
  const y = center.y - size / 2 + (((placed >> 1) % 3) - 1) * size * 0.6;
  placed++;
  setTool('select');
  checkpoint();
  const id = uid();
  if (index < 6) {
    S.items.push({ id, type: 'image', x, y, w: size, h: size, blob: 'kitten-' + index });
  } else {
    S.items.push({ id, type: 'text', x, y, w: size, h: size, fs: size * 0.62, text: STAMPS[index - 6], color: 'ink' });
  }
  selectIds([id]);
  changed();
}

export async function initPlayBoard(game: NonNullable<typeof session.play>) {
  const layer = document.createElement('div');
  layer.id = 'play-surface';
  const { x, y, w, h } = PLAY_AREA;
  layer.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
  // The game lives below normal nodes and ink, in the very same camera transform.
  world.prepend(layer);

  const dock = document.createElement('div');
  dock.id = 'play-dock';
  dock.className = 'panel';
  dock.setAttribute('role', 'group');
  dock.setAttribute('aria-label', 'Game controls');
  dock.innerHTML = `
    <button class="cbtn" id="focus-game" data-tip="Focus game" aria-label="Focus game">${icon('fit', 18)}<span>Focus game</span></button>
    <button class="cbtn" id="play-hide" data-tip="Hide board items" aria-label="Hide board items" aria-pressed="false">${icon('eye', 18)}</button>
    <span class="sep"></span>`;
  document.body.append(dock);
  const host: PlayHost = {
    world: layer,
    dock,
    sticker: placeSticker,
    connect: connectPlayBoard,
    receive: receivePlayBoard,
    offline: playBoardOffline,
  };
  const exit = document.createElement('a');
  exit.href = '/?public-fun';
  exit.className = 'cbtn';
  exit.id = 'leave-play';
  exit.setAttribute('aria-label', 'Leave game');
  exit.dataset.tip = 'Back to Public fun';
  exit.innerHTML = icon('chevronLeft');
  exit.onclick = e => {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) host.onLeave?.();
  };
  byId('topbar').prepend(exit);

  function focus(animated: boolean) {
    const top = Math.max(dock.getBoundingClientRect().bottom, byId('topbar').getBoundingClientRect().bottom) + 12;
    const bottom = byId('toolbar').getBoundingClientRect().top - (innerWidth <= 760 ? 68 : 26);
    const small = innerWidth <= 600;
    // On a narrow screen Focus zooms in on the playable part. Zoom to fit still
    // includes the mascots, scoreboard and every annotation on the wider board.
    const width = small && animated && game === 'tic-tac-toe' ? 490 : w;
    const z = Math.max(0.2, Math.min(1, (innerWidth - (small ? 12 : 64)) / width, (bottom - top) / (h + 64)));
    const cam = { x: innerWidth / 2, y: (top + bottom) / 2 + 10 * z, z };
    if (animated) animateCam(cam);
    else {
      stopCamAnim();
      S.cam = cam;
      applyCamera();
    }
  }

  const hide = byId('play-hide');
  function hideItems(on: boolean) {
    if (on) {
      setTool('select');
      selectIds([]);
    }
    viewport.classList.toggle('game-only', on);
    hide.classList.toggle('on', on);
    hide.setAttribute('aria-pressed', String(on));
    hide.dataset.tip = on ? 'Show board items' : 'Hide board items';
    hide.setAttribute('aria-label', hide.dataset.tip);
  }
  hide.onclick = () => hideItems(!viewport.classList.contains('game-only'));
  const show = () => {
    if (viewport.classList.contains('game-only')) hideItems(false);
  };
  events.addEventListener('local-change', show);
  new MutationObserver(() => {
    if (S.tool !== 'select' && S.tool !== 'hand' && !S.tool.startsWith('zoom')) show();
  }).observe(viewport, { attributes: true, attributeFilter: ['data-tool'] });

  byId('focus-game').onclick = () => {
    if (!userMovedCamera()) return;
    closePopovers();
    setTool('select');
    selectIds([]);
    focus(true);
  };
  layer.addEventListener('dblclick', e => e.stopPropagation());
  dock.addEventListener('pointerdown', () => {
    closePopovers();
    if (S.editing) stopEditing();
  });
  // No uploads, account editing or saved-board operations on an anonymous canvas.
  for (const action of [
    'import-pdf',
    'contributor-dots',
    'account',
    'tour',
    'release-tour',
    'export',
    'record',
    'screenshot',
    'media',
  ]) {
    const button = document.querySelector<HTMLButtonElement>(`#menu [data-action="${action}"]`);
    if (button) button.hidden = true;
  }
  for (const id of ['img-btn', 'shot-btn']) byId(id).hidden = true;
  events.addEventListener('welcome', e => {
    if ((e as CustomEvent<boolean>).detail) focus(false);
  });
  // Keep the same world point at the centre through window resizes. Refit
  // when the user was still looking at the default camera.
  let lastWidth = innerWidth,
    lastHeight = innerHeight;
  let initial = { ...S.cam };
  window.addEventListener('resize', () => {
    if (S.editing) return;
    if (S.cam.x === initial.x && S.cam.y === initial.y && S.cam.z === initial.z) {
      focus(false);
      initial = { ...S.cam };
    } else {
      S.cam.x += (innerWidth - lastWidth) / 2;
      S.cam.y += (innerHeight - lastHeight) / 2;
      applyCamera();
    }
    lastWidth = innerWidth;
    lastHeight = innerHeight;
  });
  const app = game === 'kittens-maxx' ? await import('./meow/main') : await import('./tictactoe/main');
  app.mount(host);
  document.body.classList.add('loaded');
  focus(false);
  initial = { ...S.cam };
}
