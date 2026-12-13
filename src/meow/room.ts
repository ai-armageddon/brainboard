// Only anonymous, transient play data crosses this socket. Never send account or board identifiers.
export const CAPACITY = 25;
export const ROOM_URL = '/play/kittens-maxx/';
export const SOCKET_PATH = '/ws/kittens-maxx';
export const DIRECTORY_URL = '/api/play/kittens-maxx';
export const KITTENS = ['Sir Toast', 'Diva', 'Bass Drop', 'Pickle', 'Beans', 'Sprinkles'] as const;
export const INK = ['#ff629f', '#ffce47', '#53ebc3', '#7ed6ff', '#bd98ff', '#fff9eb'] as const;
export const STAMPS = ['💖', '🐾', '🐟', '🌈', '✨', '🧶', '😹', '👑'] as const;
export const W = 1200,
  H = 720;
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
export type Mark = { id: string; owner: string } & (
  | { kind: 'ink'; color: number; points: number[] }
  | { kind: 'stamp'; stamp: number; x: number; y: number; angle: number }
);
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
  marks: Mark[];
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
  | ({ t: 'cursor'; pen?: number } & Point)
  | { t: 'ink'; color: number; points: number[] }
  | ({ t: 'stamp'; stamp: number } & Point)
  | { t: 'undo' }
  | { t: 'vote'; round: number; side: 0 | 1 }
  | { t: 'catch'; id: number }
  | { t: 'dj' | 'leave-dj' }
  | { t: 'track'; track: number }
  | { t: 'video'; video: string | null };
export type Outgoing =
  | { t: 'hello'; you: string; now: number; game: Game }
  | { t: 'players'; players: Player[] }
  | { t: 'cursor'; id: string; x: number; y: number; pen?: number }
  | { t: 'mark'; mark: Mark; removed?: string }
  | { t: 'remove'; id: string }
  | { t: 'match'; match: Match; wins: number[]; voter?: string; side?: 0 | 1 }
  | { t: 'yarn'; yarn: Yarn; winner?: string; score?: number }
  | { t: 'music'; music: Music }
  | { t: 'error'; message: string };
