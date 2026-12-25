# Connect Brainboard to your AI app

Use your own AI app for the conversation. Brainboard supplies the canvas, tools and permissions through the [Model Context Protocol](https://modelcontextprotocol.io/docs/getting-started/intro). No model API key is required.

## Connect once

1. Open **Connect AI** from the board menu, or visit `/connect/` on a server running this version. Use the server address shown there. For example, a deployment on `https://boards.example.com` uses `https://boards.example.com/mcp`.
2. Add Brainboard as a custom MCP server in your app. Choose **OAuth** and **automatic client registration** if asked. Your app opens a Brainboard authorization page.
3. Check the return address. Choose one board you own, or create a new board. If a board is missing, use the browser you created it in or sign in to the account that owns it and refresh the list. Select **View only**, **Suggest edits** or **Edit directly**, then **Connect board**.
4. In your AI app, enable Brainboard for the conversation. Ask “What’s on my Brainboard?” or “Turn these notes into a flowchart with a branch for revisions.” For a shortcut back, ask “Give me a link to the review step.”

A public HTTPS server is required for cloud apps. Claude connectors count as cloud apps, even in Claude Desktop. Localhost works with clients that connect from the same computer, including Claude Code, ChatGPT desktop, Codex and Cursor. See [Desktop apps](#desktop-apps). Custom connections depend on the provider, account and workspace policy. These are setup instructions for a custom MCP server. Directory listing and provider approval are separate.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/connect-ai-dark.png">
  <img src="screenshots/connect-ai.png" width="480" alt="Brainboard consent screen with Northstar selected, Suggest edits permission and the Connect board button.">
</picture>

### Chat apps

| App | Where to connect |
|---|---|
| [ChatGPT](https://chatgpt.com/plugins) | Open **Plugins → + → Add custom MCP server**. Enter the name, description and MCP URL. Select OAuth, create the plugin and install it. [OpenAI setup](https://developers.openai.com/plugins/deploy/connect-chatgpt) |
| [Claude](https://claude.ai/customize/connectors) | In **Connectors**, add a custom connector. Enter the name and MCP URL, then select OAuth with automatic registration. [Claude setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |
| [Gemini](https://gemini.google.com/apps) | On the web, open **Connected Apps → Custom apps → Add a custom app**. Enter the MCP URL and authorize Brainboard. Use **@Brainboard** in a chat. [Availability and setup](https://support.google.com/gemini/answer/17209137?hl=en) |

### Desktop apps

| App | Public HTTPS server | Brainboard on this computer |
|---|---|---|
| Claude Desktop | Use the [Claude connector](#chat-apps). Anthropic's cloud opens the URL, [not your computer](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp). | Localhost URLs don't work. Use a [local command for one board](#one-board-in-a-desktop-app). |
| ChatGPT desktop | **Settings → MCP servers → Add server → Streamable HTTP**. Enter the MCP URL, save, restart when asked and select **Authenticate**. | The same steps work with `http://localhost:5317/mcp`. You can also use a local command. |

ChatGPT desktop, Codex CLI and its IDE extension [share `~/.codex/config.toml`](https://learn.chatgpt.com/docs/extend/mcp?surface=cli). Adding Brainboard to one adds it to all three. OpenAI documents this for Codex work in the app. ChatGPT on the web doesn't read that file.

### Coding agents

The connection page generates commands for this server and an [install link for Cursor](https://cursor.com/docs/context/mcp/install-links). Here are the equivalent commands for a local server. Run only the one for your app, from the directory where you want to use it.

```sh
codex mcp add brainboard-remote --url http://localhost:5317/mcp
claude mcp add --transport http brainboard-remote http://localhost:5317/mcp
gemini mcp add --transport http brainboard-remote http://localhost:5317/mcp
```

If sign-in doesn’t start, run `codex mcp login brainboard-remote`, open `/mcp` in Claude Code, or use `/mcp auth brainboard-remote` in Gemini CLI. Check the [Codex](https://developers.openai.com/codex/mcp/), [Claude Code](https://code.claude.com/docs/en/mcp) and [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) guides for client settings.

## What the app can do

| Permission | Tools |
|---|---|
| View only (default) | `list_boards` returns the authorized board. `read_board` includes item IDs, positions, text and saved views. `render_board` and `view_image` provide images. `get_board_link` returns a private link to the board, an item or a saved view. |
| Suggest edits | Adds `add_items`, `update_items` and `delete_items` as proposals. Review them in **Connect AI → Recent changes**. |
| Edit directly | The same editing tools apply changes immediately. Everyone on the board sees accepted changes. |

A connection can read the entire selected board, including images. Links returned by `get_board_link` contain no credentials and require the recipient's own access. The server also provides the `brainboard://guide` resource for building diagrams and navigating. It excludes other boards, sharing controls, arbitrary file imports, downloads and board administration from HTTP tools.

Select **Pin to side** to watch changes while using the canvas. Reviews last up to 15 minutes and undo lasts up to 30 minutes. Brainboard checks for conflicting edits and preserves unrelated work. Up to 20 recent batches, including at most 10 pending proposals, are kept in memory on each board. A restart clears that history. Applied items remain saved. **Share → Pause editing** stops agent edits and approvals.

To disconnect, choose **Revoke** under **Connect AI → Active connections**. This also discards pending proposals. Archiving the board or changing its owner clears access. If you move an anonymous board to a signed-in account, reconnect it.

### Other clients

For a client that requires a fixed bearer token, expand **Advanced · Create a manual key** and choose a lifetime of 24 hours, 7 days or 30 days. Store the one-time key in the client's secret store and send it only in the Authorization header. Never put credentials in URLs, chat, board items or Git. Manual keys retain the optional `read_task` and `report_progress` tools for existing integrations. Previously retired URL credentials remain disabled.

## Local files over stdio

In a trusted checkout, install Node 22.18 or newer and run `npm ci`. Codex uses `.codex/config.toml`, and Claude Code can use `.mcp.json`. Other clients can launch `node /absolute/path/to/brainboard/server/mcp.ts`. Check `codex mcp get brainboard` in a fresh session. See [AGENTS.md](../AGENTS.md).

### One board in a desktop app

Claude Desktop runs local MCP servers as commands. Print a tested entry from your Brainboard folder. The command never edits your app's settings.

```sh
npm run mcp:config                                        # list boards and their ids
npm run mcp:config -- --board <id>                        # view only, for Claude Desktop
npm run mcp:config -- --board <id> --access editor
npm run mcp:config -- --board <id> --client chatgpt-desktop
npm run mcp:config -- --board <id> --client claude-code
```

1. To try it without your own boards, start a separate directory with `BRAINBOARD_DIR="$HOME/brainboard-trial" npm run dev -- --port 5320`. Create a board there, then put the same `BRAINBOARD_DIR` in front of `npm run mcp:config`.
2. In Claude Desktop, open **Settings → Desktop app → Extensions → Manage → Local MCP servers → Edit config**. Older versions use **Settings → Developer → Edit Config**. On a Mac, the file is `~/Library/Application Support/Claude/claude_desktop_config.json`.
3. Merge the printed entry into `mcpServers` and keep any other servers. Quit Claude with **⌘Q**, then reopen it.
4. Ask “What’s on my Brainboard?” Approve the tool if Claude asks. If Brainboard is missing, check `~/Library/Logs/Claude/mcp.log` and `mcp-server-brainboard-<id>.log`.

The entry uses the full path to the Node version that ran the command, because desktop apps can find an older `node` or none. Print it again after you move this folder or change Node versions.

`BRAINBOARD_BOARD` limits the connection to one board. `BRAINBOARD_ACCESS` is `viewer` by default, or `editor`. The server won't start if either value is invalid. Importing files and creating or renaming boards are unavailable. Edits apply directly and appear live, without **Suggest edits**, **Recent changes** or **Revoke**. To disconnect, remove the entry and restart the app. These settings limit Brainboard's tools. The process itself still runs as you.

### All boards

Without `BRAINBOARD_BOARD`, the local process has access to all boards in `BRAINBOARD_DIR` (default `~/.brainboard`) and can import local files. Keep it away from hosted data. Use a profile without that local connection to restrict a client to a single authorized board. Edits must name their board. Local file edits stay outside the app's undo history.

## Deployment

Set `BRAINBOARD_PUBLIC_URL` to the canonical HTTPS origin. Run a single server per data directory. Preserve the Host and Authorization headers through the proxy. Forward `/mcp`, `/connect/`, `/api/connector/*`, `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/register`, `/authorize`, `/token`, and `/revoke`. Exclude authorization headers, query strings, cookies and token bodies from request logs.

The [OAuth flow](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) uses PKCE with S256, dynamic client registration and one-board access. Access tokens expire within one hour. Refresh tokens rotate, with a 30-day maximum grant lifetime and a 2,048-rotation cap. Refresh reuse revokes the connection. Client registrations are bound to the issuer and expire after 180 days. Protect the data directory and backups, including `agent-keys/` and `accounts/mcp-clients.sqlite`.

Set `BRAINBOARD_MCP=0` and restart to disable remote connections. Owners can still revoke existing access. Pausing invitations also pauses new connections. Run `npm run build`, `npm run test:mcp` and `npm run test:mcp-ui` before rollout. The Chrome tests use disposable data and local callbacks. They do not sign in to external services.
