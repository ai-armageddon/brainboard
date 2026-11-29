// One relationship per account pair. The sender starts it and only the recipient can accept.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './store.ts';
import { getUser, type User } from './accounts.ts';
import type { FriendProfile, FriendStatus } from '../src/protocol.ts';

let store: DatabaseSync;
function db() {
  if (store) return store;
  const dir = path.join(DATA_DIR, 'accounts');
  mkdirSync(dir, { recursive: true });
  const connection = new DatabaseSync(path.join(dir, 'friends.sqlite'));
  connection.exec(`CREATE TABLE IF NOT EXISTS friends (
    first TEXT NOT NULL, second TEXT NOT NULL, sender TEXT NOT NULL, accepted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(first, second)
  ); CREATE INDEX IF NOT EXISTS friends_second ON friends(second);`);
  store = connection;
  return store;
}

function pair(a: string, b: string) { return [a, b].sort(); }
function status(row: Record<string, unknown> | undefined, me: string): FriendStatus {
  if (!row) return 'none';
  if (row.accepted) return 'friends';
  return row.sender === me ? 'outgoing' : 'incoming';
}
export function friendStatus(me: string, other: string): FriendStatus {
  const row = db().prepare('SELECT accepted, sender FROM friends WHERE first=? AND second=?').get(...pair(me, other));
  return status(row, me);
}
export function friendProfile(me: string, user: User): FriendProfile {
  return { id: user.id, name: user.name, picture: user.picture ?? '', status: friendStatus(me, user.id) };
}
export function listFriends(me: string) {
  const rows = db().prepare('SELECT * FROM friends WHERE first=? OR second=?').all(me, me);
  return rows.flatMap(row => {
    const user = getUser(String(row.first === me ? row.second : row.first));
    return user ? [{ id: user.id, name: user.name, picture: user.picture ?? '',
      status: status(row, me) }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export function requestFriend(me: string, other: string) {
  db().prepare('INSERT OR IGNORE INTO friends(first, second, sender) VALUES (?, ?, ?)').run(...pair(me, other), me);
}
export function acceptFriend(me: string, other: string) {
  db().prepare('UPDATE friends SET accepted=1 WHERE first=? AND second=? AND sender=?').run(...pair(me, other), other);
  return friendStatus(me, other) === 'friends';
}
export function removeFriend(me: string, other: string) {
  db().prepare('DELETE FROM friends WHERE first=? AND second=?').run(...pair(me, other));
}
