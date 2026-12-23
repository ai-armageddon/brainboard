import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { limited } from './accounts.ts';
import { clientIp, isCrossSite, isLocalRequest, ownsKey, type Principal } from './auth.ts';
import { AgentError, createKey, manageKeys, updateKey, withAgent } from './agent-keys.ts';
import { forgetChanges, recentChanges, reviewChange } from './agent-changes.ts';
import { PUBLIC_URL } from './config.ts';
import { agentRoom, flushBoard, keepBoard } from './realtime.ts';
import { getOwner } from './sharing.ts';
import { requireSiteAction, SiteControlError } from './site-controls.ts';
import { NotFoundError } from './store.ts';

export function trustedAgentOrigin(req: IncomingMessage, checkOrigin = true) {
  if (!PUBLIC_URL && !isLocalRequest(req)) return null;
  const url = new URL(PUBLIC_URL ?? 'http://' + req.headers.host);
  if (url.host !== req.headers.host || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  // The MCP SDK allows these two plain-HTTP issuers for local development.
  const loopback = ['localhost', '127.0.0.1'].includes(url.hostname) &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') &&
    !req.headers['x-forwarded-for'] && !req.headers.forwarded && !req.headers['x-real-ip'];
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
  if (checkOrigin && (isCrossSite(req) || (req.headers.origin !== undefined && req.headers.origin !== url.origin))) {
    throw new AgentError(403, 'Untrusted origin.');
  }
  return url.origin;
}

export function mcpEndpoint(req: IncomingMessage) {
  const origin = trustedAgentOrigin(req);
  return origin && process.env.BRAINBOARD_MCP !== '0' ? origin + '/mcp' : null;
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

function failure(res: ServerResponse, error: unknown) {
  if (res.headersSent) return res.end();
  if (error instanceof AgentError || error instanceof SiteControlError) {
    if (error.status === 401 && !res.hasHeader('www-authenticate')) res.setHeader('www-authenticate', 'Bearer realm="Brainboard"');
    return json(res, error.status, { error: error.message });
  }
  if (error instanceof NotFoundError) return json(res, 404, { error: 'Board unavailable.' });
  // Credentials, client input and file paths must never appear in logs or responses.
  return json(res, 500, { error: 'Agent access temporarily unavailable.' });
}

async function body(req: IncomingMessage, max: number) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new AgentError(415, 'Send application/json.');
  }
  const large = new AgentError(413, 'Request too large.');
  if (Number(req.headers['content-length']) > max) { req.resume(); throw large; }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > max) { req.resume(); throw large; }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; }
  catch { throw new AgentError(400, 'Invalid JSON.'); }
}

const create = z.strictObject({
  name: z.string().trim().min(1).max(40).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  role: z.enum(['viewer', 'suggest', 'editor']).default('viewer'),
  days: z.union([z.literal(1), z.literal(7), z.literal(30)]).default(7),
});
const review = z.strictObject({ action: z.enum(['approve', 'reject', 'undo']) });
const task = z.strictObject({ text: z.string().trim().max(1200), previous: z.string().max(32).nullable() });

export { json as sendAgentJson, failure as agentFailure, body as readAgentBody };

/** Cookie-authenticated owner routes. The outer API already checked ownership and CSRF.
 * Check ownership again under the write lock, after any asynchronous body reads. */
export async function agentSettings(req: IncomingMessage, res: ServerResponse, p: Principal, board: string, rest: string[]) {
  try {
    const url = mcpEndpoint(req);
    const owner = async () => {
      const value = await getOwner(board);
      if (!ownsKey(p, value)) throw new AgentError(403, 'Only the board owner can do that.');
      return value;
    };
    if (req.method === 'GET' && !rest.length) {
      return json(res, 200, await manageKeys(board, owner, keys => ({ endpoint: url, keys, changes: recentChanges(board) })));
    }
    if (req.method === 'POST' && !rest.length) {
      if (!url) throw new AgentError(403, 'Connect from localhost or the configured HTTPS site to create an agent key.');
      if (limited('agent-keys:' + clientIp(req), 40)) throw new AgentError(429, 'Too many keys. Try again later.');
      const input = create.safeParse(await body(req, 2048));
      if (!input.success) throw new AgentError(400, 'Check the agent name, permission and expiration.');
      await requireSiteAction('invites');
      await keepBoard(board);
      const { name, role, days } = input.data;
      const room = await agentRoom(board);
      const issued = await createKey(board, owner, { name, role }, days);
      room.notify();
      return json(res, 201, issued);
    }
    if (req.method === 'DELETE' && rest.length === 1) {
      const room = await agentRoom(board);
      await updateKey(board, owner, rest[0], 'revoke');
      forgetChanges(board, rest[0]);
      room.notify();
      return json(res, 200, { ok: true });
    }
    if (req.method === 'PUT' && rest.length === 2 && rest[1] === 'task') {
      const input = task.safeParse(await body(req, 8192));
      if (!input.success) throw new AgentError(400, 'Enter a task of up to 1,200 characters.');
      await updateKey(board, owner, rest[0], input.data);
      (await agentRoom(board)).notify();
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && rest.length === 2 && rest[0] === 'changes') {
      const input = review.safeParse(await body(req, 1024));
      if (!input.success) throw new AgentError(400, 'Choose approve, reject or undo.');
      const { action } = input.data;
      const room = await agentRoom(board);
      await manageKeys(board, owner, keys => reviewChange(room.board(action === 'approve'), keys, rest[1], action, room.publish));
      room.notify();
      if (action !== 'reject') await flushBoard(board);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'Unknown agent action.' });
  } catch (error) {
    failure(res, error);
  }
}

/** Bearer-only transport. Never resolve an owner cookie, invite or URL token here. */
export async function handleMcp(req: IncomingMessage, res: ServerResponse) {
  try {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    const resource = mcpEndpoint(req);
    if (!resource) throw new AgentError(403, 'MCP is unavailable at this address.');
    // Retired /mcp/<key> and /mcp/connect links must never load the app shell.
    if (req.url?.startsWith('/mcp/')) throw new AgentError(410, 'Use /mcp and authorize the connection in Brainboard.');
    if (req.url !== '/mcp') throw new AgentError(400, 'Use /mcp without query parameters.');
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST');
      throw new AgentError(405, 'Use POST.');
    }
    if (limited('mcp-ip:' + clientIp(req), 600, 60_000)) throw new AgentError(429, 'Too many requests.');
    const authorization = req.headers.authorization;
    const grant = await withAgent(authorization, getOwner, (board, key) => ({ board, key }), false, resource);
    if (limited('mcp-key:' + grant.key.id, 120, 60_000)) throw new AgentError(429, 'Too many requests for this key.');
    const payload = await body(req, 256 * 1024);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new AgentError(400, 'Send a single MCP message.');
    const { serveMcp } = await import('./mcp-http.ts');
    await serveMcp(req, res, payload, grant.board, resource);
  } catch (error) {
    if (error instanceof AgentError && error.status === 401 && !res.headersSent) {
      const { mcpChallenge } = await import('./connector-auth.ts');
      res.setHeader('www-authenticate', mcpChallenge(trustedAgentOrigin(req)!));
    }
    failure(res, error);
  }
}
