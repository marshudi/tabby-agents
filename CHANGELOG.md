# Changelog

## 0.2.0

First release as a standalone plugin.

### Security

- Any process in a local tab could type into every other tab through the agent socket, SSH, serial and telnet tabs included, and press Enter. Each local shell now gets its own token, which only works for its own pane. Remote tabs can't be reached at all, and everything except `report` needs a running agent in the pane.

### Changed

- **Agent logos and tab colors are now opt-in** (Settings > Agents). While they are off, the plugin never touches tab icons, tab colors or Tabby's tab icon setting. Turning them off gives every pane its own icon and color back, in split tabs too.
- `tabby-agent list` shows only the agent in the calling pane, and `prompt`, `get`, `wait` and `focus` only work on it.
- The plugin sends no notifications of its own any more. Tabby shows the ones agents ask for, and clicking one jumps to the pane. See the README for the setting Claude Code needs.
- In a split tab, only the focused pane counts as seen, so an agent finishing in another pane shows as done.

### Fixed

- Claude Code states, with hooks (choose **Update** in Settings > Agents, then restart running sessions):
  - "needs input" ends when you approve a tool, not when the tool finishes, and stays while other tools finish
  - interrupted turns and API errors end the turn
  - an agent waiting for its background subagents is still working
  - compaction, late reports and a `claude -p` started by the agent no longer change the state
  - MCP questions and sandbox network requests are shown
- Without hooks, the spinner in the title of Claude Code and Codex decides between working and idle, and text that only quotes a question no longer counts as one.

## 0.1.0

Initial version, inside a Tabby fork.
