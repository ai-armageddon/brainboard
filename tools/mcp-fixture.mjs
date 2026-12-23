// Every test has an isolated board directory and an actual HTTP listener.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import WebSocket from 'ws';

export const root = join(import.meta.dirname, '..');
export const newClient = () => new Client({ name: 'brainboard-test', version: '1.0.0' });
export const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
export async function success(client, name, args) {
  const result = await call(client, name, args);
  assert.ok(!result.isError, name + ' failed. ' + result.content[0]?.text);
  return result.content[0];
}
export const read = async (client, board) => JSON.parse((await success(client, 'read_board', { board, format: 'json' })).text);
export const note = (id, text) => ({ id, type: 'note', text, x: 0, y: 0, w: 200, h: 200, color: 'yellow', fs: 16 });

export async function fixture(t, opts = {}) {
  const host = '127.0.0.1';
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://' + host + ':' + port;
  const dir = await mkdtemp(join(tmpdir(), 'brainboard-agent-'));
  let proc, logs = '';
  const clients = [], sockets = [];
  async function stop() {
    for (const client of clients.splice(0)) await client.close();
    for (const ws of sockets.splice(0)) ws.terminate();
    if (proc?.exitCode === null && proc.signalCode === null) {
      const stopped = once(proc, 'exit');
      proc.kill();
      await stopped;
    }
  }
  async function start(extra = {}) {
    proc = spawn(process.execPath, opts.vite
      ? ['node_modules/vite/bin/vite.js', '--host', host, '--port', String(port), '--strictPort']
      : ['server/main.ts'], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env, HOST: host, PORT: String(port), BRAINBOARD_DIR: dir, BRAINBOARD_SHARE: '0',
        BRAINBOARD_PUBLIC_URL: opts.local ? '' : origin, BRAINBOARD_ICE_SERVERS: '[]', BRAINBOARD_MCP: '1', ...extra,
      },
    });
    proc.stderr.on('data', bytes => { logs += bytes; });
    proc.stdout.on('data', bytes => { logs += bytes; });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Server start timed out')), 15000);
      proc.once('exit', () => { clearTimeout(timer); reject(new Error('Server exited during startup')); });
      proc.stdout.on('data', bytes => {
        if (bytes.toString().includes('brainboard  →') || bytes.toString().includes('Local:')) { clearTimeout(timer); resolve(); }
      });
    });
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  await start();
  const request = (cookie, path, method = 'GET', body, headers = {}) => fetch(origin + '/api/' + path, {
    method, headers: { cookie, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  async function api(...args) {
    const res = await request(...args);
    assert.ok(res.ok, 'Owner API returned ' + res.status);
    return res.json();
  }
  const session = async () => (await request('', 'session')).headers.get('set-cookie').split(';')[0];
  const owner = await session(), guest = await session();
  const create = (name, items = []) => api(owner, 'boards', 'POST', { name, items });
  const grant = (board, role, name = 'Codex') => api(owner, 'boards/' + board + '/agents', 'POST', { name, role });
  const info = board => api(owner, 'boards/' + board + '/agents');
  async function connect(token) {
    const client = newClient();
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }));
    return client;
  }
  const rpc = (token, options = {}) => fetch(origin + '/mcp' + (options.query ?? ''), {
    method: 'POST', headers: {
      accept: 'application/json, text/event-stream', 'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}), ...options.headers,
    },
    body: options.body ?? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  async function joinBoard(board, cookie = owner, invite = '') {
    const query = new URLSearchParams({ board, name: 'Tester', invite });
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws?' + query, { origin, headers: { cookie } });
    sockets.push(ws);
    const messages = [];
    ws.on('message', bytes => messages.push(JSON.parse(String(bytes))));
    await once(ws, 'message');
    assert.equal(messages[0].t, 'welcome');
    return { ws, messages, send: value => ws.send(JSON.stringify(value)) };
  }
  return { dir, origin, owner, guest, request, api, create, grant, info, rpc, connect, joinBoard,
    logs: () => logs, restart: async extra => { await stop(); await start(extra); } };
}
