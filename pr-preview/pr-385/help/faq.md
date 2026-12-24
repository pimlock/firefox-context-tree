# FAQ & troubleshooting

> Common questions about Context Tree, and fixes for things that go wrong.

## General

### Does Context Tree send my data anywhere?

No. Context Tree makes no network requests. Contexts, notes, and action logs stay in your Firefox profile.

The only way out is one you open yourself: programs on this computer that you pair, such as the `context-tree` command, an AI agent, or Alfred. They can read the addresses, titles, and notes of the tabs you allow. Firefox asks for your permission before the first one is paired, as *browsing activity* and *website content*. What such a program does with your tabs is up to it. For example, an AI agent usually sends them to its provider. See [what a client sees](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-385/integrations/cli-and-read-only.md#what-a-client-sees) and [how to take the permission back](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-385/integrations/cli-and-read-only.md#firefoxs-permission).

### Which Firefox versions are supported?

Firefox 140 or newer on desktop. The `context-tree` command (used by the CLI and AI agents) runs on macOS and Linux, and the Alfred workflow requires macOS. Windows is not supported yet.

### Why does Firefox say "Context Tree requires Container Tabs"?

Context Tree displays, opens, and imports tabs in Firefox containers. While an extension with that permission is installed, Firefox keeps **Use Container Tabs** enabled and shows that notice (Firefox does not allow requesting it lazily). If you don't use containers, nothing else changes.

### Can I use it alongside Sidebery or Tree Style Tab?

Yes, though two tree-tab sidebars will compete for your attention. To migrate, [import a Sidebery window](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-385/integrations/sidebery-import.md) as a parked context.

### What does parking a context keep?

Parking saves a context's tabs and closes its window. It preserves URLs, order, tree links, folding, pins, containers, notes, opening times, and the active tab. It does not preserve back/forward history, scroll position, or unsaved form drafts — save drafts before parking. See [Install & quick start](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-385/getting-started/installation.md#what-a-saved-window-contains) for the full list.

## Troubleshooting

### The palette shortcut opens a private window or GitHub's palette

The command palette now opens with <kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux).

**Why the old shortcuts changed, and how to rebind**

Earlier versions used <kbd>Command+Shift+P</kbd> (which Firefox reserves for **New Private Window**) and <kbd>Command+Shift+K</kbd> (which conflicts with GitHub's command palette), then <kbd>Control+Shift+P</kbd> (macOS) / <kbd>Ctrl+Shift+,</kbd> (Windows/Linux). If you bound a shortcut yourself, Firefox keeps your override: open **Settings → Shortcuts → Edit in Firefox** to assign another key.

### Some tabs reopened as "Saved page" placeholders

Firefox blocks extensions from opening privileged URLs such as `about:` pages and `file://` links. Context Tree still saves them and restores each one in place as a placeholder showing the original title and URL — click **Copy URL** and paste it into the address bar to open it.

### The CLI says Firefox is not connected (exit code 3)

Run `context-tree doctor` first to diagnose registration, host, and pairing issues.

**Step-by-step connection fix**

1. Run `context-tree doctor` (if you used the install script and `~/.local/bin` is not on your `PATH`, run `~/.local/bin/context-tree doctor`). Follow any fix it prints.
2. Re-run `context-tree setup` (the same way) to refresh the Firefox native-messaging registration and replace any entry left by an older version or the old Python bridge.
3. In Firefox, turn on **Let tools on this computer use Context Tree** in **Context Tree Settings → Tools and agents** (the command palette has **Connect local clients**). If it is already on, reload the extension.

### The CLI says it is not paired or not allowed (exit code 5)

The client has no token, its pairing is still pending, or it was revoked. Run `context-tree pair` (or `context-tree pair NAME`) and approve the code in [**Settings → Tools and agents**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-385/reference/settings.md#what-each-tool-can-do). If the client can read but not modify tabs, pair again with `--write` or set **Changes to tabs** to **Ask first** in Settings.

### A tool says Firefox does not allow Context Tree to share tabs

Firefox does not have your permission, because you have not given it yet or have taken it back. Open **Context Tree Settings → Tools and agents**, click **Allow in Firefox…**, and choose **Allow**. Your tools are still paired. See [Firefox's permission](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-385/integrations/cli-and-read-only.md#firefoxs-permission).

### My agent's batch was rejected

Firefox stops a batch if any tab it touches changed after the agent proposed it (for example, if you closed or moved one). Ask the agent to read the tabs again and propose a fresh batch. Changes to untouched tabs in the same context do not affect the batch.

**Upgrading from the old Python bridge**

The `context-tree` command replaces the old Python bridge. Install `context-tree`, run `context-tree setup` (which removes the old bridge's files from `~/.context-tree`), and pair each tool again. Then revoke the old grant under **Settings → Tools and agents → Read-only access**.

### Something else?

[Open an issue on GitHub](https://github.com/pimlock/firefox-context-tree/issues).
