# tabby-agents

Agent awareness for Tabby. Tracks Claude Code, Codex, Gemini CLI, OpenCode, Copilot CLI and Aider in every tab and split pane.

[![npm](https://img.shields.io/npm/v/tabby-agents)](https://www.npmjs.com/package/tabby-agents)

![Side panel with agents grouped by repository, next to split terminals](docs/images/panel.png)

## Install

You need [Tabby](https://tabby.sh) and [Node.js](https://nodejs.org) (on `PATH`; the Claude Code hooks run `node`).

1. In Tabby: Settings > Plugins > search **agents** > Install **tabby-agents** > restart Tabby.

   ![tabby-agents (listed as "agents") in Tabby's plugin manager](docs/images/install.png)

2. Using Claude Code? Settings > Agents > Claude Code > **Install**, then restart running Claude Code sessions. Optional, but questions are detected more reliably with hooks.

   ![Settings > Agents with the Claude Code hooks section](docs/images/settings.png)

3. Optional: turn on tab logos and colors in Settings > Agents, and set up [notifications](#notifications).
4. Start an agent in any tab and open the side panel with the toolbar robot button or Ctrl-Alt-P.

Upgrading from 0.1? See the [changelog](CHANGELOG.md): tab logos and colors are now opt-in, panes can no longer prompt each other, and the CLI is now called `tabby-agents`.

Like every Tabby plugin, this one runs inside Tabby with your user's full permissions. It changes nothing outside Tabby until you ask: Claude Code's settings only when you click **Install** under Claude Code hooks, your repositories only from the source control buttons.

## Features

- **Tab logo and color** (both opt-in, Settings > Agents): the agent's logo with a status dot replaces the tab icon, and the tab color shows the most urgent state among its panes: blocked (red), done (green) or working (amber). Your own icons and colors come back when the agent exits or you turn the setting off. While they are off, the plugin never touches your tabs' icons or colors, nor Tabby's own tab icon setting.
- **Side panel** (toolbar robot button or Ctrl-Alt-P), docked next to the terminals in every tab layout:
  - agents grouped by repository and worktree, with their state, current or last activity, and the files their last turn changed
  - source control for the active terminal's repository and every agent's: staged and unstaged changes, stage/unstage, discard (asks first), show in folder, commit (Ctrl+Enter; "Commit all" when nothing is staged), and a VS Code style sync button on each repository (pull, then push, with incoming ↓ and outgoing ↑ counts; Publish for a branch without an upstream). It can also sync after each commit (Settings > Agents > Sync after commit, off by default). It can fetch in the background so the incoming count stays current (Settings > Agents > Auto fetch, off by default)
- **Diff view**: click a file for its diff with old/new line numbers and colored added/removed lines.

  ![Diff view of a file an agent changed](docs/images/diff.png)
- **Per-turn changes**: each turn's changes are measured with a snapshot of the working tree on a temporary copy of the index. Your real index is never touched. Untracked files over 1 MB are left out (unless they were measured when the turn started), and a repository at your home folder (dotfiles) is not measured. The snapshot stores the files it measured in `.git/objects` like `git add` would, unreferenced, so `git gc` removes them in time; keep secrets in ignored files.
- **Hotkeys**: Ctrl-Alt-A jumps to the next agent that needs you (blocked first, then oldest), Ctrl-Alt-L searches agents (and sends one prompt to all idle agents).
- **Settings → Agents**: display toggles, per-agent switches, Claude Code hook install/remove, custom review command.
- **CLI**: `tabby-agents list | get | prompt [--wait] | wait | focus | report` from a local Tabby pane, for that pane's own agent.

## Detection

| Source | How |
|---|---|
| Hooks (Claude Code) | Prompts, tool calls, questions, interrupts, errors and background subagents are reported over the window's socket and tracked per turn |
| Title | The spinner agents put in their title. With hooks it fills in what they don't report: no hook fires when you approve a tool, but the spinner resumes at once. Without hooks it decides between working and idle (works over SSH) |
| `notify` (Codex) | Reports finished turns |
| Process | Child processes of local shells, at most every 4s, while the pane prints output or an agent is attached |
| Screen | Lines around the cursor matched against per-agent patterns (works over SSH), at most 2 scans/s |

A finished agent shows as done until you focus its pane; in a split, only the focused pane counts as seen.

Claude Code is tested live, and its states against recorded sessions (`test/fixtures`). The other agents rely on process and screen patterns that still need testing against their current versions.

## Claude Code hooks

Settings → Agents → Claude Code → **Install**. This adds hook entries to `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR`) and keeps the file from before the first install as `settings.json.tabby-agents.bak`. Restart running Claude Code sessions afterwards. When a new version of the plugin uses more events, or the plugin has moved, the page offers an **Update**. The hooks run `node`, which must be on `PATH`: Install refuses when neither Tabby nor (on macOS and Linux) a login shell can find it, since every hook would fail. On Claude Code 2.1.295 and later the hooks are marked `onFailure: continue`, so even a broken hook never stops a tool call.

Without hooks everything still works from the title and screen, but questions with an unusual layout can be missed.

### Uninstalling

Click **Remove** in Settings → Agents → Claude Code before uninstalling the plugin. If you forget, the hooks left in `settings.json` do nothing and exit quietly, so Claude Code keeps working; delete the entries containing `tabby-agents.js` whenever convenient.

## Notifications

The plugin sends none of its own: Tabby shows the notifications programs ask for (OSC 9, 777 and 99), and clicking one jumps to its pane. Claude Code doesn't recognise Tabby, so tell it which kind to send in `~/.claude/settings.json`:

```json
{ "preferredNotifChannel": "iterm2" }
```

Claude Code sends one about 6 seconds after it asks something and about 60 seconds after it finishes, unless you typed in between.

## Codex

```toml
# ~/.codex/config.toml
notify = ["node", "<plugin>/bin/tabby-agents.js", "hook", "codex"]
```

## CLI

Tabby adds the CLI to the end of `PATH` in every local tab opened after the plugin loaded, so it never shadows your own commands:

```sh
tabby-agents list
tabby-agents prompt self "run the tests" --wait
tabby-agents wait self --until idle --timeout 600000
```

A pane can only address itself: another pane's id answers `no such pane`.

## Security

- Every Tabby window listens on its own socket: a named pipe on Windows, a Unix socket with owner-only permissions elsewhere. The name includes random characters, so another process can't create it first.
- Every local shell gets its own random token (`TABBY_AGENT_TOKEN`), compared in constant time. A token only works for the pane it was issued to, and only while that pane is open, so one pane can't list, read or type into another.
- SSH, serial and telnet tabs have no token or pane id and can't be reached over the socket at all. Except for `report`, which is how an agent attaches, requests need a running agent in the pane.
- Requests over a million characters, or not sent within 10 s, are dropped.
- The token keeps panes apart; it is not a wall against malicious code running as you. Any process started in a pane inherits that pane's token, and same-user processes can read each other's environment. So a pane can only reach its own agent, `prompt` is refused while the agent waits for an answer (Enter would accept it), and `focus` brings Tabby forward at most once a second.
- `prompt` text is pasted, never typed: escape characters are removed, so it can't end the paste and send keystrokes.
- Git runs without a shell. File paths are passed after `--` and read literally (`:(literal)`), so a file named `*` or `[ab]` never stands for other files, while your own git hooks still see patterns as usual. Long lists are split to fit Windows' command line. Background reads use `--no-optional-locks`, so they never block your own git commands or an agent's.
- git is run by its full path, found in the absolute `PATH` entries only, so a `git.exe` inside a repository never runs instead (Windows would otherwise look in the working directory first). The review command and the plugin's own shell commands run with `NoDefaultCurrentDirectoryInExePath` set for them; your terminals' environment is left alone.
- A repository's own config can't make the plugin's git calls run `core.fsmonitor`, external diff tools or textconv filters. Clean filters still run when git reads or hashes files (`status`, a snapshot), as they do for your shell prompt or any `git add`. A normal `git clone` never copies a repository's config, so be wary only of repositories unpacked from an archive or handed to you with their `.git` folder.
- "Show in folder" never opens the file itself: on Windows, opening a `.bat`, `.exe` or even `.js` file runs it.
- Background fetches are off by default. When on, they never ask for credentials: no terminal prompt, SSH passphrase dialog or Git Credential Manager window.
- Claude Code's settings are written through a temporary file with the original's permissions, a symlinked settings file stays a symlink, and the backup is kept next to the link rather than inside the dotfiles repository it points into.

## Performance

- Source control updates from a file watcher, 300 ms after a burst of changes settles. A safety check (default 30 s, Settings > Agents, 0 turns it off) catches what watchers can miss, such as network drives and WSL paths, and runs only while Tabby has focus.
- Screen scans are throttled per pane, and process checks run only while needed.
- Measured on Windows: under 1.5% of the renderer's main thread with the panel open.

## Development

```sh
npm install
npm run build
npm run lint
npm test        # needs git on PATH
```

The tests cover socket access, state tracking against recorded Claude Code sessions, tab decoration, git parsing and operations on a real repository, the watcher and the CLI. CI runs them on Windows and Linux.

Tabby provides Angular, rxjs and the `tabby-*` packages at runtime, so they are webpack externals and only dev dependencies: the published package declares no dependencies, so Tabby never installs a second copy next to the plugin.

### Try a build without publishing

Tabby loads plugins from `%APPDATA%\tabby\plugins\node_modules` (`~/.config/tabby/plugins/node_modules` on Linux, `~/Library/Application Support/tabby/plugins/node_modules` on macOS). In PowerShell, from this folder:

```powershell
npm run build
$dest = "$env:APPDATA\tabby\plugins\node_modules\tabby-agents"
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item package.json, dist, bin -Destination $dest -Recurse -Force
```

Then restart Tabby. `TABBY_PLUGINS` is no good for this on Windows: Tabby splits it at every `:`, including the one in `C:\`.

### Release

Update `version` and `CHANGELOG.md`, then push a matching `v*` tag. CI tests, builds the tarball in a job without publish rights, then waits for approval in the `npm-publish` environment and publishes that tarball with npm trusted publishing (no token) and provenance.

One-time setup, in this order:

1. Publish the first version by hand (`npm login`, then `npm publish --access public`): npm only lets you configure trusted publishing for a package that exists.
2. On GitHub: Settings > Environments > New environment `npm-publish`, with yourself as a required reviewer. GitHub would otherwise create it unprotected on first use.
3. On npmjs.com: the package's Settings > Trusted Publisher > GitHub Actions: `marshudi` / `tabby-agents`, workflow `ci.yml`, environment `npm-publish`. Then set publishing access to require two-factor authentication and disallow tokens.

### Layout

| File | Role |
|---|---|
| `tracker.ts` | Detection, tab decoration, RPC handling |
| `turn.ts` | A turn's state from hook events and the title (pure, unit tested) |
| `state.ts` | State transitions and screen reading (pure, unit tested) |
| `server.ts` | Authenticated socket server, shell environment |
| `git.ts` | Git commands and output parsing |
| `watch.ts` | Debounced repository watcher |
| `diff.ts`, `files.ts` | Diff parsing, shared file-list helpers |
| `ui.ts`, `panel.ts`, `scm.ts`, `changes.ts` | Shared actions, side panel, source control, diff tab |
| `settings.ts`, `hooks.ts` | Settings page, Claude Code hook install |
| `bin/tabby-agents.js` | CLI and hook entry point (`tabby-agents`, `tabby-agents.cmd` launchers) |
