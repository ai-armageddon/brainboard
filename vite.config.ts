import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { handleApi } from './server/api.ts';
import { attachRealtime } from './server/realtime.ts';
import { gcImages } from './server/store.ts';
import { shareMeta } from './server/meta.ts';
import { PUBLIC_URL } from './server/config.ts';
import { currentVersion } from './server/version.ts';

const blogPages = {
  blog: 'blog/index.html',
  shareGuide: 'blog/share-a-board/index.html',
  switchGuide: 'blog/switch-boards/index.html',
  arrowsGuide: 'blog/style-connectors/index.html',
  agentGuide: 'blog/mcp-and-agents-md/index.html',
  flowchartGuide: 'blog/connected-flowcharts/index.html',
  searchGuide: 'blog/find-a-board/index.html',
  recordingGuide: 'blog/record-a-walkthrough/index.html',
  worksheetGuide: 'blog/mark-up-a-worksheet/index.html',
  contributorGuide: 'blog/choose-contributor-dots/index.html',
};
const blogRoutes = new Set(Object.values(blogPages).map(page => '/' + page.replace('/index.html', '')));

/** Serve the board API + realtime socket from the same origin as the app (dev and preview). */
function brainboardServer(): Plugin {
  const mount = (server: ViteDevServer | PreviewServer) => {
    void gcImages();
    if (server.httpServer) attachRealtime(server.httpServer as import("node:http").Server);
    server.middlewares.use((req, res, next) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (blogRoutes.has(url.pathname)) {
        res.writeHead(308, { location: url.pathname + '/' + url.search }).end();
        return;
      }
      handleApi(req, res).then(async handled => {
        if (handled) return;
        if (!['/', '/index.html'].includes(url.pathname) || !['HEAD', 'GET'].includes(req.method ?? '')) return next();
        // Vite preview serves the built HTML without running transformIndexHtml.
        const dev = 'transformIndexHtml' in server;
        const path = resolve(server.config.root, dev ? '.' : server.config.build.outDir, 'index.html');
        const html = await readFile(path, 'utf8');
        const page = dev ? await server.transformIndexHtml('/index.html', html) : html;
        const origin = PUBLIC_URL ?? `${server.config.server.https ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`;
        const body = await shareMeta(page, req.url ?? '/', origin);
        if (url.searchParams.has('invite')) res.setHeader('referrer-policy', 'no-referrer');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
        res.end(body);
      }).catch(next);
    });
  };
  return {
    name: 'brainboard-server', configureServer: mount, configurePreviewServer: mount,
  };
}

export default defineConfig({
  define: { 'import.meta.env.BRAINBOARD_VERSION': JSON.stringify(currentVersion()) },
  plugins: [brainboardServer(), viteStaticCopy({
    targets: ['cmaps', 'standard_fonts', 'iccs', 'wasm'].map(dir => ({
      src: `node_modules/pdfjs-dist/${dir}`, dest: 'pdfjs',
    })),
  })],
  build: {
    rollupOptions: {
      input: { board: 'index.html', connect: 'connect/index.html', browser: 'browser/index.html', imageSearch: 'image-search.html', changelog: 'changelog/index.html', ...blogPages },
    },
  },
  server: { port: 5317, host: '127.0.0.1' },
  preview: { port: 5317, host: 'localhost' },
});
