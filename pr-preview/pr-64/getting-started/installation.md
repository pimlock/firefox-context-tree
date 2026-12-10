# Install & quick start

> Install Context Tree in Firefox, name your first window, and switch between contexts in about two minutes.

By the end of this page you'll have two named windows and you'll be able to jump between them from the keyboard. It takes about two minutes and needs Firefox 140 or newer.

Context Tree is signed by addons.mozilla.org as an unlisted (self-distributed) add-on. Firefox checks `https://pimlock.github.io/firefox-context-tree/updates.json` for new versions and installs them automatically.

The add-on ID is `context-tree@pimlock.github.io`, and its storage belongs to your Firefox profile.

## Install

1. Open [GitHub Releases](https://github.com/pimlock/firefox-context-tree/releases/latest) in Firefox and click the latest `.xpi` file. Firefox will download it and prompt to install the add-on. (If Firefox doesn't prompt automatically, open `about:addons`, click the gear menu, choose **Install Add-on From File…**, and select the downloaded `.xpi`.)
2. Open **Context Tree** from Firefox's sidebar menu.
3. Click the pencil beside **Unnamed window** at the top of the sidebar, enter a name, and press **Enter**. Repeat for a second window.
4. Open **Contexts** from the Firefox toolbar icon or press **Command+Shift+.** (**Ctrl+Shift+.** elsewhere). Type to filter contexts by name:
   - Press **Enter** on an open context to focus its window, or on a saved context to open it in a new window.
   - Press **Command+Enter** (**Ctrl+Enter** elsewhere) on a saved context to **Park & switch**, which parks your current named context (saves its tabs and closes its window) and opens the selected one.

> **Tip**
>
> To customize shortcuts, open **Settings → General** and click **Edit in Firefox**. If Firefox still uses **Command+Shift+P** for a private window, assign another shortcut there.

## What a saved window contains

When you save or park a context, Context Tree saves:

- Tab URLs, order, and parent links
- Folding state, pinned state, container IDs, tab notes, and recorded opening times
- The selected tab

Opening a parked context recreates its tabs. It does **not** preserve back/forward navigation history, scroll position, unsaved form drafts, native tab groups, or split views.

Supported page types include HTTP/HTTPS pages, blank pages, the standard new-tab page, and top-level extension pages (such as OneTab, reopened in the same Firefox profile with the owning extension installed). Save in-page drafts before parking a window.

When switching with **Park & switch**, Context Tree opens the destination before closing the source. If Firefox cannot recreate the target window, the source stays open. Pages Firefox doesn't let extensions open, such as `about:` pages and `file://` files, are saved too and come back as placeholder pages.

## Next steps

- [Learn the core concepts](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-64/getting-started/concepts.md): Contexts, parking, tab trees and branches.
- [Master the command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-64/guides/command-palette.md): Search everything, act without leaving the keyboard.
- [Bring in an AI agent](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-64/integrations/agents.md): Let an agent tidy your tabs, with your approval.
- [Coming from Sidebery?](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-64/integrations/sidebery-import.md): Import a window as a parked context.
