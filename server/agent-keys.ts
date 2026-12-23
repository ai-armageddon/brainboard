// Agent keys are independent of the cookies and links used by people. All writes and
// authorization checks for a board share its existing archive / persistence queue.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentKey, AgentTask } from '../src/agent-types.ts';
import { boardExists, DATA_DIR, isValidId, withBoardWrite } from './store.ts';

interface BoardGrant {
  clientId: string;
  resource: string;
  scope: 'board';
  /** Some clients explicitly request continued access via rotating refresh tokens. */
  offline?: boolean;
  accessExpires: number;
  refreshDigest: string;
  usedRefresh: string[];
}
interface StoredKey extends Omit<AgentKey, 'oauth'> { digest: string; owner: string | null; grant?: BoardGrant }
type OwnerLookup = (board: string) => Promise<string | null>;
const accessSeconds = 3600;
const directory = path.join(DATA_DIR, 'agent-keys');
function file(id: string) {
  if (!isValidId(id)) throw new Error('Invalid board id');
  return path.join(directory, id + '.json');
}
const digest = (token: string) => createHash('sha256').update(token).digest();
const encodedDigest = (token: string) => digest(token).toString('base64url');
const secret = (prefix: string, board: string) => prefix + board + '.' + randomBytes(32).toString('base64url');
const roleAllowed = (role: string) => ['viewer', 'suggest', 'editor'].includes(role);
const refreshPattern = /^bbrt_([A-Za-z0-9_-]{1,64})\.[A-Za-z0-9_-]{43}$/;
const accessPattern = /^bbat_([A-Za-z0-9_-]{1,64})\.[A-Za-z0-9_-]{43}$/;

export class AgentError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function keyInfo({ id, name, role, created, expires, lastUsed, task, grant }: StoredKey): AgentKey {
  return { id, name, role, created, expires, lastUsed, task, ...(grant ? { oauth: true as const } : {}) };
}

async function load(board: string): Promise<StoredKey[]> {
  try {
    const keys: StoredKey[] = JSON.parse(await fs.readFile(file(board), 'utf8'));
    const live = keys.filter(k => k.expires > Date.now());
    if (live.length !== keys.length) await save(board, live);
    return live;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

// Authorization codes are transient. Capture this marker at consent time so a code
// issued just before archival or an ownership transfer cannot grant access later.
const consents = new Map<string, { marker: string; timer: NodeJS.Timeout }>();
export function boardConsent(board: string) {
  const previous = consents.get(board);
  clearTimeout(previous?.timer);
  const marker = previous?.marker ?? randomBytes(16).toString('base64url');
  const timer = setTimeout(() => consents.delete(board), 30 * 60_000).unref();
  consents.set(board, { marker, timer });
  return marker;
}

/** Called inside withBoardWrite when the board is archived or changes owners. */
export async function clearAgentKeys(board: string) {
  clearTimeout(consents.get(board)?.timer);
  consents.delete(board);
  await fs.rm(file(board), { force: true });
}

async function save(board: string, keys: StoredKey[]) {
  if (!keys.length) return fs.rm(file(board), { force: true });
  await fs.mkdir(directory, { mode: 0o700, recursive: true });
  const tmp = file(board) + '.' + randomBytes(8).toString('hex') + '.tmp';
  try {
    await fs.writeFile(tmp, JSON.stringify(keys), { mode: 0o600, flag: 'wx' });
    await fs.rename(tmp, file(board));
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function manageKeys<T>(board: string, owner: () => Promise<string | null>, action: (keys: AgentKey[]) => T) {
  return withBoardWrite(board, async () => {
    if (!await boardExists(board)) throw new AgentError(404, 'Board unavailable.');
    const current = await owner();
    return action((await load(board)).filter(k => k.owner === current).map(keyInfo));
  });
}

async function newKey(board: string, owner: () => Promise<string | null>, fields: Pick<AgentKey, 'name' | 'role'>, days: number,
  grant?: Pick<BoardGrant, 'clientId' | 'resource' | 'scope' | 'offline'>) {
  return withBoardWrite(board, async () => {
    if (!await boardExists(board)) throw new AgentError(404, 'Board unavailable.');
    const current = await owner();
    const keys = (await load(board)).filter(k => k.owner === current);
    if (keys.length >= 20) throw new AgentError(409, 'Revoke an existing key before adding another.');
    const token = secret(grant ? 'bbat_' : 'bbmcp_', board);
    const created = Date.now();
    const key: StoredKey = {
      id: randomBytes(12).toString('base64url'), name: fields.name, role: fields.role, owner: current, created,
      expires: created + days * 86400_000, digest: encodedDigest(token),
    };
    const refresh = grant ? secret('bbrt_', board) : '';
    if (grant) {
      key.grant = { ...grant, accessExpires: created + accessSeconds * 1000, refreshDigest: encodedDigest(refresh), usedRefresh: [] };
    }
    await save(board, [...keys, key]);
    return { key: keyInfo(key), token, refresh };
  });
}

export async function createKey(board: string, owner: () => Promise<string | null>, fields: Pick<AgentKey, 'name' | 'role'>, days: number) {
  const { key, token } = await newKey(board, owner, fields, days);
  return { key, token };
}

const invalidGrant = () => new AgentError(401, 'Connection expired or revoked. Connect again.');
const tokens = (access_token: string, refresh_token: string, expires_in: number, offline?: boolean) =>
  ({ token_type: 'Bearer' as const, access_token, refresh_token, expires_in, scope: offline ? 'board offline_access' : 'board' });

export async function issueBoardGrant(input: {
  board: string; owner: string | null; consent: string; name: string; role: AgentKey['role'];
  clientId: string; resource: string; scope: string; days?: number; offline?: boolean;
}, getOwner: OwnerLookup) {
  const { board, clientId, resource, role, days = 30 } = input;
  if (!isValidId(board) || !clientId || !resource || !input.consent || !roleAllowed(role) ||
      input.scope !== 'board' || !Number.isInteger(days) || days < 1 || days > 30) throw invalidGrant();
  const name = input.name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 40) || 'MCP client';
  const { token, refresh } = await newKey(board, async () => {
    const owner = await getOwner(board);
    if (owner !== input.owner || consents.get(board)?.marker !== input.consent) throw invalidGrant();
    return owner;
  }, { role, name }, days, { clientId, resource, scope: 'board', offline: input.offline });
  return tokens(token, refresh, accessSeconds, input.offline);
}

export async function refreshBoardGrant(clientId: string, resource: string, token: string, getOwner: OwnerLookup,
  scope?: string, onRevoked?: (board: string, keyId: string) => void) {
  const board = refreshPattern.exec(token)?.[1];
  if (!board || (scope !== undefined && scope !== 'board' && scope !== 'board offline_access')) throw invalidGrant();
  return withBoardWrite(board, async () => {
    const keys = await load(board);
    const hash = encodedDigest(token);
    const key = keys.find(k => k.grant && k.grant.clientId === clientId && k.grant.resource === resource &&
      (k.grant.refreshDigest === hash || k.grant.usedRefresh.includes(hash)));
    const grant = key?.grant;
    if (!key || !grant || grant.scope !== 'board' || (scope === 'board offline_access' && !grant.offline) || !roleAllowed(key.role) ||
        !await boardExists(board) || key.owner !== await getOwner(board)) throw invalidGrant();
    const now = Date.now();
    const expiresIn = Math.min(accessSeconds, Math.floor((key.expires - now) / 1000));
    // Keep spent digests until the hard deadline to detect rotation replay (RFC 9700
    // §4.14). Bound growth even for a client requesting far more than hourly refreshes.
    if (grant.refreshDigest !== hash || grant.usedRefresh.length >= 2048 || expiresIn < 1) {
      await save(board, keys.filter(k => k !== key));
      onRevoked?.(board, key.id);
      throw invalidGrant();
    }
    const access = secret('bbat_', board), refresh = secret('bbrt_', board);
    grant.usedRefresh.push(hash);
    grant.refreshDigest = encodedDigest(refresh);
    grant.accessExpires = now + expiresIn * 1000;
    key.digest = encodedDigest(access);
    await save(board, keys);
    return tokens(access, refresh, expiresIn, grant.offline && scope !== 'board');
  });
}

/** Either current credential revokes the entire connection for its issuing client. */
export async function revokeBoardGrant(clientId: string, token: string) {
  const board = (refreshPattern.exec(token) ?? accessPattern.exec(token))?.[1];
  if (!board) return null;
  return withBoardWrite(board, async () => {
    const hash = encodedDigest(token);
    const keys = await load(board);
    const key = keys.find(k => k.grant && k.grant.clientId === clientId &&
      (k.digest === hash || k.grant.refreshDigest === hash));
    if (!key) return null;
    await save(board, keys.filter(k => k !== key));
    return { board, keyId: key.id };
  });
}

export async function updateKey(board: string, owner: () => Promise<string | null>, id: string,
  change: 'revoke' | { text: string; previous: string | null }) {
  return withBoardWrite(board, async () => {
    const current = await owner();
    const keys = (await load(board)).filter(k => k.owner === current);
    const key = keys.find(k => k.id === id);
    if (!key) throw new AgentError(404, 'Key already expired or revoked.');
    if (change === 'revoke') return save(board, keys.filter(k => k !== key));
    if ((key.task?.id ?? null) !== change.previous) throw new AgentError(409, 'The task changed in another tab. Review the current task.');
    if (!change.text) delete key.task;
    else key.task = { id: randomBytes(12).toString('base64url'), text: change.text, status: 'assigned', updated: Date.now() };
    await save(board, keys);
  });
}

type Progress = { id: string; status: Exclude<AgentTask['status'], 'assigned'>; note?: string };

/** The board id is just a lookup hint. Check the digest, expiry, ownership and board
 * existence for every request, and again at the point of a tool's read or mutation.
 * The callback must be synchronous, with no gap between the check and the change. */
export async function withAgent<T>(
  authorization: string | undefined, owner: OwnerLookup,
  action: (board: string, key: AgentKey, grant?: Pick<BoardGrant, 'clientId' | 'accessExpires'>) => T,
  record: boolean | Progress = false, resource?: string,
) {
  const match = /^Bearer ((?:bbmcp|bbat)_([a-zA-Z0-9_-]{1,64})\.[a-zA-Z0-9_-]{43})$/i.exec(authorization ?? '');
  const denied = () => new AgentError(401, 'A valid Brainboard agent key is required.');
  if (!match) throw denied();
  const [, token, board] = match;
  return withBoardWrite(board, async () => {
    const keys = await load(board);
    const hash = digest(token);
    const key = keys.find(k => timingSafeEqual(hash, Buffer.from(k.digest, 'base64url')));
    if (!key || !roleAllowed(key.role) || !await boardExists(board) || key.owner !== await owner(board)) throw denied();
    if (token.startsWith('bbat_') !== !!key.grant) throw denied();
    if (key.grant && (!resource || !key.grant.clientId || key.grant.scope !== 'board' ||
        key.grant.resource !== resource || !(key.grant.accessExpires > Date.now()))) throw denied();
    if (typeof record === 'object') {
      if (key.role === 'viewer') throw new AgentError(403, 'This connection is read-only.');
      if (!key.task || key.task.id !== record.id) throw new AgentError(409, 'Task unavailable. Read your current task again.');
      key.task = { ...key.task, ...record, updated: Date.now() };
    }
    if (typeof record === 'object' || (record && (!key.lastUsed || Date.now() - key.lastUsed >= 60_000))) {
      key.lastUsed = Date.now();
      await save(board, keys);
    }
    if (key.expires <= Date.now() || (key.grant && key.grant.accessExpires <= Date.now())) throw denied();
    // Only the OAuth verifier needs the issuing client and access expiry. Keep this
    // separate from the public key metadata used in the owner panel.
    return action(board, keyInfo(key), key.grant && { clientId: key.grant.clientId, accessExpires: key.grant.accessExpires });
  });
}
