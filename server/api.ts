// HTTP API (mounted in the Vite dev server and in server/main.ts). Live editing goes over /ws.
import { acceptFriend, friendProfile, friendStatus, listFriends, removeFriend, requestFriend } from './friends.ts';
import { searchBoards } from './search.ts';
import { agentSettings, handleMcp, mcpEndpoint } from './agent-http.ts';
import { handleConnectorAuth, isConnectorRoute } from './connector-auth.ts';
import { acceptsPicture } from './profile-picture.ts';
import { DEFAULT_PREVIEW } from '../src/link-preview.ts';
import { boardCard, previewInput, sendCard, sendInviteImage } from './meta.ts';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { sendVideo } from './video.ts';
import type { InviteAccess } from '../src/protocol.ts';
import type { Item } from '../src/types.ts';
import { canAttachImages, canReadImage, noteImageUpload } from './image-access.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  NotFoundError, boardExists, createBoard, findImage, listBoards, metaOf, putImage, readBoard, isValidId,
} from './store.ts';
import {
  anonKey, clearSessionCookie, clientIp, cookie, inviteToken, isCrossSite, ownerKeyOf, ownerSecret, owns, ownsKey,
  principal, sessionCookie, userKey, type Principal,
} from './auth.ts';
import {
  createInvite, findInvite, friendBoards, listedBoards, setBoardPublic, getOwner, getSharing, revokeInvite, setOwner, setLinkPreview, sharedWith, tokenBoards, transferMemberships,
  transferOwnership, updateInvite, canUseInvite, lookupInvite, resetInvitePin, unlockInvite, type Invite, type InviteRole,
} from './sharing.ts';
import {
  archiveBoard, boardHeadcount, flushBoard, keepBoard, listedBoard, liveBoard, liveBoardPresence, onlineByInvite,
  refreshAccess, refreshSessions, renameLiveBoard, scheduleDraftCleanup,
} from './realtime.ts';
import { changeArchive, listArchives } from './archives.ts';
import { requireSiteAction, SiteControlError } from './site-controls.ts';
import { boardPreview, imageCopy, prepareImage, previewKey, PreviewBusy } from './previews.ts';
import { EXPORT_TYPES, exportBoard, type ExportFormat, type ExportOpts } from './export.ts';
import {
  BACKDROPS, MediaUploadError, VIDEO_TYPES, addCapture, addShot, cleanMediaName, getMedia, itemFile, listMedia, mediaFile, publicMedia,
  recordingBytes, renameMedia, renderShot, setPoster, transferMedia, trashMedia, type Backdrop, type VideoExt,
} from './media.ts';
import {
  checkPassword, cleanEmail, cleanName, createSession, createUser, endSession, getUser, limited, publicUser, updateUser, userByEmail,
  searchAccounts, validEmail, type User,
} from './accounts.ts';
import { authenticationOptions, authenticationVerify, registrationOptions, registrationVerify, relyingParty } from './passkeys.ts';
import { HOSTED, ICE_SERVERS, PUBLIC_URL } from './config.ts';
import { BROWSE_ENABLED, BROWSE_RELAY, SEARCH_URL, handleBrowse } from './browse.ts';

const MAX_BODY = 30 * 1024 * 1024;
// Allow a full-resolution 40-megapixel PNG including the camera backdrop.
const MAX_SCREENSHOT = 192 * 1024 * 1024;
/** One recording, and (on the hosted service) all of one person's recordings together. */
const MAX_RECORDING = (HOSTED ? 300 : 4096) * 1024 * 1024;
const MAX_RECORDINGS = 2048 * 1024 * 1024;

/** Set by the server entry point: is this server reachable from other machines? */
export const network = { lan: false };

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const readJson = async <T>(req: IncomingMessage) => JSON.parse((await readBody(req)).toString('utf8') || '{}') as T;

/** Owner-only link metadata. Leave out internal identities and the legacy name prefill. */
function publicInvite(i: Invite) {
  const { token, role, label, from, email, created, seen } = i;
  const account = i.userId && getUser(i.userId);
  return { token, role, label, from, email, created, seen, access: i.access ?? 'link',
    joined: i.members?.length ?? 0, forAccount: !!i.userId, account: account ? { name: account.name, id: account.id } : null };
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function lanUrls(req: IncomingMessage): string[] {
  const port = (req.headers.host ?? '').match(/:(\d+)$/)?.[1];
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}${port ? `:${port}` : ''}`);
    }
  }
  return out;
}

/** Returns true when the request was handled. */
export async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const method = req.method ?? 'GET';
  if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/')) return await handleMcp(req, res), true;
  if (isConnectorRoute(url.pathname)) return handleConnectorAuth(req, res, url);
  if (url.pathname === '/connect' || url.pathname.startsWith('/connect/')) {
    res.setHeader('content-security-policy', "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'; script-src 'self'");
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
    if (url.pathname === '/connect') {
      res.writeHead(308, { location: '/connect/' + url.search }).end();
      return true;
    }
    return false;
  }

  // Old play links now land on the directory. Drop any private fragment from the old address.
  if ((method === 'GET' || method === 'HEAD') && url.pathname.startsWith('/play/')) {
    res.writeHead(302, { location: '/?public-boards#', 'cache-control': 'no-store' }).end();
    return true;
  }

  // Owner sign-in link for other devices: /?owner=<secret> sets a cookie and strips the secret.
  const ownerParam = url.searchParams.get('owner');
  if (ownerParam && !HOSTED && method === 'GET' && !url.pathname.startsWith('/api/')) {
    if (ownerParam === ownerSecret()) {
      url.searchParams.delete('owner');
      res.writeHead(302, {
        'set-cookie': `bb_owner=${encodeURIComponent(ownerParam)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`,
        location: url.pathname + url.search + url.hash,
      });
      res.end();
      return true;
    }
  }

  if (!url.pathname.startsWith('/api/')) return false;
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // drop "api"

  try {
    // A preview bot fetches this PNG without an account, cookies or a board connection.
    if (parts[0] === 'og' && parts.length === 3 && (method === 'GET' || method === 'HEAD')) {
      await sendInviteImage(res, parts[1], parts[2], method === 'HEAD');
      return true;
    }
    // The shared browser's pages. Checked by the board's browser key, not by cookies: the frame they load in
    // has no origin, so it has no identity here (and is given none).
    if (parts[0] === 'browse' && method === 'GET') return await handleBrowse(req, res, url), true;
    if (isCrossSite(req)) return send(res, 403, { error: 'cross-site request refused' }), true;
    const p = principal(req, res);

    // ---- session & accounts
    if (parts[0] === 'session' && method === 'GET') {
      return send(res, 200, {
        user: p.user ? publicUser(p.user) : null,
        local: p.local,
        hosted: HOSTED,
        publicUrl: PUBLIC_URL,
        mcpEndpoint: mcpEndpoint(req),
        passkeys: !!relyingParty(req),
        ice: ICE_SERVERS,
        browser: BROWSE_ENABLED, browserRelay: BROWSE_RELAY, browserSearch: SEARCH_URL,
      }), true;
    }
    if (parts[0] === 'auth') return await handleAuth(req, res, parts.slice(1), method, p), true;

    if (url.pathname === '/api/public-boards' && method === 'GET') {
      const owner = ownerKeyOf(p);
      const rows = await Promise.all((await listedBoards()).map(async b => ({
        id: b.id, name: b.name, token: b.token, mine: b.owner === owner, live: await boardHeadcount(b.id),
      })));
      return send(res, 200, rows.sort((a, b) => b.live - a.live || a.name.localeCompare(b.name))), true;
    }

    if (parts[0] === 'friends') {
      if (!p.user) return send(res, 401, { error: 'Sign in to use Friends.' }), true;
      const me = p.user.id;
      if (parts.length === 1 && method === 'GET') return send(res, 200, listFriends(me)), true;
      if (parts[1] === 'search' && method === 'GET') {
        const query = url.searchParams.get('q')?.trim() ?? '';
        return send(res, 200, searchAccounts(me, query).map(u => friendProfile(me, u))), true;
      }
      const other = getUser(parts[1]);
      if (!other || other.id === me) return send(res, 404, { error: 'Account unavailable.' }), true;
      if (parts[2] === 'boards' && method === 'GET') {
        if (friendStatus(me, other.id) !== 'friends') return send(res, 403, { error: 'Accept the friend request first.' }), true;
        const keys = [userKey(me)];
        if (p.anonId) keys.push(anonKey(p.anonId));
        const boards = await friendBoards(userKey(other.id), keys, me, p);
        const rows = await Promise.all(boards.map(async b => ({ ...b, live: await boardHeadcount(b.id) })));
        return send(res, 200, rows), true;
      }
      if (parts.length === 2 && method === 'POST') {
        if (friendStatus(me, other.id) === 'none' && limited(`friends:${me}`, 40)) {
          return send(res, 429, { error: 'Too many friend requests. Try again later.' }), true;
        }
        requestFriend(me, other.id);
      } else if (parts.length === 2 && method === 'PATCH') {
        if (!acceptFriend(me, other.id)) return send(res, 409, { error: 'There is no incoming request to accept.' }), true;
      } else if (parts.length === 2 && method === 'DELETE') removeFriend(me, other.id);
      else if (parts.length !== 2 || method !== 'GET') return send(res, 404, { error: 'Unknown action.' }), true;
      return send(res, 200, friendProfile(me, other)), true;
    }

    // ---- boards shared with me: ones I joined with a link, or addressed to my account. Only ever my own.
    if ((parts[0] === 'shared' || parts[0] === 'board-search') && method === 'GET') {
      const keys = [p.user ? userKey(p.user.id) : null, p.anonId ? anonKey(p.anonId) : null].filter((k): k is string => !!k);
      if (!keys.length) return send(res, 200, []), true;
      const invited = await sharedWith(keys, p.user?.id ?? null, p);
      if (parts[0] === 'board-search') {
        const hits = await searchBoards(p, invited, url.searchParams.get('q') ?? '', () => res.destroyed, url.searchParams.get('localBoard'));
        return send(res, 200, hits), true;
      }
      const presence = await liveBoardPresence();
      const out = [];
      for (const { boardId, invite, lastHere } of invited) {
        const b = await readBoard(boardId);
        if (!b) continue;
        const owner = await getOwner(boardId);
        const ownerName = owner?.startsWith('user:') ? getUser(owner.slice(5))?.name : undefined;
        out.push({
          id: boardId, name: b.name, rev: b.rev, role: invite.role, from: ownerName ?? invite.from ?? null, token: invite.token,
          updated: b.updated, lastHere, itemCount: b.items.length, ...(presence.get(boardId) ?? { people: [], inCall: 0 }),
        });
      }
      return send(res, 200, out), true;
    }

    // ---- images: an invite must authorize this board and the image on it
    if (parts[0] === 'images') {
      const id = parts[1];
      const token = inviteToken(req, url);
      if (!id && method === 'POST') {
        const allowed = token ? (await tokenBoards(token, p)).some(g => g.role === 'editor') : ownerKeyOf(p) || p.local;
        if (!allowed) return send(res, 403, { error: 'forbidden' }), true;
        const buf = await readBody(req);
        const saved = await putImage(buf, req.headers['content-type'] ?? null);
        noteImageUpload(saved, p);
        void prepareImage(saved).catch(() => {}); // retried on first use
        return send(res, 201, { id: saved }), true;
      }
      if (id && method === 'GET') {
        if (!await canReadImage(id, p, url.searchParams.get('board'), token)) return send(res, 403, { error: 'forbidden' }), true;
        const f = await findImage(id);
        if (!f) return send(res, 404, { error: 'not found' }), true;
        const size = Number(url.searchParams.get('size'));
        const scaled = size === 256 || size === 1024;
        const copy = scaled ? await imageCopy(id, size) : null;
        const bytes = copy ?? await fs.readFile(f.file);
        res.writeHead(200, {
          'content-type': copy ? 'image/png' : f.mime,
          'cache-control': token || (scaled && !copy) ? 'private, no-store' : 'private, max-age=31536000, immutable',
        });
        res.end(bytes);
        return true;
      }
    }

    // ---- my role on a board (owner, or the role an invite gives)
    if (parts[0] === 'me' && method === 'GET') {
      const boardId = url.searchParams.get('board') ?? '';
      if (isValidId(boardId) && await owns(p, boardId) && await boardExists(boardId)) {
        const owner = await getOwner(boardId);
        // "saved" = kept in an account (or on this machine's disk), not just tied to this browser
        return send(res, 200, { role: 'owner', saved: !owner || owner.startsWith('user:') }), true;
      }
      const token = inviteToken(req, url);
      const inv = token && isValidId(boardId) ? await lookupInvite(boardId, token) : null;
      if (!inv) return send(res, 403, { error: 'invalid invite' }), true;
      if (!canUseInvite(inv, p)) {
        const required = inv.access === 'pin' ? 'pin' : p.user ? 'account' : 'signin';
        return send(res, 403, { error: 'Access required.', required }), true;
      }
      // Anyone can receive a forwarded link. Keep the owner's label and intended recipient private.
      const owner = await getOwner(boardId);
      const ownerName = owner?.startsWith('user:') ? getUser(owner.slice(5))?.name : undefined;
      return send(res, 200, {
        role: inv.role,
        from: ownerName ?? inv.from ?? null,
        ownerId: owner?.startsWith('user:') ? owner.slice(5) : null,
        board: (await readBoard(boardId))?.name ?? null,
      }), true;
    }

    if (parts[0] === 'boards' && parts[2] === 'unlock' && parts.length === 3 && method === 'POST') {
      const id = parts[1], token = inviteToken(req, url);
      const invite = token && isValidId(id) ? await lookupInvite(id, token) : null;
      if (invite?.access !== 'pin') return send(res, 403, { error: 'This PIN link is no longer available.' }), true;
      const body = await readJson<{ pin?: string }>(req).catch(() => null);
      const pin = typeof body?.pin === 'string' ? body.pin : '';
      const result = await unlockInvite(id, invite, p, pin, clientIp(req));
      if (result === 'limited') {
        return send(res, 429, { error: 'Too many attempts. Wait 10 minutes before trying again.' }), true;
      }
      if (result !== 'granted') {
        return send(res, 403, { error: 'Incorrect PIN. Ask the board owner for the current six digits.' }), true;
      }
      return send(res, 200, { ok: true }), true;
    }

    if (parts[0] === 'net' && method === 'GET') {
      return send(res, 200, { lan: network.lan, lanUrls: network.lan ? lanUrls(req) : [], hosted: HOSTED, publicUrl: PUBLIC_URL }), true;
    }

    // ---- export: anyone who can open the board (owner or invite holder)
    if (parts[0] === 'boards' && parts[2] === 'export' && method === 'GET') {
      const id = parts[1];
      const token = inviteToken(req, url);
      if (!isValidId(id) || !((await owns(p, id)) || (token && (await findInvite(id, token, p))))) return send(res, 403, { error: 'forbidden' }), true;
      const q = url.searchParams;
      const format = q.get('format') as ExportFormat;
      if (!Object.hasOwn(EXPORT_TYPES, format)) return send(res, 400, { error: 'unknown format' }), true;
      const opts: ExportOpts = {
        ids: q.get('ids')?.split(',').filter(isValidId),
        theme: q.get('theme') === 'dark' ? 'dark' : 'light',
        background: q.get('bg') !== '0',
        scale: Number(q.get('scale')) || 2,
        max: Number(q.get('max')) || undefined,
        onePage: q.get('layout') === 'canvas',
        previewPage: format === 'png' ? Number(q.get('pdfPage')) || undefined : undefined,
      };
      // max is for the 360 px home and 900 px dialog previews. Downloads use scale.
      if (format === 'png' && q.has('max')) {
        if (!opts.max || !Number.isInteger(opts.max) || opts.max < 1 || opts.max > 1024 ||
            (q.has('pdfPage') && (!opts.previewPage || !Number.isSafeInteger(opts.previewPage) || opts.previewPage < 1))) {
          return send(res, 400, { error: 'Invalid preview size or page' }), true;
        }
        // Welcome cards name a saved revision. The export dialog also needs recent live edits.
        if (!q.has('rev')) await flushBoard(id);
        const saved = await readBoard(id);
        if (!saved) return send(res, 404, { error: 'not found' }), true;
        const etag = '"' + previewKey(saved, opts) + '"';
        const headers = { etag, 'cache-control': 'private, no-cache' };
        if (req.headers['if-none-match']?.split(',').some(t => t.trim().replace(/^W\//, '') === etag)) {
          res.writeHead(304, headers).end();
          return true;
        }
        const { png, incomplete } = await boardPreview(saved, opts);
        if (!png) return send(res, 422, { error: 'Nothing to export yet' }), true;
        res.writeHead(200, { 'content-type': 'image/png', ...(incomplete ? { 'cache-control': 'no-store' } : headers) });
        res.end(png);
        return true;
      }
      const b = (await liveBoard(id)) ?? (await readBoard(id));
      if (!b) return send(res, 404, { error: 'not found' }), true;
      const out = await exportBoard(b, format, opts);
      if (out === null) return send(res, 422, { error: 'Nothing to export yet' }), true;
      const name = `${(b.name || 'brainboard').replace(/[\\/:*?"<>|]+/g, '').trim() || 'brainboard'}.${EXPORT_TYPES[format].ext}`;
      res.writeHead(200, {
        'content-type': EXPORT_TYPES[format].mime,
        'content-disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        'cache-control': 'no-store',
      });
      res.end(out);
      return true;
    }

    // ---- screenshots: render a capture, keeping it only when requested
    if (parts[0] === 'boards' && parts[2] === 'screenshot' && method === 'POST') {
      const id = parts[1];
      const token = inviteToken(req, url);
      if (!isValidId(id) || !((await owns(p, id)) || (token && (await findInvite(id, token, p))))) return send(res, 403, { error: 'forbidden' }), true;
      const owner = ownerKeyOf(p);
      if (!owner && !p.local) return send(res, 403, { error: 'forbidden' }), true;
      if (limited(`shot:${clientIp(req)}`, 90)) return send(res, 429, { error: 'Too many screenshots at once. Try again in a few minutes.' }), true;
      const b = (await liveBoard(id)) ?? (await readBoard(id));
      if (!b) return send(res, 404, { error: 'not found' }), true;
      const body = await readJson<{ frame?: Record<string, unknown>; scale?: number; theme?: string; grid?: boolean; zoom?: number; backdrop?: string; name?: string; keepInMedia?: boolean }>(req);
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e8 ? v : NaN);
      const frame = { x: num(body.frame?.x), y: num(body.frame?.y), w: num(body.frame?.w), h: num(body.frame?.h) };
      if (Object.values(frame).some(Number.isNaN) || frame.w < 1 || frame.h < 1) return send(res, 400, { error: 'Frame an area first' }), true;
      const backdrop: Backdrop = (BACKDROPS as readonly string[]).includes(String(body.backdrop)) ? body.backdrop as Backdrop : 'none';
      const theme = body.theme === 'dark' ? 'dark' : 'light';
      const zoom = num(body.zoom);
      const keepInMedia = body.keepInMedia === true;
      const shot = await renderShot(b, { frame, scale: num(body.scale) || 2, theme, backdrop, grid: body.grid && zoom > 0 ? { zoom } : undefined }, keepInMedia);
      if (!keepInMedia) {
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-image-width': shot.w, 'x-image-height': shot.h });
        res.end(shot.png);
        return true;
      }
      const item = await addShot({
        name: cleanMediaName(body.name) || `${b.name} screenshot`, owner, board: { id: b.id, name: b.name },
        w: shot.w, h: shot.h, backdrop, theme,
      }, shot.png, shot.thumb);
      return send(res, 201, publicMedia(item)), true;
    }

    // ---- media: your own screenshots and recordings
    if (parts[0] === 'media') {
      const mine = (owner: string | null) => ownsKey(p, owner);
      const id = parts[1]?.replace(/\.(png|mp4|webm)$/, '');
      if (!id && method === 'GET') return send(res, 200, (await listMedia(mine)).map(publicMedia)), true;

      // Save a finished capture. The body is the original PNG or video.
      if (!id && method === 'POST') {
        const owner = ownerKeyOf(p);
        if (!owner && !p.local) return send(res, 403, { error: 'forbidden' }), true;
        const ext = (Object.keys(VIDEO_TYPES) as VideoExt[]).find((e) => (req.headers['content-type'] ?? '').startsWith(VIDEO_TYPES[e]));
        const photo = req.headers['content-type'] === 'image/png';
        if (!ext && !photo) return send(res, 415, { error: 'Send a PNG, MP4 or WebM capture' }), true;
        const limit = photo ? MAX_SCREENSHOT : MAX_RECORDING;
        if (Number(req.headers['content-length']) > limit) return send(res, 413, { error: 'Capture is too large for Media. Save it locally instead.' }), true;
        if (limited(`capture:${clientIp(req)}`, 40)) return send(res, 429, { error: 'Too many captures at once. Try again in a few minutes.' }), true;
        if (!photo && HOSTED && (await recordingBytes(owner)) > MAX_RECORDINGS) return send(res, 413, { error: 'Your Media is full of recordings. Delete some to keep new ones.' }), true;
        const q = url.searchParams;
        // Say which board it's of only if they can open that board.
        const boardId = q.get('board');
        let board: { id: string; name: string } | null = null;
        if (boardId && isValidId(boardId)) {
          const token = inviteToken(req, url);
          if ((await owns(p, boardId)) || (token && (await findInvite(boardId, token, p)))) {
            const b = (await liveBoard(boardId)) ?? (await readBoard(boardId).catch(() => null));
            if (b) board = { id: b.id, name: b.name };
          }
        }
        const size = (v: string | null) => Math.min(Math.max(Math.round(Number(v)) || 0, 0), 16384);
        const backdrop: Backdrop = (BACKDROPS as readonly string[]).includes(String(q.get('backdrop'))) ? q.get('backdrop') as Backdrop : 'none';
        try {
          const item = await addCapture({
            ...(photo ? { kind: 'screenshot' } : { kind: 'recording', ext, duration: Math.min(Math.max(Number(q.get('duration')) || 0, 0), 86400) }),
            name: cleanMediaName(q.get('name')), owner, board, w: size(q.get('w')), h: size(q.get('h')),
            backdrop, theme: q.get('theme') === 'dark' ? 'dark' : 'light',
          }, req, limit);
          return send(res, 201, publicMedia(item)), true;
        } catch (e) {
          if (e instanceof MediaUploadError) return send(res, e.status, { error: e.message }), true;
          throw e;
        }
      }

      const it = id ? await getMedia(id) : null;
      if (!it || !mine(it.owner)) return send(res, 404, { error: 'not found' }), true;
      if (parts[2] === 'poster' && method === 'PUT') {
        try {
          await setPoster(it.id, await readBody(req));
        } catch (e) {
          if (e instanceof MediaUploadError) return send(res, e.status, { error: e.message }), true;
          throw e;
        }
        return send(res, 200, { ok: true }), true;
      }
      if (method === 'GET') {
        const thumb = url.searchParams.has('thumb');
        const video = it.kind === 'recording' && !thumb;
        const ext = video ? it.ext ?? 'webm' : 'png';
        const name = `${it.name}.${ext}`;
        const head = {
          'content-type': video ? VIDEO_TYPES[ext as VideoExt] : 'image/png',
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
          ...(url.searchParams.has('download')
            ? { 'content-disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}` }
            : {}),
        };
        if (video) {
          const file = itemFile(it);
          const size = (await fs.stat(file).catch(() => null))?.size;
          if (!size) return send(res, 404, { error: 'not found' }), true;
          sendVideo(req, res, file, size, head);
          return true;
        }
        // A screenshot's thumbnail falls back to the shot itself; a recording without a preview has nothing to show.
        const data = await fs.readFile(mediaFile(it.id, thumb)).catch(() => (thumb && it.kind !== 'recording' ? fs.readFile(mediaFile(it.id)) : null));
        if (!data) return send(res, 404, { error: 'not found' }), true;
        res.writeHead(200, head);
        res.end(data);
        return true;
      }
      if (method === 'PATCH') {
        const body = await readJson<{ name?: string }>(req);
        const renamed = await renameMedia(it.id, String(body.name ?? ''));
        return send(res, 200, renamed ? publicMedia(renamed) : { error: 'not found' }), true;
      }
      if (method === 'DELETE') {
        await trashMedia(it.id);
        return send(res, 200, { ok: true }), true;
      }
    }

    if (parts[0] === 'archives') {
      if (parts.length === 1 && method === 'GET') return send(res, 200, await listArchives(p)), true;
      const archivedAt = url.searchParams.get('archivedAt');
      if (parts.length === 3 && parts[2] === 'restore' && method === 'POST') {
        return send(res, 200, await changeArchive(p, parts[1], 'restore', archivedAt)), true;
      }
      if (parts.length === 2 && method === 'DELETE') return send(res, 200, await changeArchive(p, parts[1], 'delete', archivedAt)), true;
    }

    if (parts[0] === 'boards') {
      const id = parts[1];
      if (!id) {
        if (method === 'GET') {
          const presence = await liveBoardPresence();
          const mine = [];
          for (const b of await listBoards(listedBoard)) {
            const sharing = await getSharing(b.id);
            if (!ownsKey(p, sharing.owner ?? null)) continue;
            const sharedWith = sharing.invites.length
              ? [...new Set(sharing.invites.flatMap(i => i.members?.flatMap(m => m.name ? [m.name] : []) ?? []))]
              : undefined;
            const live = presence.get(b.id) ?? { people: [], inCall: 0 };
            mine.push({ ...b, ...live, live: live.people.length, sharedWith });
          }
          return send(res, 200, mine), true;
        }
        if (method === 'POST') {
          const key = ownerKeyOf(p);
          if (!key && !p.local) return send(res, 403, { error: 'forbidden' }), true;
          const body = await readJson<{ name?: string; automatic?: boolean; items?: Item[]; contributor?: { name?: string; color?: string } }>(req);
          const blobs: string[] = [];
          if (Array.isArray(body.items)) for (const item of body.items) {
            if (item?.type === 'image') {
              if (typeof item.blob !== 'string' || !isValidId(item.blob)) return send(res, 400, { error: 'Invalid image.' }), true;
              blobs.push(item.blob);
            }
          }
          if (blobs.length && !await canAttachImages(blobs, p)) return send(res, 403, { error: 'Image unavailable.' }), true;
          const color = body.contributor?.color;
          const actor = {
            name: p.user?.name || cleanName(body.contributor?.name) || 'Owner',
            color: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : '#657690',
          };
          const b = await createBoard(
            String(body.name ?? 'Untitled board').slice(0, 80),
            Array.isArray(body.items) ? body.items : [], actor, body.automatic === true,
          );
          if (key) await setOwner(b.id, key);
          if (b.automatic) scheduleDraftCleanup(b.id);
          return send(res, 201, metaOf(b)), true;
        }
      }
      if (!isValidId(id) || !(await owns(p, id))) return send(res, 403, { error: 'Only the board owner can do that.' }), true;
      if (parts[2] && !await boardExists(id)) return send(res, 404, { error: 'Board not found.' }), true;
      if (parts[2] === 'agents') return await agentSettings(req, res, p, id, parts.slice(3)), true;
      if (parts[2] === 'visibility' && method === 'PUT') {
        if (!p.user || (await getOwner(id)) !== userKey(p.user.id)) return send(res, 403, { error: 'Sign in as the board owner.' }), true;
        const body = await readJson<{ enabled?: boolean; listed?: boolean }>(req);
        if (typeof body.enabled !== 'boolean' || (body.listed !== undefined && typeof body.listed !== 'boolean') ||
            (!body.enabled && body.listed)) return send(res, 400, { error: 'Choose a board visibility.' }), true;
        const sharing = await getSharing(id);
        if (body.enabled && (!sharing.publicInvite || (body.listed && !sharing.listed))) {
          await requireSiteAction('publishing');
          await keepBoard(id);
        }
        const publicToken = await setBoardPublic(id, body.enabled, body.listed);
        if (!publicToken) await refreshAccess(id);
        return send(res, 200, { publicToken, listed: !!sharing.listed }), true;
      }
      if (parts[2] === 'share') {
        if (parts[3] === 'preview' && parts.length === 4 && (method === 'POST' || method === 'PUT')) {
          const board = await readBoard(id);
          if (!board) return send(res, 404, { error: 'Board not found.' }), true;
          const sharing = await getSharing(id);
          const input = previewInput(await readJson(req), sharing);
          if (!input) return send(res, 400, { error: 'Invalid link preview settings.' }), true;
          if (method === 'POST') {
            await sendCard(res, boardCard(board.name, { ...sharing, ...input }));
            return true;
          }
          await keepBoard(id);
          await setLinkPreview(id, input.preview, input.previewAuthor);
          return send(res, 200, { preview: input.preview }), true;
        }
        if (!parts[3] && method === 'GET') {
          const s = await getSharing(id);
          const online = await onlineByInvite(id);
          return send(res, 200, {
            canPublish: !!p.user && s.owner === userKey(p.user.id), publicToken: s.publicInvite?.token ?? null, listed: !!s.listed,
            invites: s.invites.map(i => {
              const here = online.get(i.token);
              const recent = (i.members ?? []).filter(m => !here?.has(m.key))
                .map(({ name, at }) => ({ name: name ?? 'Guest', at })).sort((a, b) => b.at.localeCompare(a.at));
              return { ...publicInvite(i), online: [...(here?.values() ?? [])], recent };
            }),
            settings: s.settings, preview: s.preview ?? DEFAULT_PREVIEW,
          }), true;
        }
      } else if (parts[2] === 'invites') {
        const token = parts[3];
        if (token === 'resolve' && method === 'POST') {
          await requireSiteAction('invites');
          if (limited(`invite-lookup:${clientIp(req)}`, 30)) return send(res, 429, { error: 'Too many lookups. Try again later.' }), true;
          const email = cleanEmail((await readJson<{ email?: string }>(req))?.email);
          const account = validEmail(email) && userByEmail(email);
          if (!account) return send(res, 404, { error: 'No matching account. Ask them for their Brainboard account ID.' }), true;
          return send(res, 200, { id: account.id, name: account.name }), true;
        }
        if (!token && method === 'POST') {
          const body = await readJson<{ role?: InviteRole; label?: string; from?: string; email?: string; friendId?: string; access?: InviteAccess; accountId?: string }>(req);
          await requireSiteAction('invites');
          if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'Invalid invitation.' }), true;
          // Older clients omitted access for transferable links. A named account
          // or friend always requires a login, even from an older client.
          const access = body.access === undefined ? (body.accountId || body.friendId ? 'restricted' : 'link') : body.access;
          if (access !== 'link' && access !== 'restricted' && access !== 'pin') return send(res, 400, { error: 'Choose a link access option.' }), true;
          if (body.role !== undefined && body.role !== 'viewer' && body.role !== 'editor') {
            return send(res, 400, { error: 'Choose Can view or Can edit.' }), true;
          }
          for (const key of ['accountId', 'friendId'] as const) {
            const value = body[key];
            if (value !== undefined && (typeof value !== 'string' || !isValidId(value) || access !== 'restricted')) {
              return send(res, 400, { error: 'Choose an existing account for a restricted link.' }), true;
            }
          }
          const inviter = p.user?.name ?? String(body.from ?? '');
          const email = cleanEmail(body.email);
          if (email && !validEmail(email)) return send(res, 400, { error: 'That email doesn’t look right' }), true;
          if ((body.accountId && body.friendId) || (access === 'pin' && email)) {
            return send(res, 400, { error: 'Choose one way to share.' }), true;
          }
          if (body.friendId && (!p.user || friendStatus(p.user.id, body.friendId) !== 'friends')) {
            return send(res, 403, { error: 'Choose someone from your friends list.' }), true;
          }
          // An email is only a lookup hint. A restricted link requires an existing account ID.
          const recipient = body.friendId || body.accountId;
          const account = recipient ? getUser(recipient) : access === 'link' && email ? userByEmail(email) : null;
          if (access === 'restricted' && (!account || (email && account.email !== email))) {
            return send(res, 400, { error: 'Choose an existing Brainboard account and check the account ID.' }), true;
          }
          if (access === 'pin' && limited(`pin-create:${clientIp(req)}`, 50)) return send(res, 429, { error: 'Too many PINs. Try again later.' }), true;
          const label = String(body.label ?? '').trim() || account?.name || email;
          await keepBoard(id);
          const { inv, pin } = await createInvite(id, body.role === 'editor' ? 'editor' : 'viewer', label, inviter, {
            access, email: email || undefined, userId: account?.id,
          });
          return send(res, 201, { ...publicInvite(inv), pin }), true;
        }
        if (token && method === 'PATCH') {
          const body = await readJson<{ role?: InviteRole; label?: string; resetPin?: boolean; access?: unknown }>(req);
          if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'Invalid invitation.' }), true;
          if (body.access !== undefined || 'accountId' in body || 'friendId' in body || 'email' in body) {
            return send(res, 400, { error: 'Revoke the link and create a new one to change access.' }), true;
          }
          if (body.resetPin === true) {
            if (limited(`pin-create:${clientIp(req)}`, 50)) return send(res, 429, { error: 'Too many PINs. Try again later.' }), true;
            const reset = await resetInvitePin(id, token);
            if (!reset) return send(res, 404, { error: 'This PIN link is no longer available.' }), true;
            await refreshAccess(id);
            return send(res, 200, { ...publicInvite(reset.inv), pin: reset.pin }), true;
          }
          const inv = await updateInvite(id, token, body);
          await refreshAccess(id);
          return send(res, inv ? 200 : 404, inv ? publicInvite(inv) : { error: 'not found' }), true;
        }
        if (token && method === 'DELETE') {
          await revokeInvite(id, token);
          await refreshAccess(id);
          return send(res, 200, { ok: true }), true;
        }
      } else if (!parts[2]) {
        if (method === 'GET') {
          // A recently acknowledged edit may still be waiting for the disk debounce.
          const b = (await liveBoard(id)) ?? (await readBoard(id));
          return send(res, b ? 200 : 404, b ?? { error: 'not found' }), true;
        }
        if (method === 'PATCH') {
          const body = await readJson<{ name?: string; keep?: boolean }>(req);
          if (body.keep === true) return send(res, 200, metaOf(await keepBoard(id))), true;
          return send(res, 200, metaOf(await renameLiveBoard(id, String(body.name ?? '').slice(0, 80)))), true;
        }
        if (method === 'DELETE') {
          await archiveBoard(id);
          return send(res, 200, { ok: true }), true;
        }
      }
    }

    send(res, 404, { error: 'unknown endpoint' });
  } catch (err) {
    if (err instanceof SiteControlError) send(res, err.status, { error: err.message });
    else if (err instanceof PreviewBusy) {
      res.setHeader('retry-after', '2');
      send(res, 503, { error: 'Preview temporarily unavailable' });
    } else if (err instanceof NotFoundError) send(res, 404, { error: err.message });
    else {
      console.error('[brainboard api]', err);
      send(res, 500, { error: (err as Error).message });
    }
  }
  return true;
}

// ---------------------------------------------------------------- accounts

class AuthError extends Error {
  status: number;
  constructor(status: number, msg: string) { super(msg); this.status = status; }
}

/** Sign the browser in and move its anonymous boards into the account. */
async function signIn(res: ServerResponse, p: Principal, user: User) {
  sessionCookie(res, await createSession(user.id));
  const claimed = p.anonId ? await transferOwnership(anonKey(p.anonId), userKey(user.id)) : 0;
  if (p.anonId) await refreshSessions();
  if (p.anonId) await transferMemberships(anonKey(p.anonId), userKey(user.id));
  if (p.anonId) await transferMedia(anonKey(p.anonId), userKey(user.id));
  return { user: publicUser(user), claimed };
}

function profilePicture(value: unknown) {
  if (value === undefined) return undefined;
  if (!acceptsPicture(value)) throw new AuthError(400, 'Invalid profile picture.');
  return value;
}

async function handleAuth(req: IncomingMessage, res: ServerResponse, parts: string[], method: string, p: Principal) {
  const route = `${method} ${parts.join('/')}`;
  const ip = clientIp(req);
  try {
    if (method === 'POST' && route !== 'POST logout' && limited(`auth:${ip}`, 30)) {
      throw new AuthError(429, 'Too many attempts. Please wait a few minutes and try again.');
    }
    switch (route) {
      case 'POST signup': {
        const b = await readJson<{ name?: string; email?: string; password?: string; picture?: string }>(req);
        await requireSiteAction('signups');
        const name = cleanName(b.name), email = cleanEmail(b.email), password = String(b.password ?? '');
        if (!name) throw new AuthError(400, 'Choose a screen name.');
        if (!validEmail(email)) throw new AuthError(400, 'That email doesn’t look right.');
        if (password.length < 8) throw new AuthError(400, 'Use at least 8 characters for your password.');
        if (password.length > 200) throw new AuthError(400, 'That password is too long.');
        if (userByEmail(email)) throw new AuthError(409, 'There’s already an account with this email. Sign in instead.');
        const user = await createUser({ name, email, password, picture: profilePicture(b.picture) });
        return send(res, 201, await signIn(res, p, user));
      }
      case 'POST login': {
        const b = await readJson<{ email?: string; password?: string }>(req);
        const email = cleanEmail(b.email);
        if (limited(`login:${email}`, 10)) throw new AuthError(429, 'Too many attempts. Please wait a few minutes and try again.');
        const user = userByEmail(email);
        if (!(await checkPassword(user, String(b.password ?? '')))) throw new AuthError(401, 'Email or password is incorrect.');
        return send(res, 200, await signIn(res, p, user!));
      }
      case 'POST passkey/register/options': {
        const b = await readJson<{ name?: string }>(req);
        if (!p.user) await requireSiteAction('signups');
        const name = cleanName(b.name);
        if (!p.user && !name) throw new AuthError(400, 'Choose a screen name.');
        return send(res, 200, await registrationOptions(req, { name, user: p.user }));
      }
      case 'POST passkey/register/verify': {
        const b = await readJson<{ flow?: string; response?: never; picture?: string }>(req);
        const user = await registrationVerify(req, b.flow, b.response!, profilePicture(b.picture));
        if (p.user?.id === user.id) return send(res, 200, { user: publicUser(user), claimed: 0 });
        return send(res, 201, await signIn(res, p, user));
      }
      case 'POST passkey/login/options':
        return send(res, 200, await authenticationOptions(req));
      case 'POST passkey/login/verify': {
        const b = await readJson<{ flow?: string; response?: never }>(req);
        const user = await authenticationVerify(req, b.flow, b.response!);
        return send(res, 200, await signIn(res, p, user));
      }
      case 'POST logout':
        await endSession(cookie(req, 'bb_session'));
        await refreshSessions();
        clearSessionCookie(res);
        return send(res, 200, { ok: true });
      case 'PATCH me': {
        if (!p.user) throw new AuthError(401, 'Sign in first.');
        const b = await readJson<{ name?: string; picture?: string }>(req);
        const name = cleanName(b.name);
        if (!name) throw new AuthError(400, 'Choose a screen name.');
        const picture = profilePicture(b.picture);
        const u = await updateUser(p.user.id, (x) => {
          x.name = name;
          if (picture !== undefined) x.picture = picture || undefined;
        });
        return send(res, 200, { user: publicUser(u!) });
      }
    }
    send(res, 404, { error: 'unknown endpoint' });
  } catch (err) {
    if (err instanceof AuthError || err instanceof SiteControlError) return send(res, err.status, { error: err.message });
    console.warn('[brainboard auth]', (err as Error).message);
    send(res, 400, { error: (err as Error).message || 'Something went wrong.' });
  }
}
