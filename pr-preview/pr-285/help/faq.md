# FAQ & troubleshooting

> Common questions about Context Tree, and fixes for things that go wrong.

## General

### Does Context Tree send my data anywhere?

No. Context Tree makes no network requests and declares no data collection. Contexts, notes and action logs live in your Firefox profile. The optional `context-tree` command talks only to programs on your own machine.

### Which Firefox versions are supported?

Firefox 140 or newer, on any desktop platform. The `context-tree` command, which the CLI and AI agents use, runs on macOS and Linux. The Alfred workflow needs macOS. Windows is not supported yet.

### Why does Firefox say "Context Tree requires Container Tabs"?

Context Tree shows which container a tab is in, opens and reopens tabs in containers, and matches containers in a Sidebery import. While an extension with that permission is installed, Firefox keeps **Use Container Tabs** on and shows that message. Firefox doesn't let extensions ask for the permission later, only when needed. If you don't use containers, nothing else changes for you.

### Can I use it alongside Sidebery or Tree Style Tab?

Yes, but two tree-tab sidebars will compete for your attention. To move over, [import a Sidebery window](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-285/integrations/sidebery-import.md) as a parked context.

### What does parking a context keep?

Parking saves a context's tabs and closes its window. It keeps tab URLs, order, the tree, folding, pins, containers, notes, opening times and the selected tab. It doesn't keep back/forward history, scroll position or unsaved form drafts, so save drafts before you park. [Installation & Quick Start](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-285/getting-started/installation.md#what-a-saved-window-contains) has the full list.

## Troubleshooting

### Command+Shift+P opens a private window instead of the palette

Firefox keeps **Command+Shift+P** for **New Private Window**. The palette now opens with **Control+Shift+P** on macOS. If you set **Command+Shift+P** yourself, Firefox keeps your key: open **Settings → Shortcuts → Edit in Firefox** and assign the palette another one.

### Command+Shift+K opens GitHub's command palette, not Context Tree's

Context Tree no longer uses **Command+Shift+K**. The palette now opens with **Control+Shift+P** on macOS. If you set **Command+Shift+K** yourself, Firefox keeps your key: open **Settings → Shortcuts → Edit in Firefox** and assign the palette another one.

### Some tabs reopened as "Saved page" placeholders

Firefox doesn't let extensions open some pages, such as `about:` pages, `file://` files and other privileged URLs. Context Tree still saves these tabs, and when the context reopens, each one comes back in its place as a placeholder page showing the original title and URL. Click **Copy URL** and paste it into the address bar to open the page.

### The CLI says Firefox is not connected (exit code 3)

1. Run `context-tree doctor` (after the install script, `~/.local/bin/context-tree doctor` works even if that folder is not on your `PATH`). It checks the Firefox registration, the running host and your pairing, and says how to fix each problem.
2. Run `context-tree setup` again, the same way. This also replaces a registration left by an older version or by the old Python bridge.
3. Reload Context Tree in Firefox, or turn on **Let tools on this computer use Context Tree** in **Settings → Tools and agents**. The command palette has **Connect local clients** too.

### The CLI says it is not paired or not allowed (exit code 5)

The client has no token, its pairing is still waiting, or you revoked it. Run `context-tree pair` (or `context-tree pair NAME` for another client) and approve the code in **Settings → Tools and agents**. If the client may read but not change tabs, pair again with `--write`, or set it to **Ask first** there.

### I upgraded from the Python bridge

The `context-tree` command replaces the old Python bridge. Install it, run `context-tree setup` (this removes the old bridge's files from `~/.context-tree`), and pair each tool again. Then revoke the old grant under **Settings → Tools and agents → Read-only access**.

### My agent's batch was rejected

Firefox stops a batch if the tabs it touches changed after the agent proposed it, for example if you closed or moved one. This is expected. Ask the agent to read the tabs again and propose a fresh batch. Changes to other tabs in the same context don't matter.

### Something else?

[Open an issue on GitHub](https://github.com/pimlock/firefox-context-tree/issues).
