# Alfred Workflow

> Browse and search your Firefox contexts from Alfred on macOS, switch to tabs, and propose changes you approve in Firefox.

The Alfred workflow browses your contexts and searches your tabs from Alfred on macOS. It uses the `context-tree` command and pairs as its own client, `alfred`, so you choose separately what Alfred may read.

## Setup

1. Install the `context-tree` command and register it with Firefox (see [Command line & client pairing](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-164/integrations/cli-and-read-only.md#install)):
   ```sh
   brew install pimlock/tap/context-tree
   context-tree install
   ```
2. Download `Firefox-Contexts.alfredworkflow` from the [latest release](https://github.com/pimlock/firefox-context-tree/releases/latest) and open it to import it into Alfred. To build it from a checkout instead, run `scripts/alfred.sh --open`.
3. Type `bw` in Alfred. The first time, it shows **Pair Alfred with Context Tree**. Press **Return**, and Alfred shows a pairing code.
4. In **Context Tree Settings → Security → Clients**, compare the code, choose which contexts Alfred may read, and click **Approve pairing**. You can also pair from a terminal with `context-tree pair --client alfred`.

The workflow looks for `context-tree` in `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, then your `PATH`. To use another binary, set the workflow variable `CONTEXT_TREE_BIN`.

## Keywords

| Keyword | Action |
| --- | --- |
| `bw` | Lists the contexts Alfred may read, open ones first, then parked ones. Type to filter by name. |
| `bwt` | Searches tab titles, URLs and notes across those contexts. |

In `bw`:

- On an open context, **Return** or **Tab** lists its tabs as a tree. **Command+Return** switches to its window.
- On a parked context, **Return** opens it. **Tab** lists its tabs.

In `bwt`, each result shows the tab's context and the tabs above it, its note (if Alfred may read notes), and when it was opened and last used.

## Tab actions

On any tab result:

- **Return** switches to the tab in Firefox, opening its context first if it is parked. If the tab has since closed, its URL opens in a new tab.
- **Command+Return** copies the URL.
- **Option+Return** closes the tab.
- **Tab** shows the tab's actions: **Switch to tab**, **Close tab**, **Move to…** (pick another context; the tabs under it move too), **Add note…** or **Edit note…**, **More info** (when it was opened and last used, its place in the tree, its note), and **Copy URL**.

Closing, moving and notes are changes. Alfred pairs read-only at first. The first time you pick a change, Alfred offers to ask Firefox for write access: press **Return**, and approve the new code in **Security → Clients** with **May propose changes to these contexts** ticked.

Each change is a batch like any other [action](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-164/integrations/actions.md). Unless you approve that kind of change automatically, Alfred shows a code in large type, and the change runs when you click **Approve and run now** in Firefox.

## Limitations

- Alfred sees only the contexts you allowed for the `alfred` client. Parked contexts appear only with **Allow reading saved contexts**, and notes only with **Allow reading tab notes**.
- Unnamed windows, private windows and non-web tabs do not appear.
- URLs have no query strings or fragments, so a reopened closed tab may land on a slightly different page.
