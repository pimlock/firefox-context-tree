# FAQ & troubleshooting

> Common questions about Context Tree, and fixes for things that go wrong.

## General

### Does Context Tree send my data anywhere?

No. Context Tree makes no network requests and declares no data collection. Contexts, notes and action logs live in your Firefox profile. The optional bridge talks only to programs on your own machine.

### Which Firefox versions are supported?

Firefox 140 or newer, on any desktop platform. The CLI, Alfred workflow and agent bridge need macOS.

### Can I use it alongside Sidebery or Tree Style Tab?

Yes, but two tree-tab sidebars will compete for your attention. To move over, [import a Sidebery window](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-132/integrations/sidebery-import.md) as a parked context.

### What does parking a context keep?

Parking saves a context's tabs and closes its window. It keeps tab URLs, order, the tree, folding, pins, containers, notes, opening times and the selected tab. It doesn't keep back/forward history, scroll position or unsaved form drafts, so save drafts before you park. [Installation & Quick Start](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-132/getting-started/installation.md#what-a-saved-window-contains) has the full list.

## Troubleshooting

### Command+Shift+P opens a private window instead of the palette

Firefox keeps **Command+Shift+P** for **New Private Window**. The palette now opens with **Control+Shift+P** on macOS. If you set **Command+Shift+P** yourself, Firefox keeps your key: open **Settings → General → Edit in Firefox** and assign the palette another one.

### Command+Shift+K opens GitHub's command palette, not Context Tree's

Context Tree no longer uses **Command+Shift+K**. The palette now opens with **Control+Shift+P** on macOS. If you set **Command+Shift+K** yourself, Firefox keeps your key: open **Settings → General → Edit in Firefox** and assign the palette another one.

### Some tabs reopened as "Saved page" placeholders

Firefox doesn't let extensions open some pages, such as `about:` pages, `file://` files and other privileged URLs. Context Tree still saves these tabs, and when the context reopens, each one comes back in its place as a placeholder page showing the original title and URL. Click **Copy URL** and paste it into the address bar to open the page.

### The CLI says Firefox is not connected (exit code 3)

1. Run `uv run bridge/bridge.py install` again. This also replaces a registration left by an older build.
2. Reload Context Tree in Firefox.
3. Click **Connect local clients** in **Settings → Security → Local connection**, or run it from the command palette.

### My agent's batch was rejected

Firefox rejects a batch if the affected tabs changed after the agent proposed it, for example if you closed or moved one. This is expected. Ask the agent to read the tabs again and propose a fresh batch.

### Something else?

[Open an issue on GitHub](https://github.com/pimlock/firefox-context-tree/issues).
