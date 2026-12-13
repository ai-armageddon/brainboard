import type { ClientMsg } from './protocol';

// The same board document and editor serve ordinary boards and game rooms.
export function playRoute(path: string) {
  const game = /^\/play\/(kittens-maxx|tic-tac-toe)(?:\/(?:index\.html)?)?$/.exec(path)?.[1];
  return game === 'kittens-maxx' || game === 'tic-tac-toe' ? game : null;
}

export const PLAY_AREA = { x: -500, y: -290, w: 1000, h: 580 };
export const PLAY_MAX_PAYLOAD = 256 * 1024;
export type PlayMessage = Extract<ClientMsg, { t: 'ops' | 'presence' | 'ink' }> | { t: 'refresh' };
