# Alfred

> Find and open contexts and tabs from Alfred on a Mac, and change them with your approval.

[Alfred](https://www.alfredapp.com) is a launcher for the Mac. With this workflow you find your contexts and tabs from anywhere on your Mac, without going to Firefox first.

## Set it up

1. Install the [`context-tree` command](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/integrations/cli-and-read-only.md#install):
   ```sh
   brew install pimlock/tap/context-tree
   context-tree setup
   ```
2. Download `Firefox-Contexts.alfredworkflow` from the [latest version](https://github.com/pimlock/firefox-context-tree/releases/latest) and open it. Alfred asks to import it.
3. Type `bw` in Alfred and press <kbd>Return</kbd> on **Pair Alfred with Context Tree**. Alfred shows a code.
4. In Firefox, open **Settings → Tools and agents** in Context Tree. Check that the code is the same, choose the contexts Alfred may see, and click **Approve**. If Firefox asks for its permission, click **Allow**.

Alfred has its own access, apart from your terminal and agents.

**Other ways to install and pair it**

- **From the source code:** run `scripts/alfred.sh --open`.
- **Pair it from a terminal:** run `context-tree pair alfred`.
- **If it can't find the program:** it looks in `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin` and your `PATH`. For another place, set the workflow variable `CONTEXT_TREE_BIN`.

## Keywords

| Type | To |
| --- | --- |
| `bw` | See the contexts that Alfred may read, open ones first. Type more to find one by name |
| `bwt` | Search their tabs by title, address and note |

On a **context**, <kbd>Tab</kbd> lists its tabs. <kbd>Return</kbd> does the same on an open one, and opens a parked one. <kbd>Option+Return</kbd> goes to the window of an open one.

Each **tab** in `bwt` shows its context, the tabs above it, its note, and when you opened and last viewed it. **couldn't load** marks a page that failed.

## What you can do with a tab

| Key | Action |
| --- | --- |
| <kbd>Return</kbd> | Go to it in Firefox. A parked context opens first. If the tab is gone, its address opens in a new tab |
| <kbd>Command+Return</kbd> | Copy the address |
| <kbd>Option+Return</kbd> | Close it |
| <kbd>Tab</kbd> | See what else you can do: move it with its child tabs, write a note, more information |

## Change tabs from Alfred

At first, Alfred can only read. The first time you close or move a tab, or write a note, it offers to ask for more. Press <kbd>Return</kbd>, and approve the new code in [**Settings → Tools and agents**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/reference/settings.md#what-each-tool-can-do) with **Ask first**.

After that, each change shows a code in large type and waits until you [approve it in Firefox](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/integrations/actions.md#approve-a-request). You can let Alfred make some kinds of changes [without asking](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/integrations/actions.md#for-one-tool).

**What Alfred doesn't show**

- Contexts you didn't allow. Parked ones need **Parked contexts too**, and notes need **Tab notes**.
- Unnamed and private windows, and tabs that aren't web pages.
- The part of an address after `?` or `#`. So a tab that is gone can open a slightly different page.
