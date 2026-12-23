// Production server: the built app (dist/) + API + realtime socket.
//   npm start           → only this computer (http://localhost:5317)
//   npm run share       → also reachable from your local network, for invited guests
//   hosted              → BRAINBOARD_PUBLIC_URL=https://brainboard.ink PORT=8080 node server/main.ts (behind HTTPS)
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleApi, network } from './api.ts';
import { attachRealtime } from './realtime.ts';
import { ownerSecret } from './auth.ts';
import { HOSTED, PUBLIC_URL } from './config.ts';
import { DATA_DIR, gcImages } from './store.ts';
import { shareMeta } from './meta.ts';
import { backfillImages, stopPreviews } from './previews.ts';
import { sendVideo } from './video.ts';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const PORT = Number(process.env.PORT ?? 5317);
const SHARE = process.argv.includes('--share') || process.env.BRAINBOARD_SHARE === '1';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.dmg': 'application/x-apple-diskimage', '.deb': 'application/vnd.debian.binary-package', '.exe': 'application/octet-stream',
  '.mp4': 'video/mp4', '.pdf': 'application/pdf', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

function staticHeaders(file: string) {
  return {
    'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'cache-control': file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  };
}

const server = http.createServer(async (req, res) => {
  if (await handleApi(req, res)) return;
  const url = new URL(req.url ?? '/', 'http://localhost');
  let file = path.normalize(path.join(DIST, decodeURIComponent(url.pathname)));
  if (!file.startsWith(DIST)) { res.writeHead(403).end(); return; }
  try {
    const stat = await fs.stat(file);
    if (stat.isDirectory()) {
      if ((url.pathname === '/blog' || url.pathname.startsWith('/blog/')) && !url.pathname.endsWith('/')) {
        res.writeHead(308, { location: url.pathname + '/' + url.search }).end();
        return;
      }
      file = path.join(file, 'index.html');
    } else if (path.extname(file) === '.mp4') {
      return sendVideo(req, res, file, stat.size, staticHeaders(file));
    }
  } catch {
    if (url.pathname.startsWith('/downloads/')) { res.writeHead(404).end('Download not found'); return; }
    if (url.pathname.startsWith('/blog/')) { res.writeHead(404).end('Blog page not found'); return; }
    file = path.join(DIST, 'index.html');
  }
  try {
    let body: Buffer | string = await fs.readFile(file);
    if (file === path.join(DIST, 'index.html')) {
      body = await shareMeta(body.toString('utf8'), req.url ?? '/', PUBLIC_URL ?? `http://${req.headers.host ?? `localhost:${PORT}`}`);
      if (url.searchParams.has('invite')) res.setHeader('referrer-policy', 'no-referrer');
    }
    const headers = staticHeaders(file);
    if (url.pathname.startsWith('/connect/')) headers['cache-control'] = 'no-store';
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not built yet: run `npm run build` first.');
  }
});

const stopRealtime = attachRealtime(server);
network.lan = SHARE;

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  stopPreviews();
  const closed = new Promise<void>(resolve => server.close(() => resolve()));
  const saved = await stopRealtime();
  await closed;
  process.exit(saved ? 0 : 1);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const HOST = process.env.HOST ?? (HOSTED || SHARE ? '0.0.0.0' : '127.0.0.1');

server.listen(PORT, HOST, () => {
  console.log(`\n  brainboard  →  ${PUBLIC_URL ?? `http://localhost:${PORT}`}`);
  if (HOSTED) console.log(`  listening    →  ${HOST}:${PORT} (serve it over HTTPS at ${PUBLIC_URL})`);
  console.log(`  data         →  ${DATA_DIR}`);
  if (SHARE && !HOSTED) {
    const ips = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal);
    for (const a of ips) console.log(`  network      →  http://${a!.address}:${PORT}   (invite links work here)`);
    console.log(`\n  Owner link for your other devices (keep private):`);
    console.log(`  http://${ips[0]?.address ?? 'localhost'}:${PORT}/?owner=${ownerSecret()}`);
  }
  console.log('');
  void gcImages().then(backfillImages).catch(err => console.error('[brainboard] image maintenance', err));
});
