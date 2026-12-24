# Alfred Workflow

> Browse and search your Firefox contexts from Alfred on macOS, switch to tabs, and propose changes you approve in Firefox.

The Alfred workflow lets you browse contexts, search tabs, and propose tab changes from Alfred on macOS. It uses the `context-tree` command and pairs as its own client (`alfred`), so you control what Alfred may read separately from other tools.

## Setup

1. Install and set up the `context-tree` command (see [Command line & client pairing](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-415/integrations/cli-and-read-only.md#install)):
   ```sh
   brew install pimlock/tap/context-tree
   context-tree setup
   ```
2. Download `Firefox-Contexts.alfredworkflow` from the [latest release](https://github.com/pimlock/firefox-context-tree/releases/latest) and open it to import it into Alfred.
3. Type `bw` in Alfred. On first run it shows **Pair Alfred with Context Tree** — press <kbd>Return</kbd> to get a pairing code.
4. Open **Context Tree Settings → Tools and agents**, compare the code, choose which contexts Alfred may read, and click **Approve**. The first time, Firefox also asks for your permission: choose **Allow**.

**Build from source, pair from a terminal, or use a custom binary path**

- **Build from a checkout:** run `scripts/alfred.sh --open`.
- **Pair from a terminal:** run `context-tree pair alfred`.
- **Binary lookup:** the workflow checks `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, and then your `PATH`. To point it at another binary, set the workflow variable `CONTEXT_TREE_BIN`.

## Keywords

| Keyword | Action |
| --- | --- |
| `bw` | Lists the contexts Alfred may read (open ones first, then parked). Type to filter by name. |
| `bwt` | Searches tab titles, URLs, and notes across those contexts. |

In `bw`:

- **Open context:** <kbd>Return</kbd> or <kbd>Tab</kbd> lists its tabs as a tree; <kbd>Option+Return</kbd> switches to its window.
- **Parked context:** <kbd>Return</kbd> opens it; <kbd>Tab</kbd> lists its tabs.

In `bwt`, each result shows the tab's context and ancestor trail, its note (if Alfred may read notes), and when it was opened and last used. **couldn't load** marks a tab whose page failed to load.

## Tab actions

On any tab result:

- <kbd>Return</kbd> switches to the tab in Firefox, opening its context first if it is parked. If the tab has since closed, its URL opens in a new tab.
- <kbd>Command+Return</kbd> copies the URL.
- <kbd>Option+Return</kbd> closes the tab.
- <kbd>Tab</kbd> opens the tab's action menu: **Switch to tab**, **Close tab**, **Move to…** (pick another context; descendants move too), **Add note…** / **Edit note…**, **More info** (opened/last-used times, tree position, note), and **Copy URL**.

### Making changes from Alfred

Alfred pairs read-only by default. Closing tabs, moving tabs, and editing notes are write actions: the first time you pick one, Alfred offers to request write access. Press <kbd>Return</kbd>, then approve the new code in [**Settings → Tools and agents**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-415/reference/settings.md#what-each-tool-can-do) with **Changes to tabs** set to **Ask first**.

Each change runs as a normal [action batch](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-415/integrations/actions.md). Unless Alfred is allowed to run that action type automatically, Alfred shows a verification code in large type and the change runs once you click **Approve and run now** in Firefox.

**Limitations and scope rules**

- Alfred sees only the contexts you allowed for the `alfred` client. Parked contexts appear only when **Parked contexts too** is enabled, and notes only when **Tab notes** is enabled.
- Unnamed windows, private windows, and non-web tabs do not appear.
- URLs omit query strings and fragments, so reopening a closed tab may land on a slightly different page.
