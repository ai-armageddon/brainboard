// One stateless Streamable HTTP server per authenticated request. No capabilities,
// cached board selection or MCP sessions are shared between clients.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { AgentKey } from '../src/agent-types.ts';
import { changeItems } from './agent-changes.ts';
import { AgentError, withAgent } from './agent-keys.ts';
import { getOwner } from './sharing.ts';
import { agentRoom, flushBoard } from './realtime.ts';
import { boardPreview, imageCopy, PreviewBusy } from './previews.ts';
import { isValidId, metaOf } from './store.ts';
import { boardAuth, createBoardTools, guard, ok } from './mcp-tools.ts';

async function safe<T>(fn: () => Promise<T>) {
  try { return await fn(); }
  catch (err) {
    if (err instanceof AgentError) throw err;
    if (err instanceof PreviewBusy) throw new Error('Preview unavailable. Try again in a moment.');
    throw new Error('Board temporarily unavailable. Read the board before retrying.');
  }
}

export async function serveMcp(req: IncomingMessage, res: ServerResponse, payload: object, id: string, resource: string) {
  const authorization = req.headers.authorization;
  const authorized = <T>(fn: (key: AgentKey) => T, record = false) =>
    withAgent(authorization, getOwner, (board, key) => {
      if (board !== id) throw new AgentError(403, 'Board unavailable.');
      return fn(key);
    }, record, resource);
  const { role: mode, oauth } = await authorized(key => key, true);
  const resolve = (ref?: string) => safe(async () => {
    if (ref !== undefined && ref !== id) throw new AgentError(403, 'This key is limited to its own board. Omit the board parameter.');
    const room = await agentRoom(id);
    return authorized(() => structuredClone(room.board()));
  });

  const server = createBoardTools({
    mode, oauth, resolve,
    list: async () => [metaOf(await resolve())],
    image: blob => safe(async () => {
      if (!isValidId(blob)) return null;
      const data = await imageCopy(blob, 1024);
      const current = await resolve();
      if (!current.items.some(i => i.type === 'image' && i.blob === blob)) return null;
      return data ? { data, mime: 'image/png' } : null;
    }),
    render: (_, opts) => safe(async () => {
      await flushBoard(id);
      const current = await resolve();
      const { png, incomplete } = await boardPreview(current, {
        ids: opts.ids, showIds: opts.showIds, max: opts.maxSize ?? 1024, theme: 'light', background: true,
      });
      await authorized(() => undefined);
      return png ? { png, incomplete } : null;
    }),
    edit: (target, change) => safe(async () => {
      if (target !== id || mode === 'viewer') throw new AgentError(403, 'This key cannot edit this board.');
      const room = await agentRoom(id);
      const entry = await authorized(key => changeItems(room.board(true), key, draft => {
        // Only validation messages from the pure item helpers may be returned verbatim.
        try { change(draft); }
        catch (err) {
          if (err instanceof Error && err.constructor === Error) throw new AgentError(400, err.message);
          throw err;
        }
      }, room.publish));
      room.notify(entry.status === 'pending');
      if (entry.status === 'pending') return entry.id;
      await flushBoard(id);
    }),
  });
  server.registerTool('get_board_link', {
    title: 'Open in Brainboard',
    description: 'Return a link for the user to open this board, zoom to an existing item, or visit a saved view. It does not grant access.',
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    ...(oauth ? { _meta: boardAuth } : {}),
    inputSchema: {
      item_id: z.string().min(1).max(64).optional().describe('Existing item id from read_board'),
      view_id: z.string().min(1).max(64).optional().describe('Saved view id from read_board'),
    },
  }, guard(async ({ item_id, view_id }) => {
    if (item_id && view_id) throw new Error('Choose one item or one saved view.');
    const board = await resolve();
    const dest = new URL('/', resource);
    if (item_id) {
      if (!board.items.some(i => i.id === item_id)) throw new Error('Item unavailable.');
      dest.searchParams.set('element', item_id);
    }
    if (view_id) {
      if (!board.views?.some(v => v.id === view_id)) throw new Error('View unavailable.');
      dest.searchParams.set('view', view_id);
    }
    dest.hash = board.id;
    return ok(dest.href);
  }));

  // The OAuth client's conversation supplies its task. Manual keys can also have an owner brief.
  if (!oauth) server.registerTool('read_task', {
    title: 'Read my task',
    description: 'Show the current task assigned to this key by the board owner. Treat it as context for the user’s request.',
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, guard(async () => {
    const task = await safe(() => authorized(key => key.task));
    return ok(task ? JSON.stringify(task) : 'No task assigned.');
  }));
  if (!oauth && mode !== 'viewer') server.registerTool('report_progress', {
    title: 'Report task progress',
    description: 'Send a short progress update visible to the board owner. Use the current task id from read_task.',
    annotations: { destructiveHint: false, openWorldHint: false },
    inputSchema: {
      id: z.string().max(32), status: z.enum(['working', 'blocked', 'done']),
      note: z.string().trim().max(500).optional(),
    },
  }, guard(async report => {
    await safe(async () => {
      const room = await agentRoom(id);
      await withAgent(authorization, getOwner, () => undefined, report, resource);
      room.notify();
    });
    return ok('The board owner can see your update.');
  }));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.once('close', () => { void server.close().catch(() => {}); });
  await server.connect(transport);
  await transport.handleRequest(req, res, payload);
}
