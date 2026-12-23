# Command Palette

> Search contexts, tabs, bookmarks, recently closed tabs, and commands from one unified overlay.

The command palette searches contexts, tabs, and commands in one place.

- Open **Contexts**: **Command+Shift+.** on macOS (**Ctrl+Shift+.** elsewhere)
- Open **Command palette**: **Control+Shift+P** on macOS (**Ctrl+Shift+,** elsewhere), or click the palette icon beside the sidebar search field (opens on **All**)
- **Search tabs**: opens the palette on **Tabs**. It has no key until you set one under **Settings → Shortcuts → Edit in Firefox**

To show or hide the Context Tree sidebar in the current window, run **Toggle sidebar**. You can also [give it a key](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/guides/keyboard-shortcuts.md#global-shortcuts). To show or hide the tab age badges in the sidebar and the palette, run **Hide tab ages** or **Show tab ages**. To show every tab note in the sidebar, or go back to showing them one by one, run **Show all notes** or **Hide all notes**.

> **Tip**
>
> To use a different key, open **Settings → Shortcuts → Edit in Firefox**.

## Modes and prefixes

The tabs along the top choose what the palette searches: **All**, **Contexts**, **Commands**, or **Tabs**.

- Type `@`, `>`, or `#` in an empty search field to jump directly to **Contexts**, **Commands**, or **Tabs**. The prefix of the mode you are in keeps that mode, so `>rename` in **Commands** searches for "rename".
- Press **Tab** or **Shift+Tab** to cycle between modes.
- Press **Backspace** in an empty search field to return to **All**.
- You can start typing before the palette has finished loading. The results appear by themselves once it has. When more results arrive later, a highlight you have moved stays on its result.
- In **All**, a few results of each kind appear; press **Tab** to expand every result of the highlighted kind.

The preview pane at the bottom shows the highlighted result: a context's branches and sizes, a tab's place in its tree, its note, its page title when it has a name, and whether it plays sound or is muted, or the tabs a command will affect. Drag its top edge to make it taller or shorter, or double-click the edge to reset its height. The palette remembers the height.

**Rename tab…** edits the name in the search field: press **Enter** to save, or clear the field to show the page title again (a group page imported from Sidebery always needs a name). The **Rename tab…** command names the active tab, or the one selected tab in the sidebar.

## Result ordering

- **Tabs**: Searches open tabs across windows by name, page title, URL, context name, or note, most recently viewed first. A tab counts as viewed while it is the active tab of the focused window. As in the sidebar, a speaker marks a tab that plays sound, crossed out when it is muted. The preview shows when each tab was opened and last viewed.
- **Commands**: Frequently used commands rise to the top. Tab commands operate on the current sidebar selection, or on the active tab when nothing is selected. **Reopen closed tab** restores the last tab closed in the current window. Only the commands that apply are listed: **Pin tab** or **Unpin tab** and **Mute tab** or **Unmute tab** (both when the selected tabs differ), **Add note…** or **Edit note…**, **Collapse child tabs** or **Expand child tabs** while a target tab has child tabs, **Undo close branch** only while there is a closed branch or group to restore, and the [tab group](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/guides/sidebar-and-contexts.md#tab-groups) commands, such as **Rename group…** and **Close group**, only while the active tab or the selection is in one group. **New tab in container…** and **Reopen in container…** are listed while Firefox has [containers](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/guides/sidebar-and-contexts.md#container-tabs).
- **Contexts**: Lists the current window first, then other open contexts, then parked contexts. Open and parked contexts are each ordered by recent use. **Move to…** uses the same order and leaves out the context the tabs are in. When you search, names that start with your query come first. Until you have a context, it offers **Name this window**: type a name and press **Enter** to carry it to the name field, then **Enter** again to save it.

Polish letters are optional: `lodz` also finds "Łódź". Matches spelled the way you typed them come first. The sidebar's search, its **Move to…** dialog, and the search in **Settings** ignore Polish letters the same way.

## Action drill-down

Press **→** on a context or tab (with the cursor at the end of your query) to see everything you can do with it. Press **←** or **Esc** to step back with your query intact.

- **Tabs**: **Go to tab**, **Move to…** (press **Option+D** on macOS, **Alt+D** elsewhere, or check **Include descendants** to move whole branches; type a name no context uses yet and choose **New context “…”** to move the tabs into a new context), **Add to group…** (choose a group, or type a name for a new one), **Remove from group**, **Copy as Markdown**, notes, **Rename tab…**, pinning, **Mute tab**, **Reload tab**, **Duplicate tab**, **New tab below**, **Collapse child tabs** or **Expand child tabs**, **Unload tab**, **Close branch**, and **Close tab**. As in the sidebar, **Close tab** (or **Shift+Delete**) on a folded parent closes its whole branch. **Close branch** and **Close tab** keep the palette open and say how many tabs closed; after a branch closes, the message points to **Undo close branch**. On a saved context's tab, **Remove from saved context** says which context the tab was removed from.
- **Contexts**: Switch or open, **Park & switch**, move the current tab or sidebar selection into the context, **Rename**, **Copy all tabs as Markdown**, **Park context**, or **Delete permanently…**.

### Closing from search

- Click **×** beside a tab result (or press **Shift+Delete** / **Shift+Backspace**) to close it without leaving the palette. Holding the key closes only one. For an open tab, the palette then says how many tabs closed. On a saved context's tab, this removes the tab without opening the context, and the palette says which context it was removed from. There is no undo for this. Closing a parent keeps its children attached to the nearest surviving ancestor.
- Click **×** beside an open context (or press **Shift+Delete** / **Shift+Backspace**) and confirm **Park context** to save its tabs and close its window. With **Ask before parking** turned off, it parks right away. A repeated Shift+Delete right after parking does nothing, so it can't turn into **Delete permanently**. To park the current window, you can also run the **Park context** command.
- On a saved context, press **Shift+Delete** or choose **Delete permanently…** to remove it after confirming the saved tab count.

## Search toggles

Use the toggles at the bottom of the palette (in **All** and **Tabs**) to include additional sources without clearing your query. Each toggle starts off and remembers your choice.

| Source | macOS | Windows / Linux | Behavior |
| --- | --- | --- | --- |
| **Bookmarks** | **Control+B** | **Ctrl+B** | Matches titles, URLs, and folders; opens in a new tab in the current window. Firefox prompts for bookmarks permission on first use. |
| **Parked contexts** | **Control+Shift+1** | **Ctrl+Shift+1** | Searches tabs inside parked contexts; selecting one reopens its context and focuses the tab. |
| **Recently closed tabs** | **Control+Shift+2** | **Ctrl+Shift+2** | Searches up to 50 recently closed Firefox tabs; selecting one restores the tab and its navigation history. |

These are the default shortcuts. Change or clear them in **Settings → Search**: click a shortcut, then press the new keys, or Backspace to clear it.
