# Keyboard Shortcuts

> Complete keyboard reference for the sidebar tree, command palette, and global shortcuts.

Shortcuts below automatically match your operating system. On macOS, hover any symbol badge to see the full key names.

## Global shortcuts

View or customize these under **Settings → Shortcuts → Edit in Firefox**.

| Action | Default shortcut |
| --- | --- |
| Open **Contexts** | <kbd>Command+Shift+.</kbd> (macOS) / <kbd>Ctrl+Shift+.</kbd> (Windows/Linux) |
| Open **Command palette** | <kbd>Control+Shift+P</kbd> (macOS) / <kbd>Ctrl+Shift+,</kbd> (Windows/Linux) |
| **Search tabs** (opens the palette on **Tabs**) | Not assigned |
| **Toggle sidebar** (shows or hides the Context Tree sidebar) | Not assigned |

To assign a key to **Search tabs** or **Toggle sidebar**, click **Edit in Firefox** and press the keys in its field. Once set, the shortcut also appears beside the command in the palette.

**Toggle sidebar** affects only the current window. If another sidebar (such as Firefox's bookmarks) is open, Context Tree replaces it.

**Why the macOS palette shortcut uses Control instead of Command**

On macOS the palette key uses **Control**, not **Command**. Earlier versions used **Command+Shift+P**, which Firefox reserves for **New Private Window**, and then **Command+Shift+K**, which GitHub uses for its own command palette. If you never changed the shortcut, Firefox switches it to <kbd>Control+Shift+P</kbd> (macOS) / <kbd>Ctrl+Shift+,</kbd> (Windows/Linux) when Context Tree updates; any shortcut you set yourself stays as it is.

## Sidebar tab tree

The tab tree is a single stop in the Tab order. Press <kbd>/</kbd> while the sidebar has focus to jump to the search field, and press <kbd>Down</kbd> in the search field to move into the tree.

| Key | Action |
| --- | --- |
| <kbd>Up</kbd>, <kbd>Down</kbd>, <kbd>Home</kbd>, <kbd>End</kbd>, <kbd>Page Up</kbd>, <kbd>Page Down</kbd> | Move between visible tabs |
| <kbd>Right</kbd> | Expand a folded branch, or move to its first child |
| <kbd>Left</kbd> | Fold a branch, or move to the parent |
| <kbd>Enter</kbd> or <kbd>Space</kbd> | Show the tab (in selection mode, select or deselect it) |
| <kbd>Shift</kbd> + <kbd>Up</kbd>, <kbd>Down</kbd>, <kbd>Home</kbd>, <kbd>End</kbd>, <kbd>Page Up</kbd>, <kbd>Page Down</kbd>, or <kbd>Space</kbd> | Select a range of tabs |
| <kbd>Delete</kbd> | Close the tab, or the whole branch when folded |
| <kbd>Option+Shift+Up</kbd> (macOS) / <kbd>Alt+Shift+Up</kbd> (Windows/Linux) / <kbd>Option+Shift+Down</kbd> (macOS) / <kbd>Alt+Shift+Down</kbd> (Windows/Linux) | Move the tab and its branch before or after its sibling |
| <kbd>Option+Shift+Right</kbd> (macOS) / <kbd>Alt+Shift+Right</kbd> (Windows/Linux) / <kbd>Option+Shift+Left</kbd> (macOS) / <kbd>Alt+Shift+Left</kbd> (Windows/Linux) | Make the tab a child of the sibling above, or move it out of its parent |
| <kbd>Menu</kbd> or <kbd>Shift+F10</kbd> | Open the tab context menu (includes **Show note** / **Hide note** unless **Always show notes** is on) |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Leave selection mode |
| Letters | Jump to the next tab whose title starts with them |

Keyboard reordering (<kbd>Option+Shift</kbd> (macOS) / <kbd>Alt+Shift</kbd> (Windows/Linux) + arrows) follows the same rules as dragging: pinned tabs stay before unpinned tabs.

In the tab menu, <kbd>Up</kbd> and <kbd>Down</kbd> move between items and wrap around, <kbd>Home</kbd> and <kbd>End</kbd> jump to the first and last item, <kbd>Enter</kbd> chooses, and <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) closes the menu.

### Move to… dialog

The sidebar's **Move to…** dialog opens with its search field focused. Type to filter destination contexts with the same matching and [order](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-319/guides/command-palette.md#result-ordering) as the command palette. When the text isn't the name of an existing context, the list also offers **New context “…”**, which moves the tabs into a new context with that name.

| Key | Action |
| --- | --- |
| <kbd>Up</kbd>, <kbd>Down</kbd> | Move through destinations |
| <kbd>Enter</kbd> | Move to the highlighted destination |
| <kbd>Option+D</kbd> (macOS) / <kbd>Alt+D</kbd> (Windows/Linux) | Toggle **Include descendants** |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Close without moving |

### Tab note dialog

| Key | Action |
| --- | --- |
| <kbd>Command+Enter</kbd> (macOS) / <kbd>Ctrl+Enter</kbd> (Windows/Linux) | Save the note, wherever focus is in the dialog |
| <kbd>Enter</kbd> | Start a new line |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Close without saving |

## Command palette

| Key | Action |
| --- | --- |
| <kbd>Up</kbd>, <kbd>Down</kbd>, <kbd>Page Up</kbd>, <kbd>Page Down</kbd> | Move through results (long lists load more rows as you move down) |
| <kbd>Enter</kbd> | Choose the highlighted result |
| <kbd>Command+Enter</kbd> (macOS) / <kbd>Ctrl+Enter</kbd> (Windows/Linux) | **Switch** to a saved context, parking the current one |
| <kbd>Right</kbd> (cursor at end of query) | Open actions for the highlighted context or tab |
| <kbd>Left</kbd> or <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Step back from actions with your query intact |
| `@`, `>`, `#` (empty query) | Jump to **Contexts**, **Commands**, or **Tabs** (the current mode's prefix keeps the mode) |
| <kbd>Tab</kbd> / <kbd>Shift+Tab</kbd> | Switch modes (or expand a section in **All**) |
| <kbd>Backspace</kbd> (empty query) | Return to **All** |
| <kbd>Shift+Backspace</kbd> (macOS) / <kbd>Shift+Delete</kbd> (Windows/Linux) | Close the highlighted tab, park an open context, or delete a saved context |
| <kbd>Option+D</kbd> (macOS) / <kbd>Alt+D</kbd> (Windows/Linux) (while moving) | Toggle **Include descendants** |
| <kbd>Control+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) | Toggle **Bookmarks** search |
| <kbd>Control+Shift+1</kbd> (macOS) / <kbd>Ctrl+Shift+1</kbd> (Windows/Linux) | Toggle **Parked contexts** search |
| <kbd>Control+Shift+2</kbd> (macOS) / <kbd>Ctrl+Shift+2</kbd> (Windows/Linux) | Toggle **Recently closed tabs** search |

**How search toggle keys behave in other palette modes**

The search source keys toggle sources in **All** and **Tabs**. In other modes they do nothing, so on Windows and Linux <kbd>Control+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) doesn't open Firefox's bookmarks sidebar while the palette is open. Keys a text field uses still work in the field there, such as <kbd>Control+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) on macOS or a source key you set to select all.
