// A board ID after # never reaches the server. Only a live invite can select a board's preview.
import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { cleanName, getUser } from './accounts.ts';
import { imageSize, isValidId, readBoard } from './store.ts';
import { findInvite, getSharing, tokenBoards, type Invite, type Sharing } from './sharing.ts';
import { DEFAULT_PREVIEW, type LinkPreview } from '../src/link-preview.ts';
import { JPEG_PREFIX } from '../src/profile-picture.ts';
import { acceptsPicture } from './profile-picture.ts';
import type { Card } from './preview-image.ts';
import { PROD_URL } from './config.ts';
import { playRoute } from '../src/play-route.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const hash = (value: string) => createHash('sha256').update(value).digest('base64url');

function validCover(data: string) {
  if (!data) return true;
  const max = 200 * 1024;
  if (data.length > JPEG_PREFIX.length + 4 * Math.ceil(max / 3) || !data.startsWith(JPEG_PREFIX + '/9j/')) return false;
  const bytes = Buffer.from(data.slice(JPEG_PREFIX.length), 'base64');
  if (bytes.length > max || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return false;
  const size = imageSize(bytes);
  return size && size.w > 0 && size.w <= 1000 && size.h > 0 && size.h <= 400;
}

export function previewInput(input: Partial<LinkPreview> & { from?: string; picture?: string }, sharing: Sharing) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { title, description, theme, author, cover } = { ...DEFAULT_PREVIEW, ...input };
  if (typeof title !== 'string' || title.length > 80 || typeof description !== 'string' || description.length > 200 ||
      (theme !== 'light' && theme !== 'dark') || !['name', 'photo', 'none'].includes(author) ||
      typeof cover !== 'string' || !validCover(cover)) return null;
  const preview: LinkPreview = { title: clean(title), description: clean(description), theme, author, cover };
  // Account names and photos come only from that owner's profile. Anonymous owners
  // have no server profile, so keep the display name and (on opt-in) the supplied JPEG or preset.
  let previewAuthor: Sharing['previewAuthor'];
  if (author !== 'none' && !sharing.owner?.startsWith('user:')) {
    const picture = author === 'photo' ? input.picture : undefined;
    if (picture !== undefined && !acceptsPicture(picture)) return null;
    previewAuthor = { name: cleanName(input.from), picture };
  }
  return { preview, previewAuthor };
}

export function boardCard(boardName: string, sharing: Sharing, invite?: Invite): Card {
  const prefs = sharing.preview ?? DEFAULT_PREVIEW;
  const owner = sharing.owner?.startsWith('user:') ? getUser(sharing.owner.slice(5)) : sharing.previewAuthor;
  const name = prefs.author === 'none' ? '' : owner?.name || invite?.from || '';
  return {
    title: prefs.title || clean(boardName) || 'Untitled board',
    dark: prefs.theme === 'dark', cover: prefs.cover, name,
    picture: name && prefs.author === 'photo' ? owner?.picture ?? '' : '',
  };
}

// A separate, image-only capability. It cannot be used as an invite. Scope it
// to this board and expire old URLs when the card or the live invite changes.
const imageKey = (id: string, token: string) => hash('preview-v1/' + id + '/' + token);
const revision = (card: Card) => hash(JSON.stringify(card)).slice(0, 20);
const images = new Map<string, Promise<Buffer>>();

export async function sendCard(res: ServerResponse, card: Card, head = false, cacheKey?: string) {
  const { previewImage } = await import('./preview-image.ts');
  let png = cacheKey && images.get(cacheKey);
  if (!png) {
    png = previewImage(card);
    if (cacheKey) {
      if (images.size >= 24) images.delete(images.keys().next().value!);
      images.set(cacheKey, png);
      png.catch(() => images.delete(cacheKey));
    }
  }
  const bytes = await png;
  res.writeHead(200, {
    'content-type': 'image/png', 'content-length': bytes.length,
    'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow',
  });
  res.end(head ? undefined : bytes);
}

export async function sendInviteImage(res: ServerResponse, id: string, file: string, head: boolean) {
  const match = /^([\w-]{43})\.([\w-]{20})\.png$/.exec(file);
  if (match && isValidId(id)) {
    const sharing = await getSharing(id);
    const invites = sharing.publicInvite ? [sharing.publicInvite, ...sharing.invites] : sharing.invites;
    const invite = invites.find(i => imageKey(id, i.token) === match[1]);
    const board = invite && await readBoard(id);
    if (board) {
      const card = boardCard(board.name, sharing, invite);
      if (revision(card) === match[2]) return sendCard(res, card, head, match[2]);
    }
  }
  res.writeHead(404, { 'cache-control': 'no-store' }).end();
}

function setMeta(html: string, key: string, value: string) {
  return html.replace(new RegExp(`(<meta (?:name|property)="${key}" content=")[^"]*(")`), (_, before, after) => before + esc(value) + after);
}

export async function shareMeta(html: string, requestUrl: string, origin: string): Promise<string> {
  const url = new URL(requestUrl, origin);
  const game = playRoute(url.pathname);
  const token = url.searchParams.get('invite');
  // Use the configured origin for self-hosted sites and local development as well.
  if (origin !== PROD_URL) {
    html = html.replace(/<head>[\s\S]*?<\/head>/, head => head.replaceAll(PROD_URL + '/', () => esc(origin) + '/'));
  }
  if (game) {
    const kittens = game === 'kittens-maxx';
    const title = (kittens ? 'Kittens MAXX' : 'Tic-Tac-Toe') + ' · Brainboard';
    const desc = kittens ? 'Vote for kitten faces, catch yarn and draw together on a live Brainboard.'
      : 'Take a seat, play three in a row or cheer from the sidelines on a shared Brainboard.';
    const image = origin + (kittens ? '/meow/cover.png' : '/tictactoe/cover.png');
    return metadata(html, title, desc, origin + '/play/' + game + '/', image, title);
  }
  if (!token || token.length > 200) return html;
  const [hit] = await tokenBoards(token);
  if (!hit) return html;
  const id = hit.boardId;
  const [board, invite, sharing] = await Promise.all([readBoard(id), findInvite(id, token), getSharing(id)]);
  if (!board || !invite) return html;
  const card = boardCard(board.name, sharing, invite);
  const title = `${card.title} · Brainboard`;
  const action = invite.role === 'editor' ? 'edit' : 'view';
  const who = card.name ? `${card.name} invited you` : 'You’re invited';
  const desc = sharing.preview?.description || `${who} to ${action} “${card.title}” on Brainboard.`;
  const link = `${origin}/?invite=${encodeURIComponent(token)}#${id}`;
  const image = `${origin}/api/og/${id}/${imageKey(id, token)}.${revision(card)}.png`;
  const alt = card.name ? `${title}, shared by ${card.name}` : title;
  return metadata(html, title, desc, link, image, alt);
}

function metadata(html: string, title: string, desc: string, link: string, image: string, alt: string) {
  let out = html.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`);
  for (const [key, value] of [
    ['description', desc], ['og:title', title], ['og:description', desc], ['og:url', link],
    ['twitter:title', title], ['twitter:description', desc], ['og:image', image], ['twitter:image', image],
    ['og:image:alt', alt], ['twitter:image:alt', alt], ['referrer', 'no-referrer'], ['robots', 'noindex, nofollow'],
  ]) out = setMeta(out, key, value);
  // Keep the homepage's public software listing off private invitations.
  return out.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '')
    .replace(/<link rel="canonical" href="[^"]*"\s*\/?>/, () => `<link rel="canonical" href="${esc(link)}" />`);
}
