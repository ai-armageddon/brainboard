# brainboard

[![Start anywhere on Brainboard. An infinite whiteboard for thinking together.](public/og.png)](https://brainboard.ink)

A minimal, near-infinite whiteboard for notes, images, sketches and flow charts. Invite people to edit with you in real time, drive it from the keyboard with vim keys, and let AI agents read and edit your boards over MCP.

Live at **[brainboard.ink](https://brainboard.ink)**, or run your own: boards are plain JSON files on the server's disk.

For hands-on demos, open **Blog and guides** in the board menu or visit `/blog/`. Try the three agent permissions in **How MCP and AGENTS.md work in Brainboard**. The other guides cover PDF markup, contributor dots, flowcharts, board search, and recording. Open **What’s new** to watch the PDF worksheet and contributor dot demos.

## Features

- **Infinite canvas.** Pan and zoom freely. Paste or drop images, write sticky notes and text, and sketch with a pen.
- **Flow charts.** Bubbles, boxes, pills and decisions with curved, labelled connectors. Press `Tab` to grow the next step.
- **Live collaboration.** Invite links that can edit or only view. Everyone's cursor, selection, typing and pen strokes show up live. Talk over built-in voice chat, follow someone, or present to the room.
- **Board search.** Open a recent board from its preview, or search by a phrase from a note. The same search finds tools and menu actions.
- **Vim keys.** A `:` command line with completion, `/` search, find and replace, and an optional vim mode with directional navigation.
- **AI agents.** Keep chatting in ChatGPT, Claude, Gemini or a coding agent. Connect one board over MCP and choose whether the agent can read, suggest edits or edit directly. [Connect your app](docs/mcp.md).
- **No sign-up wall.** Start drawing straight away. Create an account (with a passkey, or email and password) when you want to keep your boards and open them anywhere.
- **Screenshots.** A camera mode frames the whole screen, an area you drag, your selection or a saved view, with a shutter, a flash and an optional gradient frame. Screenshots save to **Media** by default. Choose **Don’t save** in the preview to skip that upload, **Save locally** to download, or **Copy** for the clipboard.
- **Recordings.** Switch the camera to **Video** and the same frame records the board while you work: the whole screen or just an area, on a gradient backdrop if you like, with tab audio, microphone audio, or both. Recordings save to **Media** by default. The finished preview also offers **Don’t save** and **Save locally**.
- **Export anywhere.** PNG, PDF, SVG, a Markdown outline, or a full brainboard file, saved wherever you choose.
- **Yours.** Self-host it in one command. Light and dark themes and per-user undo.

![A brainboard with a flow chart, notes, images and two collaborators](docs/screenshots/board-dark.png)

## Quick start

Requires Node 22.18 or newer. The server runs its TypeScript directly, with no build step for the backend.

```sh
git clone https://github.com/ai-armageddon/brainboard.git
cd brainboard
npm install
npm run dev
```

Open http://localhost:5317. Choose **Quick tour** on the blank board or in the board menu for a walkthrough of the basics. Choose **Tour what’s new** in the menu or release notes for an animated walkthrough of the latest tools. Pause it, step through with the arrow keys, or press Escape to return to the board.

For a throwaway canvas, choose **New scratch board** in the board menu or **Scratch board** in All boards. You can also visit `/?scratch` directly. Your work lives in that tab, including pictures and imported PDF pages. Closing or reloading the tab clears it. Choose **Save board** or press `⌘S` (`Ctrl+S` on Windows/Linux) to name it and start autosaving as a regular board. Sharing, screenshots and exports require saving first.

Opening Brainboard or choosing **New board** starts an unsaved draft. Adding content starts autosave. If you leave an automatically created board empty, it disappears from your board list and search when the last person leaves. Brainboard keeps the empty session for five minutes in case you reconnect, then removes it without adding it to Archives.

To keep a blank board, name it or press `⌘S` (`Ctrl+S` on Windows/Linux). Imported boards, saved scratch boards, saved views and boards with sharing links also stay available when empty.

A board's link opens it directly. **All boards** (`⌥B`, or the top of the menu) shows what's live right now, what you opened recently, boards shared with you, and every board you own, with search. Boards shared with you are the ones you joined through an invite link, plus invites the owner addressed to your account or shared directly from their friends list. Sign in and they follow you to your other devices. Board owners can also publish a view-only link on their Friends profile.

Press **Q** on the canvas or click the two arrows beside the board name. Boards you’ve opened appear first, most recent first, including shared boards. Type part of a title to narrow the list, then use ↑/↓ and Enter. **Shift+Q** or **Shift-click** the arrows to jump back to the previous board. Repeat to return. Without a previous board, the switcher opens instead. On a scratch board, choosing another board opens it in a new tab.

Use **Filter menu** at the top of the board menu to find settings, actions or a recent board. Press Escape to clear the filter and again to close the menu. A glow along the bottom means there are more items below. Use **Search boards and tools** (`⌘K` or `Ctrl+K`) to search across all your boards.

**Delete board** moves a saved board to **Archives** for 30 days. Open **Archives** in the menu or in **All boards** to check the expiry date, restore a board or delete it permanently. Only the owner can do this. Shared links stop working while the board is archived and work again after restoration.

| Command | What it does |
|---|---|
| `npm run dev` | Development server with live reload, on this computer only |
| `npm start` | Production build, on this computer only |
| `npm run share` | Production build that people on your network can reach |
| `npm run prod` | Production build in hosted mode for https://brainboard.ink (see [Deploy](#deploy)) |
| `npm run mcp` | Local MCP server over stdio for trusted clients |
| `npm run mcp:config` | Print a one-board connection for Claude Desktop, ChatGPT desktop or Claude Code |
| `npm run test:mcp` | Test the local and HTTP servers with disposable boards |
| `npm run test:mcp-ui` | Test OAuth consent, access controls and live updates in Chrome |

Boards are saved in `~/.brainboard/`, with images next to them and screenshots and recordings in `~/.brainboard/media/`. Set `BRAINBOARD_DIR` to use another folder. Archived boards live in `archives/` inside this folder. The server removes expired archives on startup and hourly. Existing backups in `trash/` are left alone.

To keep the dev server running in the background and across restarts, run it under [pm2](https://pm2.keymetrics.io):

```sh
pm2 start node_modules/.bin/vite --name brainboard-dev
pm2 save
```

## Using the canvas

Shortcuts are written for Mac. On Windows and Linux, `⌘` is `Ctrl` and `⌥` (Option) is `Alt`, and the app shows them that way.

| | |
|---|---|
| **Pan** | Scroll or drag with two fingers, hold `⌘` and drag (`Ctrl` on Windows), hold `Space` and drag, or press `H` |
| **Zoom** | Press `Z` or choose the Zoom tool. Drag right to zoom in or left to zoom out around the point you pressed. Click to zoom in one step, or Option/Alt-click to zoom out. Press `Shift+Z` and drag a box to frame an area, or Shift-drag in Zoom mode. `Esc` cancels a box or exits the tool. Pinch or `⌘` + scroll · `⇧1` fits everything · `⌘0` resets to 100% |
| **Images** | `⌘V` to paste, drag files in, or press `I` · round a selected image's corners with the presets in the selection bar, or drag the dot inside its top-left corner |
| **PDF worksheets** | Drop a PDF, press `I` to upload, or choose **Import PDF…** in the board menu to enter a direct PDF URL. Choose pages (for example `1, 3-5`) and arrange them in a column, row or grid. Each page becomes a board image. Use the text tool or pen to fill it out, then **Record board…** to film a walkthrough. If the PDF website blocks browser access, download the file and drop it instead. |
| **Write** | Double-click anywhere for text · `N` for a sticky note · `Enter` edits the selection · `⌘B` (`Ctrl+B` on Windows/Linux) toggles bold on highlighted words while editing, or on the entire selected text box |
| **Copy text** | Select a text block and press `⌘C` to copy its words into another app. Rich text editors can keep formatting and links. To copy just a few words, highlight them while editing. |
| **Highlight text** | Select words while editing, or select a whole text box, then click **Highlight text** beside Underline. Click it again to remove the yellow highlight. |
| **Size selection** | `⌘+` / `⌘−` (`Ctrl` on Windows/Linux) grows or shrinks highlighted words, the entire selected text box, or a selected picture in steps. With nothing selected, the same keys zoom the board. |
| **Text color** | New text follows the theme on the bare canvas. Over an image, PDF page, drawing or shape it chooses black or white for contrast at the placement point. Double-click a text box, select the characters, then choose a swatch to color just those words. Bold, underline, font, size and highlighting also apply to the selected range. Select the box itself to change its base text color. |
| **Hyperlinks** | Paste a web address on the board, or edit a note, text, shape or connector label and highlight the words to link. Click the chain button or press `⌘K` (`Ctrl+K` on Windows/Linux). Click a link with the Select tool to open it in a new tab. Shift-click to select the item for editing. |
| **Writing help** | On by default. Your browser's spellcheck underlines misspelled words as you type; Shift-right-click one for browser spelling corrections. Type three letters or more and a likely ending for the word appears in grey, drawn from words already on the board and from common English. `Tab` or `→` accepts it; keep typing to ignore it. Suggestions are worked out in your browser, so nothing you type is sent anywhere. Turn it all off with **Spelling and suggestions** in the menu or `:set nospell` |
| **Draw** | `P` pen · `E` eraser · sizes are in board pixels, so a 4 px brush makes the same width mark at any zoom · click or press `+` / `−` for 1 px steps, hold `Shift` and scroll up to grow or down to shrink, or `Shift`-drag left or right on the canvas |
| **Beautify** | On by default, in the pen bar. Smooths out hand and trackpad wobble so writing reads cleanly, and tapers ink like a real pen. Lines, circles, ellipses (at any tilt), triangles and boxes come out clean, even when they overshoot or don't quite close; a rougher attempt is tidied toward the shape but keeps its hand-drawn look. Hold still at the end of a stroke to snap any shape. `⌘Z` after a snap brings back what you drew |
| **Erase** | **Partial** removes ink under the brush. **Whole stroke** removes each pen stroke you touch. Undo restores one eraser gesture. |
| **Flow charts** | `O` bubble · `R` box · `D` decision · `C` connector |
| | Drag a shape's dot onto another shape to connect them, or onto empty space to grow a new bubble. `Tab` adds a connected bubble to the right, even while you type. |
| **Arrows** | Select a line or arrowhead to change its color, pick one of three sizes (`+` / `−`), turn on **Glow**, **Reverse** direction, or show heads at **Both ends**. Press `Enter` to edit the label. New arrows start red. Your browser remembers the last color, size and glow you chose. |
| **Organise** | Shift-click or drag-select items, then `⌘G` (`Ctrl+G` on Windows/Linux) to group. Click any member to move or resize the whole group. `⇧⌘G` ungroups · `⌘D` duplicate · `]` / `[` bring to front or send to back · `⌫` delete |
| **Resize** | Drag a side handle to change width or height. Hold Shift on a side to match a nearby item (outlined when matched) or snap to 24-unit increments. Drag a corner to resize both dimensions. Shift toggles proportional sizing on corners. Text wraps inside a manually sized box. |
| **Arrange** | Select 2 or more and open the align menu in the selection bar: align edges or centers, space evenly across or down, or **Tidy up** into neat rows. `⌥A` `⌥H` `⌥D` left / center / right · `⌥W` `⌥V` `⌥S` top / middle / bottom · `⌥⇧H` `⌥⇧V` space evenly · `⌥⇧T` tidy up |
| **Command menu** | Right-click the canvas or an item, or press `Shift+F10` to use the current selection. Start typing to filter commands, use the arrow keys to choose one, then press `Enter`. `Esc` dismisses the menu. |
| **Search** | `⌘K` on Mac or `Ctrl+K` on Windows and Linux · search tools, menu actions, board titles and board contents |
| **Boards** | `Q` switch boards · `Shift+Q` previous board · `⌥B` all boards · `⌥N` new board · double-click the board name to rename it |
| **Views** | `{` `}` previous / next view · `⌥1`–`⌥9` jump to a view |
| **Screenshot** | Open the camera in the toolbar or use `:shot`. Frame **Screen** (what you see), **Area** (drag a frame; it shoots when you let go, or hold `⌥` to adjust it first), **Selection** or a saved **View**, then press the shutter or `Enter`. Scroll and pinch still move the board to compose the shot. Pick a look: **Clean**, or the board on a gradient (**Aurora**, **Sunset**, **Ocean**, **Mist**, **Night**) with rounded corners and a soft shadow. Toggle the canvas dots (`G`) and sharpness 1–3× (`Q`). Shots render crisp on the server in your current theme, and a print of each lands in the corner with **Save locally**, **Save to Media**, and **Copy** |
| **Record the board** | Press `⇧⌘S` (`Ctrl+Shift+S` on Windows and Linux) to start recording the full board tab or stop the current recording. For recording setup, use `⌥R`, **Record board…** in the menu, **Video** in the camera, or `:record`. Frame **Screen**, **Area**, **Selection** or a saved **View** the same way as a screenshot, then press record or `Enter`. Your browser asks to share this tab; after a 3-2-1 the board is filmed while you keep working, and the frame stays put on screen as you pan and zoom inside it. Pick a look, 30 or 60 frames a second (`F`), tab audio, your microphone (`M`), and whether the toolbars are in the picture (`T`) or only the board. Click **Stop recording** or press `⌥R` again to finish. The controls sit beside the frame when there is room, or at the top of the screen for a full-screen recording. Play the recording in the preview or choose **Save locally** to download it. Uncheck **Save to Media** before recording or click **Don’t save** in the preview to skip the automatic Media save. Works in Chrome, Edge and other Chromium browsers on a computer |
| **Media** | `⌥M`, **Media** in the menu, or `:media`. Saved screenshots and recordings, newest first, across all your boards or just this one. Open one to rename it, **Save as…** anywhere (your Desktop, say) in Chrome, Edge and Opera, or to Downloads in other browsers, copy it, put it on the board, or delete it. Recordings play right there |
| **Select media** | Choose **Select** or use a thumbnail checkbox. Use `⌘`-click (`Ctrl`-click on Windows) to toggle individual items or Shift-click to select a range. `⌘A` / `Ctrl+A` selects everything in **All** or **This board**. Export one original file or a ZIP of multiple files, put selected screenshots on the board, or press Delete and confirm to move the selection to the trash. Escape exits selection mode. |
| **Export** | Press `⇧⌘E` or choose **Export…** in the menu. Check any combination of PNG, PDF, SVG, Markdown and Brainboard JSON. Click a format’s name to preview it and set its options independently, including the whole board or selected items. PNG supports 1–3× resolution. PNG and SVG support transparent backgrounds. For imported PDF pages, preview individual pages or choose **One canvas** to keep the board together. PDF exports preserve the stored image resolution, draw ink as vectors and keep board text selectable. Side notes can make the exported pages wider. For multiple formats, choose **ZIP archive** or **Separate files**. Brainboard remembers the formats, appearance and download preference in this browser. |
| **Undo** | `⌘Z` / `⇧⌘Z` undo only *your* changes, never anyone else's |

Press `?` in the app for every shortcut.

![The same board in the light theme, with a shape selected](docs/screenshots/board-light.png)

## Accounts and saving

Nobody has to sign in. Check the label beside your avatar for **Signed in** or **Not signed in**. You can have a screen name and picture without an account. Choose **Sign in** beside the avatar to open your account, or create one from the same window.

- **Not saved yet.** Until you create an account, your boards are tied to this browser. If you clear its data or switch devices, they're gone. A **Save** button in the top right shows when this applies. If you head for the tab bar with unsaved work, brainboard shows a short in-app reminder. `⌘S` and `:w` save too.
- **Create an account** with a **passkey** (Face ID, Touch ID or your device PIN, with no password) or with **email and password**. Everything you made in this browser moves into the account.
- **Sign in anywhere** with the same passkey or email to see all your boards. Add more passkeys, rename yourself or sign out from your avatar in the top right.
- **Forgot your password?** Brainboard doesn’t send password reset emails. Sign in with a passkey if you registered one. If you’re still signed in on another device, open your profile there and choose **Add a passkey**.
- **Profile picture.** Click your avatar and choose **Upload photo**. Drag to position the photo and use the slider, scroll wheel or a pinch to zoom. Choose **Use photo**, then **Save**. You can reopen **Adjust** before saving. Only the cropped photo is saved.

Passwords are hashed with scrypt, and sessions are random tokens stored only as hashes. Sign-in attempts are rate-limited.

## Collaborate in real time

Open **Share** to choose who can open an invitation. Choose **Can view** (the default) or **Can edit** separately. The board address alone doesn’t grant access.

- **Invited account only** is the default. Choose a friend or enter an existing Brainboard account ID. An email looks up an account for confirmation. Brainboard doesn’t verify email ownership or send an email, so check the account ID with the recipient before confirming. They can find their ID in **Friends**. The board appears in **Shared with you** for that account. Anyone receiving a forwarded link must still sign in to the invited account.
- **Link + PIN** creates a six-digit PIN. Copy the link and PIN separately and send them to the recipient. Brainboard shows the PIN once. Anyone with both can join. An unlock lasts up to 12 hours in the same browser and account, and ends on server restart. **New PIN** disconnects visitors using that link and keeps its address the same.
- **Anyone with the link** lets people join without signing in or entering a PIN. This includes anyone who receives a forwarded link.

Each link has its own permission. Creating a restricted link leaves other links and public sharing unchanged. Existing invitations from earlier versions still work as open links, including ones addressed to an email. Revoke any you no longer want under **People and links**.

Guests choose their own **screen name** without signing in. Brainboard suggests your account name or a name you previously chose in this browser. You can change it before joining. A screen name alone doesn’t verify someone’s identity.

**People and links** shows who’s here and who visited earlier under each invite link. Multiple tabs from one account or anonymous browser count once per link. A permission change applies to everyone using that link. **Revoke link** disconnects them and stops the link from working. Create a separate link for each person to manage access individually.

Open **Friends** in the board menu to search by screen name or account ID and manage requests. After joining a board invite from an account, **Board inviter** lets you send that owner a request. Open an accepted friend’s **View boards** to see boards they shared with you and boards they published. In **Share**, choose a friend and their permission to share directly. **List on my profile** creates a public link anyone can view. Turning it off retires that link and disconnects its viewers.

**All boards → Public boards** lists boards their owners have chosen to make discoverable. The number beside each board counts people connected now, including the owner. Multiple tabs with the same account or anonymous browser count once. The directory shows counts without displaying visitor names or photos.

Signed-in owners can turn on **Share → List in Public boards** for anyone to find and view a board. This also enables the public profile link. Turning off the directory listing keeps that link working. Turn off **List on my profile** to revoke the link and remove the listing. Boards previously shared on a profile stay out of the directory until their owner opts in.

![The share dialog with two invite links and live session controls](docs/screenshots/share.png)

- **Presence.** Everyone's cursor, selection and "typing" marker appear in their colour. Choose **Follow** next to Views to see each person's name and current view. Click a name to follow their camera. Open the list again to switch people or stop following.
- **Present.** Everyone follows your view while you walk through the board. You can lock the view so nobody wanders off.
- **Board areas.** Open **Board areas** to see saved views and groups of nearby items. Arrows point toward off-screen areas, and a dot marks areas on screen. Click an area to go there. The list opens automatically when you pan away from everything or zoom out to 25% or less.
- **Views.** Save an area from the views menu next to the board name. Brainboard suggests a name from the visible content. You can edit it when saving or double-click a saved view’s name in the top bar or Views menu to rename it. Press Enter to save or Escape to cancel. Hop between views with the arrows or `{` `}`. Views are saved with the board, so everyone sees the same ones. When you aren't following anyone, faces next to the view name show who's working in other views, with a pulse for whoever is active right now. The menu shows who is in each view, and clicking a face takes you to them.
- **Voice chat.** The Join voice button, board cards, and board switcher show how many people are in an active call before you join. Click **Join voice** to talk. You hear chimes as you or others join or leave, and a shorter cue when your own mic mutes or unmutes. Open the chevron to see who’s in the call, check who’s speaking, or select **Join muted** before joining. The toolbar keeps your mic state and hang-up button visible. In the call panel, **Audio settings** lets you switch microphone or speaker and test your mic level. Audio goes directly between browsers. Your choice is remembered, and if that mic is unplugged you fall back to the system default. Avatars light up and cursors show sound bars while someone talks. The board owner and the presenter can mute anyone, mute everyone, or turn on **Stage mode** in Share so only they can talk. Mutes apply on every listener's side, not just the muted person's. Peer-to-peer audio suits small groups of up to about 8 people.
- **Cinematic follow.** Followers get a calm camera by default. Instead of mirroring every twitch, it frames what the presenter is working on: the note they're typing in, what they just selected, or the item their cursor rests on. It holds still while that's already in view, eases over when it isn't, and flies across the board for long jumps. Switch to **Exact** in the follow banner to mirror their screen instead.
- **Browse together.** Click the globe to browse inside the board. Enter an address, search Wikipedia, or choose **Find images** for Openverse. The driver’s device loads sites. Everyone on the board can watch live, including people who join later. Only editors can take control.
- **Full browser.** On the computer driving the board, choose **Full browser**. The [download page](https://brainboard.ink/browser/) opens in a new tab the first time. On Mac, copy the install command into Terminal, or choose Homebrew under **View install commands**. The command checks and builds the source locally, installs the app in your personal Applications folder and opens it. Windows and Ubuntu/Debian users can use a desktop installer or the platform command. Install and open it, then return to your board. It uses Chrome, Edge or Chromium on this computer. Viewers need nothing installed.
- **Automatic sleep.** The local browser closes after five minutes without board input, 15 seconds in a hidden tab, or immediately when you leave. Returning loads the last page privately in a fresh session. Unsaved forms and sign-ins can be lost. Close the browser panel explicitly to clear its return address. A small listener waits on this computer until you choose **Manage app → Quit app**. Open the app again after restarting your computer.
- **Using another browser?** Choose **Connect another browser** on the connected page. Paste the private code in the same section on your board. See [desktop builds and self-hosting](companion/README.md) for other origins.
- **Share live.** On shared boards, **Share as I browse** starts checked. Uncheck it before navigating to browse privately, then choose **Share live** when ready. With the built-in browser, use desktop Chrome over HTTPS or localhost and choose the current Brainboard tab when prompted. Only the browser panel is captured. Full browser streams the panel directly. Everyone sees the page, its visible contents and a simplified address. Avoid opening sensitive pages while live. **Stop sharing** ends the broadcast. **Share a tab** is also available for an existing tab.
- **Take control.** Review or change the address and choose **Load and share live**. The previous driver keeps sharing as you connect. Your device loads a fresh page using your network connection. The previous driver becomes a viewer. Full browser can resume the address and scroll position, and Openverse can restore an enlarged image. Embedded third-party pages can only report the last address entered in the panel. Logins, form state and history stay on the original device. Video travels over WebRTC using the voice chat ICE settings.
- **Pin the browser.** Drag the window by its grip and click the pin. Its position follows the board as you pan and zoom. Click the globe to return to an offscreen pin, or click the pin again to float the window. The pin is saved per board in your browser.
- **Find and keep pictures.** In the built-in Openverse results, right-click a photo, choose **Copy image**, then click the board and paste with **Cmd+V** or **Ctrl+V**.
- **Optional page relay.** An instance operator can set `BRAINBOARD_BROWSER=relay` to enable the earlier embedded browsing mode. In that mode the server fetches the pages, one editor drives, and others mirror the page. A blue edge shows when the browser has focus. Cmd/Ctrl+R refreshes the embedded page. Click the canvas to use board shortcuts again.
- **Contributor dots.** On a shared canvas, hover or focus an item’s colored dot to see who added it and who last edited it. In **Share → Contributor dots**, owners can set visibility on or off by default, disable dots for everyone, and choose a default style. In **Board menu → Contributor dots**, each person can follow the default or choose their own visibility and style for this board: Standard, Glow or Subtle (shown when hovering an item or focusing its dot). Personal choices are saved in their browser; disabling dots for everyone overrides them.
- **Session controls.** *Pause editing* makes everyone else view-only. *Show viewers' cursors* can be turned off for big audiences. **Remove from board** on a visitor’s avatar also revokes the invite link they used. Removing a public viewer disconnects just that session and leaves the public link active.
- **Reaching people.** On brainboard.ink, links just work. When you run it yourself, `npm run dev` and `npm start` listen only on your computer. For people on the same Wi-Fi, run `npm run share` and the Share dialog picks your network address. For anyone else, run `npm start` behind a tunnel, for example `cloudflared tunnel --url http://localhost:5317`, and paste the tunnel's address into **Link address**.
- **Security.** Each board belongs to the account or browser that made it. People join with invite links. HTTP agents use separate board keys. The server checks roles and rejects cross-site requests. In local mode this computer also sees ownerless boards, including older boards and those created over stdio.

## Vim keys

![The command line, completing commands that start with f](docs/screenshots/vim.png)

These work all the time, because they don't clash with the regular shortcuts:

| | |
|---|---|
| `:` or `;` | Command line. `Tab` completes and `↑` / `↓` scroll through history |
| `/` | Search the board's text as you type. `Enter` keeps the match |
| `u` · `⌃R` | Undo / redo |
| `w` `b` · `gg` `G` | Next or previous item, first or last item, in reading order |
| `a` | Edit the selected item with the cursor at the end |
| `yy` · `x` | Yank or cut the selection |
| `zz` · `zi` `zo` | Centre the selection, zoom in or out |
| `ma` · `'a` · `''` | Mark this view as `a`, jump back to it, return to where you were |
| `gt` · `gT` | Next or previous board |
| `gv` · `:views` | Open saved views |

Turn on **vim mode** with `:set vim` or **Vim keys** in the menu. Press `h` for the hand tool or `p` for the pen in either mode. For tools whose keys become Vim commands, use commands such as `:note` and `:bubble`.

| | |
|---|---|
| `gh` `j` `k` `l` | Jump to the nearest item to the left, down, up or right |
| `H` `J` `K` `L` | Pan the view |
| `i` · `cc` | Edit text with the cursor at the start, or replace it |
| `o` · `O` | New connected bubble below or above |
| `dd` · `gp` `P` | Delete (and yank), put after or before the selection |
| `n` · `N` | Next or previous search match |

Some useful commands:

- `:e {board}` opens a board, with name completion. `:new`, `:file {name}`, `:bn` and `:bp` manage boards.
- `:%s/old/new/g` finds and replaces across the whole board, and `:s/old/new/` does it in the selection. Patterns are JavaScript regular expressions, and `&` and `\1` work in the replacement.
- `:color red`, `:shape decision`, `:zoom 150`, `:fit`, `:theme dark`, `:follow Sam`, `:present`, `:browse wikipedia.org`, `:share`, `:export`, `:marks` and `:help`.
- `:w` and `:q` work too, but there's nothing to save: brainboard saves as you go.

## Use it with AI agents (MCP)

**Chat in your own app.** On a server running this version, open `/connect/` or choose **Connect AI** in the board menu. Add the server URL ending in `/mcp` to a compatible client, use OAuth, then choose one board and permission in Brainboard. Cloud clients need a public HTTPS deployment. No model provider keys are needed.

Try asking your AI to read the board, turn the notes into a flowchart and give you a link to the first step. With **Suggest edits**, review each batch in **Connect AI → Recent changes**. [Read the client setup guide](docs/mcp.md).

**Local files over stdio.** A trusted local client has access to every board in its selected data directory and can import local files. In a trusted checkout, Codex reads `.codex/config.toml`. Run `codex mcp get brainboard` to check it. See [AGENTS.md](AGENTS.md) for project instructions. Local edits appear in open tabs and stay outside your personal undo history.

**Claude Code** picks it up automatically inside this folder through `.mcp.json`. To use it from anywhere:

```sh
claude mcp add brainboard --scope user -- node /absolute/path/to/brainboard/server/mcp.ts
```

**Claude Desktop and ChatGPT desktop** can open one local board. This lists your boards, then prints a tested entry to paste into the app:

```sh
npm run mcp:config
npm run mcp:config -- --board <id> --access editor
```

Leave out `--access editor` for view only. Claude Desktop can't open a localhost URL, so use this command for local boards. [Desktop setup](docs/mcp.md#desktop-apps).

**Cursor and other clients** can use every local board with this config. Give the full path to Node 22.18 or newer, because apps often start without your shell's `PATH`:

```json
{ "mcpServers": { "brainboard": { "command": "/absolute/path/to/node", "args": ["/absolute/path/to/brainboard/server/mcp.ts"] } } }
```

| Tool | What it does |
|---|---|
| `list_boards` | All boards, most recent first |
| `read_board` | An outline of every note, shape, image and arrow, with ids, positions and the flow between them (or `format: "json"`) |
| `render_board` | A PNG of the board, including drawings and images (`show_ids` overlays ids) |
| `view_image` | Look at a pasted image |
| `add_items` | Add notes, text, bubbles, boxes, decisions and arrows in one call, with automatic layout |
| `update_items` / `delete_items` | Edit or remove items by id |
| `add_image` | Put an image on a board from a file path, URL or base64 |
| `create_board` / `rename_board` | Manage boards |

Try asking: *"Read my Q3 launch plan board and add the next steps as a flow chart"* or *"Look at the screenshot I pasted and summarise it in a sticky note next to it."*

## Empty boards

Double-click the canvas to write, or double-tap on a touchscreen. Choose **Sticky note**, **Draw**, or **Import** to get started, or open a recent board below the illustration. The illustration respects your reduced motion setting and clears when you pick a tool or add content.

![Brainboard’s blank canvas with shortcuts to add a sticky note, draw, import a file, or take a tour](docs/screenshots/empty.png)

## Deploy

Production runs at **https://brainboard.ink**. Hosted mode turns on when `BRAINBOARD_PUBLIC_URL` is set. It switches off the "this computer is the owner" shortcut, issues `Secure` cookies, and uses the domain for passkeys and invite links.

```sh
npm ci
npm run prod   # builds, then serves on $PORT (default 5317) with BRAINBOARD_PUBLIC_URL=https://brainboard.ink
```

| Variable | Default | Purpose |
|---|---|---|
| `BRAINBOARD_PUBLIC_URL` | unset (local mode) | The public address, e.g. `https://brainboard.ink` |
| `VITE_CHANGELOG_URL` | `/changelog/` | Optional full changelog address on your platform. Set before starting Vite or building the app. |
| `PORT` | `5317` | Port to listen on |
| `HOST` | `0.0.0.0` when hosted | Interface to listen on |
| `BRAINBOARD_DIR` | `~/.brainboard` | Boards, images, accounts and sessions. Back this up |
| `BRAINBOARD_MCP` | enabled | Set to `0` to stop HTTP MCP, OAuth and new key creation. Existing keys can still be revoked. |
| `BRAINBOARD_BOARD` | all boards | Limit the local stdio server to one board id |
| `BRAINBOARD_ACCESS` | `viewer` | With `BRAINBOARD_BOARD`, `viewer` or `editor` |
| `BRAINBOARD_BROWSER` | in-board | Default or `1` loads pages on the driver’s device. `0` disables the feature. Only `relay` permits the server to fetch pages for the embedded browser |
| `BRAINBOARD_SEARCH_URL` | Wikipedia in-board, Google with local Chrome, Brave Search in relay mode | Search URL template for address-bar queries. Use `%s` for the search terms. This template is visible to browsers. |
| `BRAINBOARD_BROWSE_PRIVATE` | off | In relay mode, set to `1` to let the shared browser open addresses on this machine and your private network, for looking at a dev server together. Leave it off on anything guests can reach |
| `BRAINBOARD_ICE_SERVERS` | Google's public STUN server | JSON list of WebRTC ICE servers for voice and live browsing. Add a TURN server such as coturn for restrictive networks |

Put it behind HTTPS. A reverse proxy must forward WebSockets and keep the original `Host` header. With [Caddy](https://caddyserver.com):

```
brainboard.ink {
  reverse_proxy 127.0.0.1:5317
}
```

Passkeys only work on the real domain (and on `localhost` in development), not on raw IP addresses. Email sign-in works everywhere.

### Version numbers

Brainboard advances one patch every five commits on `main`, starting at v0.6.1 in `629e303`. Each merge counts once along the first-parent history. After v0.6.9 comes v0.7.0, and after v0.9.9 comes v1.0.0.

`npm ci` and `npm install` install a local pre-commit hook if the default slot is free. It updates `package.json` and both root version fields in `package-lock.json` in the same commit. Existing hooks and custom hook directories are left alone.

Vite and the MCP server also calculate the version from Git history at startup. After a merge or a skipped hook, the next regular commit on `main` catches up the package files. Run `npm run version:sync` in a full checkout to update them before packaging an archive. Builds without the baseline commit use the packaged version. Run `npm run test:version` to check the counting and hooks in temporary repositories.

### Release notes

The badge by the zoom controls shows the build version. Click it or choose **What’s new** in the board menu to read the latest release notes. Returning visitors see the announcement once per new set of notes in each browser. The introductory tour opens automatically for first-time visitors who follow a link to a board with content.

The board and standalone changelog both read `src/releases.json`, newest first. When announcing changes, add an entry for the current version there. Its optional `tour` steps supply the captions, preview scenes and controls highlighted by **Tour what’s new**.

The changelog page also lists every change, from `changelog/history.json`. Only that page loads it, so the board stays light. Add a release there with its date and its changes grouped by area, one short sentence each. Releases older than the notes in `src/releases.json` carry their own `title` and `highlights`. The page stays short as the history grows: the newest release opens on its highlights, older ones are a single row until opened, and the area buttons and filter box narrow it to the matching lines. A link ending in `#v0.3.0` opens that release.

### Link previews

The homepage uses the blank board illustration above. **Share → Link preview** lets board owners preview and save a title, description, theme, illustration and byline for open and public links. Restricted and PIN links use the generic site preview. Leave the title blank to follow the board name. The default byline uses the owner’s display name and initials. Owners can show their photo or hide the byline. Preview cards omit board contents, recipients and live participants.

Copy a link from Share. Plain addresses with a board ID after `#` produce the generic card because browsers omit the fragment from HTTP requests. Brainboard renders Open Graph and X metadata for active links before sending the HTML. Image URLs grant access only to the PNG. Revoking a link stops Brainboard serving its preview. Other services may retain earlier copies. Set `BRAINBOARD_PUBLIC_URL` to the public origin of a hosted instance.

The homepage PNG and live board previews use the same 1200×630 renderer in `server/preview-image.ts`. After editing the illustration or renderer, regenerate the homepage card and test previews locally.

```sh
node scripts/og.ts
npm run build && npm run test:preview
```

Run `node scripts/icons.ts` to regenerate the app icons and favicon using the same mark as the illustration in `src/intro.ts`.

## How it works

- **App** (`src/`): vanilla TypeScript and Vite, no framework. The canvas is DOM elements and SVG inside one transformed layer.
- **Server** (`server/`): a small Node HTTP and WebSocket server. Each open board is a room. Clients send item-level changes, the server keeps the room authoritative, and it writes the board file shortly after each change.
- **Agent edits** from HTTP clients use the live room and its existing persistence queue. The local stdio server writes board files, and the file watcher merges those changes into open tabs.

| File | Role |
|---|---|
| `src/state.ts` · `src/net.ts` | Board state and per-user undo · server connection and live sync |
| `src/render.ts` · `src/input.ts` · `src/actions.ts` · `src/ui.ts` | Canvas, input, operations, interface |
| `src/collab.ts` · `src/vim.ts` · `src/tour.ts` | Presence, follow and sharing · vim keys · first-run tour |
| `src/account.ts` | Sign-in sheet, save reminders, screen names |
| `src/voice.ts` · `src/director.ts` | Voice chat (WebRTC) · cinematic follow camera |
| `src/browse.ts` · `src/board-browser.ts` · `src/tab-share.ts` | In-board browsing, driver handoff and live video |
| `companion/` · `browser/` · `tools/test-browser.mjs` | Desktop app, install page and four-session browser test. Run `npm run test:browser` with desktop Chrome installed |
| `server/store.ts` · `server/api.ts` · `server/realtime.ts` | Board and image files · HTTP API · live rooms |
| `server/mcp.ts` · `server/mcp-http.ts` · `server/mcp-tools.ts` | Local stdio and board-scoped HTTP transports, shared tools |
| `server/connector-*.ts` · `connect/` | OAuth discovery, registration, board consent and token exchange |
| `server/agent-*.ts` · `src/agent-panel.ts` | Agent credentials, owner controls, task progress, suggestions and undo |
| `server/auth.ts` · `server/sharing.ts` | Who is asking (account, anonymous browser, guest) · board owners and invite links |
| `server/accounts.ts` · `server/passkeys.ts` · `server/config.ts` | Accounts, passwords and sessions · passkeys (WebAuthn) · hosted vs local mode |
| `scripts/og.ts` · `scripts/icons.ts` | Social share card · app icons and favicon |
