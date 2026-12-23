// Provider settings URLs never include a board id, invite, token, or board data.
import './connect-clients.css';

const cloud = [
  ['ChatGPT', 'https://chatgpt.com/plugins', 'In Plugins, choose + and Add custom MCP server. Name it Brainboard and enter the server URL above. Choose OAuth with dynamic registration, then create and install the plugin.'],
  ['Claude', 'https://claude.ai/customize/connectors', 'In Connectors, choose Add custom connector. Name it Brainboard, enter the server URL, then choose OAuth with automatic registration. Claude Desktop uses the same connector.'],
  ['Gemini', 'https://gemini.google.com/apps', 'In Connected Apps, find Custom apps. Choose Add a custom app and enter the server URL. Availability depends on your Google account and region.'],
] as const;
const chatgptDesktop = 'In Settings, open MCP servers and choose Add server. Pick Streamable HTTP, name it brainboard-remote and enter the server URL above. Save, restart when asked, then choose Authenticate. Codex on this computer shares this connection.';
const cli = [
  ['Codex', 'codex mcp add brainboard-remote --url ', 'If sign-in doesn’t open, run codex mcp login brainboard-remote.'],
  ['Claude Code', 'claude mcp add --transport http brainboard-remote ', 'In Claude Code, open /mcp and authenticate Brainboard.'],
  ['Gemini CLI', 'gemini mcp add --transport http brainboard-remote ', 'In Gemini CLI, use /mcp auth brainboard-remote to sign in if prompted.'],
] as const;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function link(name: string, url: string) {
  const a = node('a', name + ' ↗');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function copyLine(value: string, label: string) {
  const row = node('div', '');
  row.className = 'connector-copy';
  const code = node('code', value);
  const copy = node('button', 'Copy');
  copy.setAttribute('aria-label', label);
  copy.type = 'button';
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      copy.textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      copy.textContent = 'Select & copy';
    }
    window.setTimeout(() => { copy.textContent = 'Copy'; }, 2200);
  };
  row.append(code, copy);
  return row;
}

export function mountClients(host: HTMLElement, endpoint: string) {
  if (host.dataset.endpoint === endpoint) return;
  host.dataset.endpoint = endpoint;
  host.classList.add('connector-list');
  host.replaceChildren();
  const remote = new URL(endpoint).protocol === 'https:';
  function row(title: string, type: string) {
    const detail = document.createElement('details');
    detail.name = 'brainboard-clients';
    const summary = node('summary', title);
    summary.append(node('span', type));
    detail.append(summary);
    host.append(detail);
    return detail;
  }

  host.append(copyLine(endpoint, 'Copy MCP server URL'));
  if (remote) {
    for (const [name, url, help] of cloud) {
      row(name, name === 'Claude' ? 'Web and desktop' : 'Web').append(node('p', help), link('Open ' + name + ' settings', url));
    }
  } else {
    host.append(node('p', 'This address works on this computer. Web apps and Claude connectors need a public HTTPS server.'));
    // Claude opens connectors from its cloud, even in the desktop app. Its local servers are commands.
    row('Claude Desktop', 'Local command').append(
      node('p', 'Run this in your Brainboard folder. It lists your boards and the next command, which prints the settings to paste into Claude Desktop.'),
      copyLine('npm run mcp:config', 'Copy Claude Desktop setup command'),
      node('p', 'Claude can reach one board, view only unless you allow editing. Edits apply directly, without Suggest edits or Undo in Connect AI.'));
  }
  row('ChatGPT desktop', 'Desktop').append(node('p', chatgptDesktop));
  const cursor = 'cursor://anysphere.cursor-deeplink/mcp/install?name=brainboard-remote&config=' +
    encodeURIComponent(btoa(JSON.stringify({ url: endpoint })));
  row('Cursor', 'Desktop').append(node('p', 'Review the server address in Cursor, then install and sign in.'), link('Install in Cursor', cursor));
  for (const [name, prefix, help] of cli) {
    row(name, 'Terminal').append(copyLine(prefix + endpoint, 'Copy ' + name + ' command'), node('p', help));
  }
  host.append(node('p', 'After you authorize a board, start a conversation in your AI app. Try “Read my Brainboard and turn the notes into a flowchart.”'));
}
