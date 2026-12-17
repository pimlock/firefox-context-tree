# Keyboard Shortcuts

> Complete keyboard reference for the sidebar tree, command palette, and global shortcuts.

## Global shortcuts

View or customize these under **Settings → Shortcuts → Edit in Firefox**.

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Open **Contexts** | **Command+Shift+.** | **Ctrl+Shift+.** |
| Open **Command palette** | **Control+Shift+P** | **Ctrl+Shift+,** |
| **Search tabs** (opens the palette on **Tabs**) | Not assigned | Not assigned |
| **Toggle sidebar** (shows or hides the Context Tree sidebar) | Not assigned | Not assigned |

On macOS the palette key uses the **Control** key, not **Command**. Earlier versions used **Command+Shift+P**, which Firefox keeps for **New Private Window**, and then **Command+Shift+K**, which GitHub uses for its own command palette. If you never changed the shortcut, Firefox switches it to **Control+Shift+P** when Context Tree updates. A key you set yourself stays as it is.

To give **Search tabs** or **Toggle sidebar** a key, click **Edit in Firefox** and press the keys in its field. Once set, the key also appears beside the command in the palette.

**Toggle sidebar** changes only the current window. If another sidebar is open, such as Firefox's bookmarks, Context Tree replaces it.

## Sidebar tab tree

The tab tree is a single stop in the Tab order. Press **/** while the sidebar has focus to jump to the search field, and press **Down** in the search field to move into the tree.

| Key | Action |
| --- | --- |
| **Up**, **Down**, **Home**, **End**, **Page Up**, **Page Down** | Move between visible tabs |
| **Right** | Expand a folded branch, or move to its first child |
| **Left** | Fold a branch, or move to the parent |
| **Enter** or **Space** | Show the tab. In selection mode, select or deselect it |
| **Shift** + **Up**, **Down**, **Home**, **End**, **Page Up**, **Page Down**, or **Space** | Select a range of tabs |
| **Delete** | Close the tab, or the whole branch when folded |
| **Alt+Shift+Up** / **Down** | Move the tab and its branch before or after its sibling |
| **Alt+Shift+Right** / **Left** | Make the tab a child of the sibling above, or move it out of its parent |
| **Menu** or **Shift+F10** | Open the tab context menu (includes **Show note** / **Hide note** unless **Always show notes** is on) |
| **Escape** | Leave selection mode |
| Letters | Jump to the next tab whose title starts with them |

**Alt+Shift** moves follow the same rules as dragging: pinned tabs stay before unpinned tabs.

In the tab menu, **Up** and **Down** move between items and wrap around, **Home** and **End** go to the first and last item, **Enter** chooses, and **Esc** closes the menu.

### Move to… dialog

The sidebar's **Move to…** dialog opens with its search field focused. Type to filter destination contexts with the same matching and [order](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-174/guides/command-palette.md#result-ordering) as the command palette. When the text isn't the name of an existing context, the list also offers **New context “…”**, which moves the tabs into a new context with that name.

| Key | Action |
| --- | --- |
| **Up**, **Down** | Move through destinations |
| **Enter** | Move to the highlighted destination |
| **Alt+D** | Toggle **Include descendants** |
| **Esc** | Close without moving |

### Tab note dialog

| Key | Action |
| --- | --- |
| **Command+Enter** (macOS) or **Ctrl+Enter** | Save the note, wherever focus is in the dialog |
| **Enter** | Start a new line |
| **Esc** | Close without saving |

## Command palette

| Key | Action |
| --- | --- |
| **Up**, **Down**, **Page Up**, **Page Down** | Move through results (long lists load more rows as you move down) |
| **Enter** | Choose the highlighted result |
| **Command+Enter** (**Ctrl+Enter** elsewhere) | **Park & switch** on a saved context |
| **→** (cursor at end of query) | Open actions for the highlighted context or tab |
| **←** or **Esc** | Step back from actions with your query intact |
| **@**, **>**, **#** (empty query) | Jump to **Contexts**, **Commands**, or **Tabs** (the current mode's prefix keeps the mode) |
| **Tab** / **Shift+Tab** | Switch modes (or expand a section in **All**) |
| **Backspace** (empty query) | Return to **All** |
| **Shift+Delete** (**Shift+Backspace** on Mac) | Close the highlighted tab, park an open context, or delete a saved context |
| **Alt+D** (while moving) | Toggle **Include descendants** |
| **Ctrl+B** | Toggle **Bookmarks** search (Control key on macOS too) |
| **Ctrl+Shift+1** | Toggle **Parked contexts** search |
| **Ctrl+Shift+2** | Toggle **Recently closed tabs** search |

The search source keys toggle sources in **All** and **Tabs**. In other modes they do nothing, so **Ctrl+B** doesn't open Firefox's bookmarks sidebar while the palette is open. Keys a text field uses still work in the field there, such as **Control+B** on macOS or a source key you set to select all.
