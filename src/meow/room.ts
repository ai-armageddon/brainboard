// Only anonymous, transient play data crosses this socket. Never send account or board identifiers.
import type { ServerMsg } from '../protocol';
import type { PlayMessage } from '../play-route';
export const CAPACITY = 25;
export const ROOM_URL = '/play/kittens-maxx/';
export const SOCKET_PATH = '/ws/kittens-maxx';
export const DIRECTORY_URL = '/api/play/kittens-maxx';
export const KITTENS = ['Sir Toast', 'Diva', 'Bass Drop', 'Pickle', 'Beans', 'Sprinkles'] as const;
export const CURSOR_COLORS = ['#c22e6b', '#ac5514', '#087f70', '#2161c6', '#7d45c2', '#565086'] as const;
export const STAMPS = ['💖', '🐾', '🐟', '🌈', '✨', '🧶', '😹', '👑'] as const;
export interface Point {
  x: number;
  y: number;
}
export interface Player {
  id: string;
  name: string;
  color: number;
  cat: number;
  score: number;
}
export interface Bot extends Point {
  id: string;
  name: string;
  color: number;
  cat: number;
}
export interface Match {
  round: number;
  cats: [number, number];
  votes: [number, number];
  ends: number;
  // Show the result for a few seconds before the next pair arrives.
  result: 'left' | 'right' | 'tie' | null;
}
export interface Yarn extends Point {
  id: number;
  expires: number;
}
export interface Music {
  dj: string | null;
  until: number;
  track: number;
  start: number;
  video: string | null;
  videoStart: number;
}
export interface Game {
  players: Player[];
  bots: Bot[];
  match: Match;
  wins: number[];
  yarn: Yarn;
  music: Music;
}
export interface Listing {
  count: number;
  capacity: number;
  bots: number;
}
export type Action =
  | { t: 'board'; data: PlayMessage }
  | { t: 'vote'; round: number; side: 0 | 1 }
  | { t: 'catch'; id: number }
  | { t: 'dj' | 'leave-dj' }
  | { t: 'track'; track: number }
  | { t: 'video'; video: string | null };
export type Outgoing =
  | { t: 'hello'; you: string; now: number; game: Game }
  | { t: 'players'; players: Player[] }
  | { t: 'board'; data: ServerMsg }
  | { t: 'match'; match: Match; wins: number[]; voter?: string; side?: 0 | 1 }
  | { t: 'yarn'; yarn: Yarn; winner?: string; score?: number }
  | { t: 'music'; music: Music }
  | { t: 'error'; message: string };
