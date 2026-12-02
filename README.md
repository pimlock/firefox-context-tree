<p align="center">
  <img src="extension/icon.svg" alt="Context Tree" width="84" height="84" />
</p>

<h1 align="center">Context Tree</h1>

<p align="center">
  <a href="https://github.com/pimlock/firefox-context-tree/actions/workflows/ci.yml"><img src="https://github.com/pimlock/firefox-context-tree/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <!-- Docs and Firefox Add-on badges will go here -->
</p>

<p align="center">
  Tree-style tabs and named windows for Firefox, with a keyboard-first command palette and an optional local CLI bridge.
</p>

<!-- Demo video recording will go here -->

## Why Context Tree?

Flat tab bars fall apart as soon as you juggle more than one project. You lose the hierarchy of which tab opened which, windows pile up unnamed, and closing a window means either losing your place or dumping everything into a folder of bookmarks you'll never reopen.

Context Tree treats each Firefox window as a **named context** backed by a collapsible **tab tree**:

- **Organize tabs as trees**: automatic opener hierarchy, folding, drag-and-drop, multi-select, pinning, unloading, per-tab notes, and branch undo.
- **Park and switch contexts**: name any window, **Save and close** it when you switch tasks, and reopen or **Save & replace** it later.
- **One unified command palette**: search open tabs, saved contexts, recently closed tabs, bookmarks, and commands from a single keyboard overlay.
- **Optional macOS CLI, Alfred & agent bridge**: pair read-only access to approved contexts, or propose exact batches of tab changes for explicit approval inside Firefox.

## Install

Context Tree is distributed as a signed unlisted Firefox add-on with automatic updates:

1. Open [GitHub Releases](https://github.com/pimlock/firefox-context-tree/releases/latest) in Firefox and click the latest `.xpi` file — Firefox will download it and prompt to install. (Fallback: open `about:addons` → gear menu → **Install Add-on From File…** and select the downloaded `.xpi`.)
2. Open **Context Tree** from the Firefox sidebar and name your window.

## Documentation & Contributing

- **User docs** ([`docs/`](docs/src/content/docs/)): installation, sidebar & contexts, command palette, keyboard shortcuts, CLI & approvals, Alfred workflow, Sidebery import, and API reference.
- **Contributing** ([`CONTRIBUTING.md`](CONTRIBUTING.md)): local Firefox testing, automated checks, docs site setup, and releases. Internal engineering docs live in [`contribute/`](contribute/).

## Acknowledgments

Thank you to [Sidebery](https://github.com/mbnuqw/sidebery) and [Tree Style Tab](https://github.com/piroor/treestyletab) for the inspiration and years of daily use.

## License

Licensed under the [Apache License 2.0](LICENSE).
