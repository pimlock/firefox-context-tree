<p align="center">
  <img src="extension/icon.svg" alt="Context Tree" width="84" height="84" />
</p>

<h1 align="center">Context Tree</h1>

<p align="center">
  <a href="https://github.com/pimlock/firefox-context-tree/actions/workflows/ci.yml"><img src="https://github.com/pimlock/firefox-context-tree/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <!-- Docs and Firefox Add-on badges will go here -->
</p>

<p align="center">
  Tree-style tabs and named windows for Firefox, with a keyboard-first command palette and an optional local command for the CLI, AI agents and Alfred.
</p>

<!-- Demo video recording will go here -->

## Why Context Tree?

Ever opened so many tabs that you couldn't find your way back? Ever wished an AI agent could just tidy them up for you?

That was my everyday browser: a code review, three docs pages for a half-fixed bug, last week's research rabbit hole, all flat in one window. Context Tree is what I built to get out of it. It works for me every day, and it may work for you too.

Context Tree treats each Firefox window as a **named context** backed by a collapsible **tab tree**:

- **Organize tabs as trees**: automatic opener hierarchy, folding, drag-and-drop, multi-select, pinning, unloading, per-tab notes, and branch undo.
- **Park and switch contexts**: name any window, **park** it (save its tabs and close it) when you switch tasks, and reopen it later. **Park & switch** parks one context and opens another in one step.
- **One unified command palette**: search open tabs, saved contexts, recently closed tabs, bookmarks, and commands from a single keyboard overlay.
- **Bring an AI agent (optional, macOS and Linux)**: ask your agent to "close all tabs with PRs that are already merged". It reads only the contexts you allow and proposes exact batches of changes, which you approve inside Firefox. One `context-tree` command is the native host, a CLI, an MCP server for agents, and the backend of an Alfred workflow. Each tool pairs with its own access.

## Install

Context Tree is distributed as a signed unlisted Firefox add-on with automatic updates:

1. Open [GitHub Releases](https://github.com/pimlock/firefox-context-tree/releases/latest) in Firefox and click the latest `.xpi` file — Firefox will download it and prompt to install. (Fallback: open `about:addons` → gear menu → **Install Add-on From File…** and select the downloaded `.xpi`.)
2. Open **Context Tree** from the Firefox sidebar and name your window.

For the CLI, AI agents and Alfred, install the `context-tree` command (macOS and Linux) and pair it:

```sh
brew install pimlock/tap/context-tree   # or: curl -fsSL https://raw.githubusercontent.com/pimlock/firefox-context-tree/main/scripts/install.sh | sh
context-tree install
context-tree pair
```

See [Command line & client pairing](https://pimlock.github.io/firefox-context-tree/integrations/cli-and-read-only/) and [Working with AI agents](https://pimlock.github.io/firefox-context-tree/integrations/agents/).

## Documentation & Contributing

- **[User docs](https://pimlock.github.io/firefox-context-tree/)** (source in [`docs/`](docs/src/content/docs/)): why Context Tree, quick start, core concepts, sidebar & palette guides, working with AI agents, Alfred, Sidebery import, reference, and FAQ.
- **Contributing** ([`CONTRIBUTING.md`](CONTRIBUTING.md)): local Firefox testing, automated checks, docs site setup, and releases. Internal engineering docs live in [`contribute/`](contribute/).

## Acknowledgments

Thank you to [Sidebery](https://github.com/mbnuqw/sidebery) and [Tree Style Tab](https://github.com/piroor/treestyletab) for the inspiration and years of daily use.

## License

Licensed under the [Apache License 2.0](LICENSE).
