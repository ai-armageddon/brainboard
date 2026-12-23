#!/usr/bin/env node
// brainboard MCP server (stdio). Lets AI agents read, see and edit your boards.
// Edits land in ~/.brainboard and show up live in any open brainboard tab.
// Set BRAINBOARD_BOARD to share one board, read-only unless BRAINBOARD_ACCESS=editor.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  createBoard, imageSize, listBoards, metaOf, mimeForExt, mustReadBoard, putImage, renameBoard, resolveBoard, sniffMime, updateBoard, newId,
} from './store.ts';
import { addItems, type AddSpec } from './agent.ts';
import { createBoardTools, guard, itemSpec, ok } from './mcp-tools.ts';
import { imageForModel, renderBoard } from './render.ts';
import type { ImageItem } from '../src/types.ts';

function editItems(id: string, change: Parameters<typeof updateBoard>[1]) {
  return updateBoard(id, change, { name: 'AI agent', color: '#657690' });
}

/** Stop on a partial setting so a typo can never widen access to every board. */
async function singleBoard() {
  const { BRAINBOARD_BOARD: id, BRAINBOARD_ACCESS: mode = 'viewer' } = process.env;
  if (id === undefined) {
    if (process.env.BRAINBOARD_ACCESS !== undefined) throw new Error('Set BRAINBOARD_BOARD to a board id to use BRAINBOARD_ACCESS.');
    return null;
  }
  if (mode !== 'viewer' && mode !== 'editor') throw new Error('Set BRAINBOARD_ACCESS to viewer or editor.');
  await mustReadBoard(id);
  const resolve = async (ref?: string) => {
    if (ref !== undefined && ref !== id) throw new Error('This connection is limited to its own board. Omit the board parameter.');
    return mustReadBoard(id);
  };
  return createBoardTools({
    mode, stdio: true, resolve, image: imageForModel,
    list: async () => [metaOf(await resolve())],
    render: (board, opts) => renderBoard(board, { ...opts, maxSize: opts.maxSize ?? 1024 }),
    edit: async (_, change) => { await editItems(id, change); },
  });
}

const scoped = await singleBoard().catch((err: Error) => {
  console.error('brainboard: ' + err.message);
  process.exit(1);
});
const server = scoped ?? createBoardTools({
  mode: 'local', list: listBoards, resolve: resolveBoard, render: renderBoard, image: imageForModel,
  edit: async (id, change) => { await editItems(id, change); },
});

// Importing files, downloading and managing boards need the whole directory.
if (!scoped) {
  server.registerTool('add_image', {
    title: 'Add image',
    description: 'Put an image on a board from a local file path, a URL, or base64 data.',
    inputSchema: {
      board: z.string().min(1).describe('Board id from list_boards'),
      path: z.string().optional().describe('Local file path (~ allowed)'),
      url: z.string().optional().describe('http(s) URL to download'),
      data_base64: z.string().optional(),
      mime_type: z.string().optional().describe('For data_base64, e.g. image/png'),
      x: z.number().optional(), y: z.number().optional(),
      width: z.number().optional().describe('Display width on the canvas (default: up to 520)'),
      near: z.string().optional().describe('Place next to this item id instead of beside existing content'),
    },
  }, guard(async (a) => {
    let buf: Buffer;
    let mime: string | null = null;
    if (a.path) {
      const p = path.resolve(a.path.replace(/^~(?=$|\/)/, os.homedir()));
      buf = await fs.readFile(p);
      mime = mimeForExt(path.extname(p));
    } else if (a.url) {
      const res = await fetch(a.url);
      if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
      buf = Buffer.from(await res.arrayBuffer());
      mime = res.headers.get('content-type')?.split(';')[0] ?? null;
    } else if (a.data_base64) {
      buf = Buffer.from(a.data_base64, 'base64');
      mime = a.mime_type ?? null;
    } else throw new Error('Give one of path, url or data_base64.');
    mime = sniffMime(buf) ?? mime;
    if (!mime) throw new Error('That does not look like an image.');
    const blob = await putImage(buf, mime);
    const dims = imageSize(buf) ?? { w: 800, h: 600 };
    const w = a.width ?? Math.min(520, dims.w);
    const h = (w * dims.h) / dims.w;

    const target = await resolveBoard(a.board);
    let summary = '';
    await editItems(target.id, (b) => {
      // Reuse the auto-layout by placing a stand-in note of the same size, then swapping in the image.
      const hasPos = typeof a.x === 'number' && typeof a.y === 'number';
      const [placed] = addItems(b, [{ type: 'note', text: '', w, h, x: a.x, y: a.y, near: hasPos ? undefined : a.near }]);
      const i = b.items.findIndex((it) => it.id === placed.id);
      const stub = b.items[i];
      const img: ImageItem = { id: newId(), type: 'image', blob, x: stub.type === 'edge' ? 0 : stub.x, y: stub.type === 'edge' ? 0 : stub.y, w, h };
      b.items[i] = img;
      summary = `[${img.id}] image ${Math.round(w)}×${Math.round(h)} at (${Math.round(img.x)}, ${Math.round(img.y)})`;
    });
    return ok(`Added to "${target.name}": ${summary}`);
  }));

  server.registerTool('create_board', {
    title: 'Create board',
    description: 'Create a new board, optionally filled with items in the same format as add_items.',
    inputSchema: {
      name: z.string(),
      items: z.array(itemSpec(false)).optional(),
      direction: z.enum(['right', 'down']).optional(),
    },
  }, guard(async ({ name, items, direction }) => {
    const b = await createBoard(name);
    let added: ReturnType<typeof addItems> = [];
    if (items?.length) await editItems(b.id, (bb) => { added = addItems(bb, items as AddSpec[], direction); });
    return ok(`Created "${b.name}" (id ${b.id})${added.length ? ` with ${added.length} items:\n${added.map((x) => `- ${x.ref ? `${x.ref} → ` : ''}[${x.id}] ${x.summary}`).join('\n')}` : '.'}\nIt is open at http://localhost:5317/#${b.id} while the app is running.`);
  }));

  server.registerTool('rename_board', {
    title: 'Rename board',
    description: 'Rename a board.',
    inputSchema: { board: z.string().describe('Board id or current name'), name: z.string() },
  }, guard(async ({ board, name }) => {
    const b = await resolveBoard(board);
    const m = await renameBoard(b.id, name);
    return ok(`Renamed "${b.name}" to "${m.name}".`);
  }));
}

await server.connect(new StdioServerTransport());
console.error('brainboard MCP server ready' + (scoped ? ' (one board)' : ''));
