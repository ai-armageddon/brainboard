// Public games and private tables share the rules. Private keys only travel
// in URL fragments and the first socket message, never in board listings.
import type { ServerMsg } from '../protocol';
import type { PlayMessage } from '../play-route';
export const PATH = '/play/tic-tac-toe/';
export const SOCKET = '/ws/tic-tac-toe';
export const LISTING = '/api/play/tic-tac-toe';
export const REACTIONS = ['👏', '🔥', '😹', '😱', '💜', '💀', '👑', 'GG'] as const;
export type Mark = 'X' | 'O';
export type Mode = 'create' | 'private' | 'play' | 'watch';
export type Player = { name: string; awayUntil: number };
export type Listing = { players: number; spectators: number; reserved?: number };
export interface Game {
  seats: Record<Mark, Player | null>;
  spectators: number;
  cells: (Mark | null)[];
  stickers: number[];
  turn: Mark;
  round: number;
  score: { X: number; O: number; draws: number };
  result: Mark | 'draw' | null;
  line: number[]; // winning cell indices
  rematch: Mark[];
  last: number | null;
}
export interface Identity {
  seat: Mark | null;
  name: string;
  canSit: Mark[]; // public players or an authorized private seat only
  resume?: string; // reconnect credential for a public player
  privateKey?: string; // newly created owner's key
  opponentKey?: string; // owner only
  watchKey?: string; // private room spectator invite
}
export type Action =
  | { t: 'board'; data: PlayMessage }
  | { t: 'join'; mode: Mode; key?: string; resume?: string }
  | { t: 'move'; round: number; cell: number; sticker?: boolean }
  | { t: 'sit'; seat: Mark }
  | { t: 'leave' | 'stand' | 'rematch' }
  | { t: 'react'; sticker: number };
export type Event =
  | { t: 'board'; data: ServerMsg }
  | { t: 'hello'; now: number; me: Identity; game: Game }
  | { t: 'me'; me: Identity }
  | { t: 'state'; game: Game }
  | { t: 'react'; name: string; sticker: number; seat: Mark | null }
  | { t: 'error'; message: string };
