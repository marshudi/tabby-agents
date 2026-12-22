# Changelog

## 0.2.1

### Changed

- The package declares no dependencies of any kind. Angular, rxjs and the `tabby-*` packages were optional peer dependencies, which npm never installed but which dependency scanners counted as part of the package. Tabby still provides them at runtime, as before.
- The README has install steps and screenshots.

## 0.2.0

First release as a standalone plugin.

### Security

- Any process in a local tab could type into every other tab through the agent socket, SSH, serial and telnet tabs included, and press Enter. Each local shell now gets its own token, which only works for its own pane. Remote tabs can't be reached at all, and everything except `report` needs a running agent in the pane.
- `prompt` text containing an escape sequence could end the bracketed paste early and send the rest as keystrokes. Escape characters are now removed.
- Background fetches no longer open an SSH passphrase dialog or a Git Credential Manager window.
- On Windows a `git.exe` in a repository could run instead of git as soon as a terminal opened there, and the review command could likewise pick up a `.bat` from the repository. git is now run by its full path, and the review command never looks in the working directory.
- Discard, stage and unstage read file names as patterns: discarding a file named `[ab]` also deleted `a` and `b`, and one named `*` would have deleted every untracked file. File names are now literal.
- The panel's "Open file" could run the file (a `.bat`, `.exe` or `.js` on Windows). It is now "Show in folder".
- A repository's config could make the plugin's git reads run `core.fsmonitor`, external diff tools or textconv filters. They are now off for its calls.
- `prompt` is refused while the agent waits for an answer, where Enter would accept it, and `focus` brings Tabby forward at most once a second.
- `report` checks its fields: a known state, a name, an absolute folder.
- Writing Claude Code's settings no longer replaces a symlinked file with a copy, keeps the file's permissions for the backup and the new file, and leaves no temporary copy behind when it fails. Remove no longer touches other hooks whose command merely contains a similar name.

### Changed

- **Agent logos and tab colors are now opt-in** (Settings > Agents). While they are off, the plugin never touches tab icons, tab colors or Tabby's tab icon setting. Turning them off gives every pane its own icon and color back, in split tabs too.
- **The CLI is now `tabby-agents`** (it was `tabby-agent`, also the name of an unrelated TabbyML tool). Update a Codex `notify` setting to `bin/tabby-agents.js`; Claude Code hooks offer an **Update**.
- **Auto fetch is now off by default** (Settings > Agents > Auto fetch), since it contacts your remotes without being asked.
- Claude Code hooks exit quietly when the plugin was uninstalled without removing them, instead of failing every event, and on Claude Code 2.1.295+ never stop a tool call. Install refuses when `node` is not on PATH. Choose **Update** in Settings > Agents to get the new hook command.
- A turn's snapshot leaves out untracked files over 1 MB (one measured when the turn started stays measured), gives up after a minute, skips a repository at the home folder, and no longer fails when a temporary file disappears while it runs.
- The backup of `~/.claude/settings.json` is now the file from before the first install, and is no longer overwritten by later installs. The settings file is written atomically.
- `tabby-agents list` shows only the agent in the calling pane, and `prompt`, `get`, `wait` and `focus` only work on it.
- The plugin sends no notifications of its own any more. Tabby shows the ones agents ask for, and clicking one jumps to the pane. See the README for the setting Claude Code needs.
- In a split tab, only the focused pane counts as seen, so an agent finishing in another pane shows as done.

### Fixed

- Long non-ASCII prompts and replies through the CLI could arrive with broken characters.
- A folder that became a repository (`git init`) after the plugin first looked at it now shows up without a restart.
- Publishing a branch pushes that branch, even if an agent switched HEAD to another one in the meantime.
- A Unix socket file is removed when its window closes.
- Claude Code states, with hooks (choose **Update** in Settings > Agents, then restart running sessions):
  - "needs input" ends when you approve a tool, not when the tool finishes, and stays while other tools finish
  - interrupted turns and API errors end the turn
  - an agent waiting for its background subagents is still working
  - compaction, late reports and a `claude -p` started by the agent no longer change the state
  - MCP questions and sandbox network requests are shown
- Without hooks, the spinner in the title of Claude Code and Codex decides between working and idle, and text that only quotes a question no longer counts as one.

## 0.1.0

Initial version, inside a Tabby fork.
