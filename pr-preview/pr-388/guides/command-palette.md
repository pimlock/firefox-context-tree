# Command Palette

> Search contexts, tabs, bookmarks, recently closed tabs, and commands from one unified overlay.

The command palette searches contexts, tabs, and commands in one place.

[Image: The command palette with results for the word “park”: a context, a tab and commands, with a preview below]

- **Open Contexts**: <kbd>Control+Command+J</kbd> (macOS) / <kbd>Alt+J</kbd> (Windows/Linux)
- **Open Command palette**: <kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux), or click the palette icon beside the sidebar search field (opens on **All**)
- **Search tabs** (opens the palette on **Tabs**): <kbd>Control+Command+L</kbd> (macOS) / <kbd>Alt+L</kbd> (Windows/Linux)

Run **Go to previous tab**, or press <kbd>Control+Command+U</kbd> (macOS) / <kbd>Alt+U</kbd> (Windows/Linux), to return to the tab you viewed before this one in the current window. Do it again to come back.

You can also toggle common UI state directly from the palette: run **Toggle sidebar** to show or hide the Context Tree sidebar in the current window (or [use its shortcut](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-388/guides/keyboard-shortcuts.md#global-shortcuts)), **Hide tab ages** / **Show tab ages** for age badges, and **Show all notes** / **Hide all notes** for inline tab notes. The other settings of the sidebar are here too: **Show lines between tabs**, **Choose sidebar density…**, **Choose where new tabs open…**, and **Switch to the destination after moving tabs**.

New to Context Tree? Run **Getting started** for the [first steps](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-388/getting-started/installation.md#quick-start). While they show, **Hide getting started** puts them away.

> **Tip**
>
> To change any global shortcut, open [**Settings → Shortcuts → Edit in Firefox**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-388/reference/settings.md#shortcuts).

## Modes and prefixes

The tabs along the top choose what the palette searches: **All**, **Contexts**, **Commands**, or **Tabs**.

- Type `@`, `>`, or `#` in an empty search field to jump directly to **Contexts**, **Commands**, or **Tabs**. Typing the prefix of the mode you are already in keeps that mode, so `>rename` in **Commands** searches for "rename".
- Press <kbd>Tab</kbd> or <kbd>Shift+Tab</kbd> to cycle between modes.
- Press <kbd>Backspace</kbd> in an empty search field to return to **All**.
- In **All**, a few results of each kind appear; press <kbd>Tab</kbd> to expand every result of the highlighted kind.
- You can start typing before the palette finishes loading—results appear automatically once ready, and if you move the highlight while more results arrive, it stays on your chosen item.

The preview pane at the bottom shows details for the highlighted result: a context's branches and sizes, a tab's place in its tree, note, underlying page title (when renamed), and sound state, or the tabs a command will affect. Trees show up to three lines of each tab's note, except a note that the details already show. Drag its top edge to resize it, or double-click the edge to reset its height; the palette remembers your preference.

Running **Rename tab…** edits the name right in the search field—press <kbd>Enter</kbd> to save, or clear the field to revert to the page title (a group page imported from Sidebery always requires a name). It renames the active tab, or the single selected tab in the sidebar.

## Result ordering

- **Tabs**: Searches open tabs across windows by custom name, page title, URL, context name, or note, most recently viewed first. A tab counts as viewed while it is the active tab of the focused window. Speaker icons mark playing and muted tabs, and the preview shows when each tab was opened and last viewed.
- **Commands**: Frequently used commands rise to the top. While searching, a command with the words in its name comes before one that only has them in its description, and commands that close tabs are found by name only. Tab commands act on the current sidebar selection, or on the active tab when nothing is selected. Only applicable commands appear: **Pin tab** / **Unpin tab** and **Mute tab** / **Unmute tab** (both when selected tabs differ), **Add note…** / **Edit note…** and **Rename tab…** (for one tab), **Collapse child tabs** / **Expand child tabs** (while a target tab has child tabs), **Close branch** / **Move branch to…** (for one tab with child tabs), **Unload tab** (while a selected tab is loaded and not active), **Show note** / **Hide note**, **Select tab** / **Deselect tab** and **Select visible tabs** (while the sidebar is open), **Undo close branch** (only while a closed branch or group can be restored), [tab group](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-388/guides/sidebar-and-contexts.md#tab-groups) commands (while the active tab or selection is in one group), and [container](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-388/guides/sidebar-and-contexts.md#container-tabs) commands (while Firefox has containers). **Reopen closed tab** restores the last tab closed in the current window.
- **Contexts**: Lists the current window first, then other open contexts, then parked contexts—each group ordered by recent use. **Move to…** uses the same order and omits the context the tabs are already in. While searching, prefix matches come first. If you have no contexts yet, the palette offers **Name this window**: type a name and press <kbd>Enter</kbd> to fill the name field, then <kbd>Enter</kbd> again to save.

**Diacritics and Polish letter matching**

Polish letters are optional when searching: `lodz` also matches "Łódź", with the exact spelling first among equally good matches. Sidebar search, the **Move to…** dialog, and **Settings** search match the same way.

## Action drill-down

Press <kbd>Right</kbd> on a context or tab (with the cursor at the end of your query) to see every action available for it. Press <kbd>Left</kbd> or <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) to step back with your query intact.

- **Tabs**: **Go to tab**, **Move to…** (press <kbd>Command+D</kbd> (macOS) / <kbd>Ctrl+D</kbd> (Windows/Linux) or check **Include descendants** to move whole branches; type an unused name and choose **New context “…”** to move tabs into a new context), **Add to group…** (pick an existing group or type a new name), **Remove from group**, **Copy as Markdown**, notes, **Rename tab…**, pinning, **Mute tab**, **Reload tab**, **Duplicate tab**, **New tab below**, **Collapse child tabs** / **Expand child tabs**, **Unload tab**, **Close branch**, and **Close tab**.
- **Contexts**: **Open** (brings an open context's window to the front, or opens a saved one in a new window), **Switch** to a saved context (parks the current one first), move the current tab or sidebar selection into the context, **Rename**, **Copy all tabs as Markdown**, **Archive context…**, **Park context**, or **Delete…**.

As in the sidebar, **Close tab** (or <kbd>Command+X</kbd> (macOS) / <kbd>Ctrl+X</kbd> (Windows/Linux)) on a folded parent closes its entire branch. **Close branch** and **Close tab** keep the palette open and report how many tabs closed (pointing to **Undo close branch** after closing a branch). On a saved context's tab, **Remove from saved context** reports which context it was removed from.

### Closing from search

- **Close a tab**: Click **×** beside a tab result or press <kbd>Command+X</kbd> (macOS) / <kbd>Ctrl+X</kbd> (Windows/Linux) without leaving the palette. Holding the key closes only one tab. Closing an open parent reattaches its children to the nearest surviving ancestor.
- **Remove a tab from a saved context**: Click its **×** or choose **Remove from saved context** from its actions. The context stays parked, and there is no undo. Removing the last tab keeps the context, and the palette says that it is empty.
- **Park an open context**: Click **×** beside an open context or press <kbd>Command+X</kbd> (macOS) / <kbd>Ctrl+X</kbd> (Windows/Linux), then confirm **Park context** (or park immediately when **Ask before parking** is off). You can also run **Park context** to park the current window.
- **Delete a saved context**: Choose **Delete…** from its actions, then confirm the saved tab count. It has no key, so you can't do it by accident.

## Search toggles

Use the toggles at the bottom of the palette (in **All** and **Tabs**) to include extra sources without clearing your query. Each toggle starts off and remembers your choice.

| Source | Default shortcut | Behavior |
| --- | --- | --- |
| **Bookmarks** | <kbd>Command+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) | Matches titles, URLs, and folders; opens in a new tab in the current window. Firefox prompts for bookmarks permission on first use. |
| **Parked contexts** | <kbd>Command+P</kbd> (macOS) / <kbd>Ctrl+P</kbd> (Windows/Linux) | Searches tabs inside parked contexts; selecting one reopens its context and focuses the tab. |
| **Recently closed tabs** | <kbd>Command+R</kbd> (macOS) / <kbd>Ctrl+R</kbd> (Windows/Linux) | Searches up to 50 recently closed Firefox tabs; selecting one restores the tab and its navigation history. |

Change or clear these shortcuts in [**Settings → Search**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-388/reference/settings.md#search): click a shortcut and press the new keys, or press <kbd>Backspace</kbd> to clear it. Keys that the palette uses for its own actions can't be chosen.
