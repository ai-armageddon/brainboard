import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { handleApi } from './server/api.ts';
import { attachRealtime } from './server/realtime.ts';
import { gcImages } from './server/store.ts';
import { shareMeta } from './server/meta.ts';
import { PUBLIC_URL } from './server/config.ts';
import { packages } from './package-lock.json';

const blogPages = {
  blog: 'blog/index.html',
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
      handleApi(req, res).then((handled) => { if (!handled) next(); }, () => next());
    });
  };
  return {
    name: 'brainboard-server', configureServer: mount, configurePreviewServer: mount,
    // Same link previews for invite links as the production server gives.
    transformIndexHtml: {
      order: 'post',
      handler: (html, ctx) => ctx.originalUrl?.includes('invite=')
        ? shareMeta(html, ctx.originalUrl, PUBLIC_URL ?? `http://localhost:${ctx.server?.config.server.port ?? 5317}`)
        : html,
    },
  };
}

export default defineConfig({
  // Only ship the two pinned dependency records needed by the downloadable browser helper.
  define: {
    __BROWSER_DEPS__: JSON.stringify({
      'playwright-core': packages['node_modules/playwright-core'], ws: packages['node_modules/ws'],
    }),
  },
  plugins: [brainboardServer(), viteStaticCopy({
    targets: ['cmaps', 'standard_fonts', 'iccs', 'wasm'].map(dir => ({
      src: `node_modules/pdfjs-dist/${dir}`, dest: 'pdfjs',
    })),
  })],
  build: {
    rollupOptions: {
      input: { board: 'index.html', imageSearch: 'image-search.html', changelog: 'changelog/index.html', ...blogPages },
    },
  },
  server: { port: 5317, host: '127.0.0.1' },
  preview: { port: 5317, host: 'localhost' },
});
