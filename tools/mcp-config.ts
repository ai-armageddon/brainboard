// Print a tested local MCP connection for one board. This never edits a client's settings.
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { DATA_DIR, listBoards } from '../server/store.ts';

const clients = ['claude-desktop', 'chatgpt-desktop', 'claude-code'];
const usage = 'Usage: npm run mcp:config -- --board <id> [--client ' + clients.join('|') + '] [--access viewer|editor]';
const { values } = parseArgs({ options: {
  board: { type: 'string' },
  client: { type: 'string', default: 'claude-desktop' },
  access: { type: 'string', default: 'viewer' },
} });

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}
if (!clients.includes(values.client) || !['viewer', 'editor'].includes(values.access)) stop(usage);

const boards = await listBoards();
const board = boards.find(b => b.id === values.board);
if (!board) {
  const list = boards.map(b => `  ${b.id}  ${JSON.stringify(b.name)} · ${b.itemCount} items · updated ${b.updated}`);
  const help = [values.board === undefined ? 'Choose the one board to share.' : 'No board has that exact id.',
    'Boards in ' + DATA_DIR + ':', ...(list.length ? list : ['  None yet.']), '', 'Next, for view only:', '  npm run mcp:config -- --board <id>', 'To allow direct edits:', '  npm run mcp:config -- --board <id> --access editor',
    '', 'Add --client chatgpt-desktop or --client claude-code for those apps.'].join('\n');
  if (values.board !== undefined) stop(help);
  console.log(help);
  process.exit(0);
}

// Desktop apps start outside this folder with a short PATH, where "node" can be missing or too old.
const name = 'brainboard-' + board.id;
const command = process.execPath;
const args = [fileURLToPath(new URL('../server/mcp.ts', import.meta.url))];
const env = { BRAINBOARD_DIR: DATA_DIR, BRAINBOARD_BOARD: board.id, BRAINBOARD_ACCESS: values.access };

const client = new Client({ name: 'brainboard-config', version: '1.0.0' });
let tools: string[];
try {
  await client.connect(new StdioClientTransport({ command, args, env: { ...env, PATH: '/usr/bin:/bin' }, cwd: '/' }));
  tools = (await client.listTools()).tools.map(t => t.name);
} catch (err) {
  stop('The local server did not start with ' + command + ' (' + process.version + '). Use Node 22.18 or newer. ' + (err as Error).message);
} finally { await client.close(); }

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const toml = (value: string) => JSON.stringify(value);
const output: Record<string, () => string[]> = {
  'claude-desktop': () => [
    'In Claude Desktop, open Settings → Desktop app → Extensions → Manage → Local MCP servers → Edit config.',
    'Older versions use Settings → Developer → Edit Config. Merge this entry into mcpServers and keep the others.',
    'Then quit Claude completely and reopen it.', '',
    JSON.stringify({ mcpServers: { [name]: { command, args, env } } }, null, 2),
  ],
  'chatgpt-desktop': () => [
    'In ChatGPT desktop, open Settings → MCP servers → Add server → STDIO and enter these values, or add them to',
    '~/.codex/config.toml, which Codex shares. Then restart the server list.', '',
    `[mcp_servers.${name}]`, 'command = ' + toml(command), `args = [${args.map(toml).join(', ')}]`, '',
    `[mcp_servers.${name}.env]`, ...Object.entries(env).map(([key, value]) => key + ' = ' + toml(value)),
  ],
  'claude-code': () => [
    'Run this in the project where you want to use the board. Remove it with claude mcp remove ' + name + '.', '',
    ['claude mcp add', name, ...Object.entries(env).map(([key, value]) => '--env ' + quote(key + '=' + value)),
      '--', ...[command, ...args].map(quote)].join(' '),
  ],
};
console.log([`${JSON.stringify(board.name)} (${board.id}) · ${values.access === 'viewer' ? 'View only' : 'Edit directly'}`,
  'Started outside this folder with ' + tools.length + ' tools: ' + tools.join(', '), '', ...output[values.client]()].join('\n'));
