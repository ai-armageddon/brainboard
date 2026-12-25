# Brainboard

A shared whiteboard for sketches, notes, images and flowcharts. Map out an idea, talk it through with teammates, then record a walkthrough for the people who missed it.

[Open Brainboard](https://brainboard.ink/) · [Run locally](#quick-start) · [Watch the demos](#video-guides) · [Connect an AI app](docs/mcp.md) · [Full reference](docs/reference.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/board-dark.png">
  <img src="docs/screenshots/board-light.png" alt="A team plans Northstar magazine on a shared canvas. A decision branches toward Publish or Revise while Leo edits the lead story and Maya selects the cover illustration.">
</picture>

## Quick start

Use **Node.js 22.18 or newer**. If you already have a checkout, run the last two commands from its root.

```sh
git clone https://github.com/ai-armageddon/brainboard.git
cd brainboard
npm ci
npm run dev
```

Open [localhost:5317](http://localhost:5317/) and choose **Quick tour**. The badge beside the zoom controls shows the running version. This guide covers **v0.6.7**. Hosted instances can run a different build.

**Want to experiment without saving?** Open a [scratch board](http://localhost:5317/?scratch). It lives only in that tab. Press `Cmd/Ctrl+S` to keep it before reloading or closing the tab.

## Video guides

Each clip shows a complete action in Brainboard. Select a preview to open the MP4, or read the step-by-step instructions under [Blog and guides → Video guides](http://localhost:5317/blog/#tag-video) on your local server.

| [Share a board for review](public/guides/share-demo.mp4) | [Switch boards and jump back](public/guides/switch-demo.mp4) | [Show a handoff with arrows](public/guides/arrows-demo.mp4) |
| --- | --- | --- |
| [![Share dialog with three ways to join](public/guides/share-demo.webp)](public/guides/share-demo.mp4) | [![Friday edition in the board switcher](public/guides/switch-demo.webp)](public/guides/switch-demo.mp4) | [![Blue connector between a writer and an editor](public/guides/arrows-demo.webp)](public/guides/arrows-demo.mp4) |
| **21 sec** · Choose who can visit and who can edit. | **16 sec** · Check a deadline with `Q`, then return with `Shift+Q`. | **16 sec** · Resize, highlight and reverse a connector. |

Two more short demos show how to [write on a PDF worksheet](public/guides/walk-log-demo.mp4) and [see who edited a note](public/guides/dot-demo.mp4).

## Using the canvas

Try the review loop from the Northstar board at the top of this page.

1. Press `O` and draw a bubble. Type **Pitch** and press `Esc`.
2. With the bubble selected, press `Tab`. Type **First draft** in the connected bubble.
3. Press `Esc`, then `D` and draw a decision. Name it **Ready?** Press `Esc` to finish typing. Use `R` to draw boxes for **Publish** and **Revise**.
4. Press `C` and drag between shapes to connect them. Select an arrow and press `Enter` to label a branch **Yes** or **No**.

| On the canvas | Shortcut |
| --- | --- |
| Select, pan or zoom to fit | `V` · hold `Space` and drag · `Shift+1` |
| Write text, add a sticky note or draw | `T` · `N` · `P` |
| Add an image or PDF | `I` or drag a file onto the board |
| Preview matches on this board | `Cmd/Ctrl+F` |
| Search board titles, contents and tools | `Cmd/Ctrl+K` |
| Switch boards or return to the previous board | `Q` · `Shift+Q` |
| Show all shortcuts | `?` |

Use **Views** to save a place and return to a particular area. Use the camera to capture the screen, an area, a selection or a saved view. Choose **Video** to record as you work. Export a still as PNG, PDF or SVG, or keep an editable board file.

[Canvas controls](docs/reference.md#using-the-canvas) · [Board switching](docs/reference.md#switch-boards) · [Recording and media](docs/reference.md#recording-and-media)

## Collaborate in real time

Open **Share** on a board you own. Invitations start with **Invited account only** and **Can view**. Choose **Can edit** separately if you want the recipient to change the board.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/share-dark.png">
  <img src="docs/screenshots/share.png" width="660" alt="Northstar’s Share panel with Invited account only and Can view selected. Link + PIN and Anyone with the link are also available.">
</picture>

| Who can open the invitation? | What they need |
| --- | --- |
| **Invited account only** | The selected Brainboard account. Confirm the account ID with your reviewer. Email only looks up the account. |
| **Link + PIN** | The invitation link and a six-digit PIN. Copy the PIN when it appears. |
| **Anyone with the link** | A copy of the link, including a forwarded copy. |

Send the invitation yourself. A new invitation leaves earlier links active. Check **People and links** to change permissions or revoke a link. Once everyone joins, use **Follow** to see a teammate’s view, **Present** to lead the group, or **Join voice** to talk while you draw.

[Sharing, public boards and session controls](docs/reference.md#collaborate-in-real-time)

## Use it with AI agents (MCP)

Choose **Connect AI** or open [the local connection page](http://localhost:5317/connect/). Connect a compatible client, select one board and choose **View only**, **Suggest edits** or **Edit directly**. For a first collaboration, try **Suggest edits**.

> Read the launch plan. Propose two sticky notes for questions we should answer before the next review. Leave the original notes in place.

Review the batch in **Connect AI → Recent changes**. You can approve it or reject it while looking at the board.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/agent-review-dark.png">
  <img src="docs/screenshots/agent-review.png" alt="Connect AI is pinned beside a launch plan. Two proposed notes are waiting for the owner to approve or reject.">
</picture>

HTTP connections are scoped to one authorized board. An unrestricted local stdio connection can access every board in its data directory and import local files. Use it only with trusted tools.

[Client setup](docs/mcp.md) · [Permissions](docs/mcp.md#what-the-app-can-do) · [Coding agents](docs/mcp.md#coding-agents) · [One board in a desktop app](docs/mcp.md#one-board-in-a-desktop-app)

## Accounts and saving

Regular boards start autosaving when you add content. Without an account, access is tied to your browser. Create an account with a passkey or email and password to keep access across devices. Brainboard does not send password reset emails.

Owners can restore deleted boards from **Archives** for 30 days. [Saving, recovery and scratch boards](docs/reference.md#accounts-and-saving)

## Vim keys

Press `:` for command completion, `/` to search, or `:fit` to frame the board. Enable directional navigation with `:set vim`. [Vim shortcuts and commands](docs/reference.md#vim-keys)

## Deploy

The Vite client and Node server share one origin. Boards are JSON files in `~/.brainboard` by default. Set `BRAINBOARD_DIR` to choose another directory. Keep this data out of Git and back it up.

| Command | Purpose |
| --- | --- |
| `npm start` | Build and serve locally |
| `npm run share` | Make the server reachable on your local network |
| `npm run build` | Type-check the client and server and build the site |
| `npm run prod` | Serve in hosted mode after setting your own `BRAINBOARD_PUBLIC_URL` |

For a public instance, configure your HTTPS origin and WebSocket proxy first. The production script defaults to `https://brainboard.ink` if you omit the origin.

[Deployment settings](docs/reference.md#deploy) · [Versioning](docs/reference.md#version-numbers) · [How it works](docs/reference.md#how-it-works) · [Development and tests](AGENTS.md)
