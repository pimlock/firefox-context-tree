# Keyboard Shortcuts

> Complete keyboard reference for the sidebar tree, command palette, and global shortcuts.

Shortcuts below automatically match your operating system. On macOS, hover any symbol badge to see the full key names.

## Global shortcuts

View or customize these under [**Settings → Shortcuts → Edit in Firefox**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/reference/settings.md#shortcuts).

| Action | Default shortcut |
| --- | --- |
| Open **Contexts** | <kbd>Control+Command+J</kbd> (macOS) / <kbd>Alt+J</kbd> (Windows/Linux) |
| Open **Command palette** | <kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux) |
| **Search tabs** (opens the palette on **Tabs**) | <kbd>Control+Command+L</kbd> (macOS) / <kbd>Alt+L</kbd> (Windows/Linux) |
| **Toggle sidebar** | <kbd>Control+Command+S</kbd> (macOS) / <kbd>Alt+Shift+L</kbd> (Windows/Linux) |
| **Go to previous tab** (the tab you viewed before this one) | <kbd>Control+Command+U</kbd> (macOS) / <kbd>Alt+U</kbd> (Windows/Linux) |

**Go to previous tab** returns to the tab you viewed last in the same window. Press it again to come back. Every tab that was shown counts as viewed, also one you only passed through. Closed tabs are skipped, and an unloaded tab loads. This still works after Firefox restarts and in a context you parked and reopened. If there is no tab to go back to, nothing happens. To find a tab in another window, use **Search tabs**, which lists the most recently viewed first.

**Toggle sidebar** affects only the current window. If another sidebar (such as Firefox's bookmarks) is open, Context Tree replaces it.

On Windows and Linux, some default keys open a Firefox menu instead when Firefox runs in certain languages. **Settings → Shortcuts** then names the keys; choose **Edit in Firefox** there to set others. For example:

- **Contexts**: Estonian and Malay
- **Command palette**: Finnish and Hungarian
- **Search tabs** and **Toggle sidebar**: German and Dutch
- **Go to previous tab**: Spanish (Spain), Portuguese, and Danish

If two commands have the same key, for example after an update, only one of them works. **Settings → Shortcuts** then names both commands and the key; choose **Edit in Firefox** there to change one.

With a Cyrillic or Arabic keyboard layout, a menu can take other keys too, and Settings can't tell.

**The keys changed: what happens to mine**

Earlier versions opened **Contexts** with <kbd>Command+Shift+.</kbd> (macOS) / <kbd>Ctrl+Shift+.</kbd> (Windows/Linux) and the command palette with <kbd>Control+Shift+P</kbd> (macOS) / <kbd>Ctrl+Shift+,</kbd> (Windows/Linux), which websites such as Google Docs and GitHub also use. **Search tabs** and **Toggle sidebar** had no key.

When Context Tree updates, Firefox switches every key you never changed to the new one. A key you set yourself stays. To get an old key back, set it under **Edit in Firefox**.

## Sidebar tab tree

The tab tree is a single stop in the Tab order. The keys below work while a tab or group has focus.

| Key | Action |
| --- | --- |
| <kbd>Up</kbd>, <kbd>Down</kbd>, <kbd>Home</kbd>, <kbd>End</kbd>, <kbd>Page Up</kbd>, <kbd>Page Down</kbd> | Move between visible tabs |
| <kbd>Right</kbd> | Expand a folded branch, or move to its first child |
| <kbd>Left</kbd> | Fold a branch, or move to the parent |
| <kbd>Enter</kbd> or <kbd>Space</kbd> | Show the tab (in selection mode, select or deselect it) |
| <kbd>Shift</kbd> + <kbd>Up</kbd>, <kbd>Down</kbd>, <kbd>Home</kbd>, <kbd>End</kbd>, <kbd>Page Up</kbd>, <kbd>Page Down</kbd>, or <kbd>Space</kbd> | Select a range of tabs |
| <kbd>Backspace</kbd> (macOS) / <kbd>Delete</kbd> (Windows/Linux) | Close the tab, or the whole branch when folded |
| <kbd>Command+Z</kbd> (macOS) / <kbd>Ctrl+Z</kbd> (Windows/Linux) | Undo the close, if it was the last thing you did in the sidebar. You stay on the tab you are viewing, unless the one you closed was the current one. A single tab keeps its back and forward history, and several tabs or a branch come back without it. Closing the tab you are viewing with the keyboard or the row's menu keeps the focus in the tab list, unless its page takes long to close. Clicking **×** leaves the focus where it was, for example in the page, and the key then goes there. Undoing the close of the tab you were viewing also returns to the tab list, on its row. Undoing the close of another single tab moves the focus to the page, so <kbd>Command+Z</kbd> (macOS) / <kbd>Ctrl+Z</kbd> (Windows/Linux) then goes there. To bring back more tabs, press <kbd>Command+Shift+T</kbd> (macOS) / <kbd>Ctrl+Shift+T</kbd> (Windows/Linux) there |
| <kbd>Command+D</kbd> (macOS) / <kbd>Ctrl+D</kbd> (Windows/Linux) | Duplicate the tab |
| <kbd>Command+E</kbd> (macOS) / <kbd>Ctrl+E</kbd> (Windows/Linux) or <kbd>F2</kbd> | Rename the tab or group |
| <kbd>Command+I</kbd> (macOS) / <kbd>Ctrl+I</kbd> (Windows/Linux) | Add or edit the note |
| <kbd>Command+Shift+M</kbd> (macOS) / <kbd>Ctrl+Shift+M</kbd> (Windows/Linux) | Open **Move to…** |
| <kbd>Option+Shift+Up</kbd> (macOS) / <kbd>Alt+Shift+Up</kbd> (Windows/Linux) / <kbd>Option+Shift+Down</kbd> (macOS) / <kbd>Alt+Shift+Down</kbd> (Windows/Linux) | Move the tab and its branch before or after its sibling |
| <kbd>Option+Shift+Right</kbd> (macOS) / <kbd>Alt+Shift+Right</kbd> (Windows/Linux) / <kbd>Option+Shift+Left</kbd> (macOS) / <kbd>Alt+Shift+Left</kbd> (Windows/Linux) | Make the tab a child of the sibling above, or move it out of its parent |
| <kbd>Menu</kbd> or <kbd>Shift+F10</kbd> | Open the tab context menu (includes **Show note** / **Hide note**, or **Show full note** / **Show less of note** for a long note while **Always show notes** is on) |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Leave selection mode |
| Letters | Jump to the next tab whose title starts with them. Polish letters are optional: `lodz` finds “Łódź”. <kbd>Backspace</kbd> removes the last one, and closes no tab until 2 seconds later |

Keyboard reordering (<kbd>Option+Shift</kbd> (macOS) / <kbd>Alt+Shift</kbd> (Windows/Linux) + arrows) follows the same rules as dragging: pinned tabs stay before unpinned tabs, and never go under one.

In the tab menu, <kbd>Up</kbd> and <kbd>Down</kbd> move between items and wrap around, <kbd>Home</kbd> and <kbd>End</kbd> jump to the first and last item, <kbd>Enter</kbd> chooses, and <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) closes the menu.

**Duplicate** and **Move to…** apply to all selected tabs when you press them on one of these, as in the tab menu.

### Sidebar search

| Key | Action |
| --- | --- |
| <kbd>/</kbd> or <kbd>Command+F</kbd> (macOS) / <kbd>Ctrl+F</kbd> (Windows/Linux) | Jump to the search field from anywhere in the sidebar |
| <kbd>Enter</kbd> | Open the first match |
| <kbd>Down</kbd> | Move into the tree |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Clear the search |

### Move to… dialog

The sidebar's **Move to…** dialog opens with its search field focused. Type to filter destination contexts with the same matching and [order](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/command-palette.md#result-ordering) as the command palette. When the text isn't the name of an existing context, the list also offers **New context “…”**, which moves the tabs into a new context with that name.

| Key | Action |
| --- | --- |
| <kbd>Up</kbd>, <kbd>Down</kbd> | Move through destinations |
| <kbd>Enter</kbd> | Move to the highlighted destination |
| <kbd>Command+D</kbd> (macOS) / <kbd>Ctrl+D</kbd> (Windows/Linux) | Toggle **Include descendants** |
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
| <kbd>Left</kbd> (cursor at start of query) | Step back from actions with your query intact |
| <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) | Close the palette from anywhere, without saving a name or note you are typing. To step back instead, choose the name of the previous step at the top: press <kbd>Shift+Tab</kbd>, then <kbd>Enter</kbd> |
| `@`, `>`, `#` (empty query) | Jump to **Contexts**, **Commands**, or **Tabs** (the current mode's prefix keeps the mode) |
| <kbd>Tab</kbd> / <kbd>Shift+Tab</kbd> | Switch modes (or expand a section in **All**) |
| <kbd>Backspace</kbd> (empty query) | Return to **All** |
| <kbd>Command+X</kbd> (macOS) / <kbd>Ctrl+X</kbd> (Windows/Linux) | Close the highlighted tab or park the highlighted open context (cuts when text is selected) |
| <kbd>Command+D</kbd> (macOS) / <kbd>Ctrl+D</kbd> (Windows/Linux) | Duplicate the highlighted tab, or toggle **Include descendants** while moving |
| <kbd>Command+E</kbd> (macOS) / <kbd>Ctrl+E</kbd> (Windows/Linux) or <kbd>F2</kbd> | Rename the highlighted tab or context |
| <kbd>Command+I</kbd> (macOS) / <kbd>Ctrl+I</kbd> (Windows/Linux) | Add or edit its note |
| <kbd>Command+Shift+M</kbd> (macOS) / <kbd>Ctrl+Shift+M</kbd> (Windows/Linux) | Open **Move to…** for the highlighted tab |
| <kbd>Command+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) | Toggle **Bookmarks** search |
| <kbd>Command+P</kbd> (macOS) / <kbd>Ctrl+P</kbd> (Windows/Linux) | Toggle **Parked contexts** search |
| <kbd>Command+R</kbd> (macOS) / <kbd>Ctrl+R</kbd> (Windows/Linux) | Toggle **Recently closed tabs** search |

The keys for one result also work in its list of actions, which shows them. Deleting a parked context, or removing a tab from one, has no key: choose it from that list. On macOS, <kbd>Control+N</kbd> and <kbd>Control+P</kbd> also move through results.

**Older keys, and search keys you changed**

<kbd>Shift+Backspace</kbd> with an empty search field and <kbd>Shift+Delete</kbd> still close and park. For a few more releases, <kbd>Option+D</kbd> (macOS) / <kbd>Alt+D</kbd> (Windows/Linux) toggles **Include descendants**, and <kbd>Control+Shift+1</kbd> (macOS) / <kbd>Ctrl+Shift+1</kbd> (Windows/Linux) and <kbd>Control+Shift+2</kbd> (macOS) / <kbd>Ctrl+Shift+2</kbd> (Windows/Linux) toggle **Parked contexts** and **Recently closed tabs** unless you gave them other keys.

Search keys you chose in [**Settings → Search**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/reference/settings.md#search) stay. If the palette now uses one for an action, that search gets its default key instead, and Settings says so. If you had already given a new default key to another search, the search it belongs to keeps its old key.

**How search toggle keys behave in other palette modes**

The search source keys toggle sources in **All** and **Tabs**. In other modes they do nothing, and Firefox doesn't act on them either: <kbd>Command+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) doesn't open its bookmarks sidebar while the palette is open. A source key that a text field also uses, such as one you set to select all, works in the field there.
