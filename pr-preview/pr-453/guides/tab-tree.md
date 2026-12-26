# The tab tree

> How tabs nest in the sidebar, and how to move, select, close and bring them back.

The sidebar shows the tabs of the window you are in. A link that you open in a new tab appears under the page it came from. Click a tab to go to it.

To find a tab, type in the search field at the top. It looks in this window only. The [command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/command-palette.md) searches all windows.

## Collapse a branch

A tab with child tabs has a small **−** or **+** on its icon. Click **−** to hide the child tabs, and **+** to show them again. You can also click the tab itself once more while you are viewing it.

Both can be changed in [**Settings → Appearance**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#appearance).

## Move tabs

Drag a tab to where you want it:

- **Between two tabs** to put it there.
- **Onto a tab** to make it a child of that tab.
- **Into the sidebar of another window** to move it there. Drop it below the last tab to put it at the end.

Its child tabs come along, and Firefox's own tab bar follows.

To move a tab to another context without dragging, right-click it and choose **Move tab to…** or **Move branch to…**. The context can be parked. Type a new name to make a new one. You stay where you are, unless you turn on [**Switch to the destination after moving tabs**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#tabs-and-contexts).

## Close tabs

Click the × of a tab. What happens to its child tabs depends on what you see:

- **They are shown:** they stay, and move up to the closed tab's parent. If you bring that tab back, they go under it again, unless you moved them elsewhere.
- **They are collapsed:** they close too.

To close a tab with everything under it at any time, right-click it and choose **Close branch**.

## Bring closed tabs back

| You want | Do this |
| --- | --- |
| To undo what you just closed in the sidebar | Press <kbd>Command+Z</kbd> (macOS) / <kbd>Ctrl+Z</kbd> (Windows/Linux) in the tab tree |
| The last tab you closed in this window, and then the one before | Right-click a tab and choose **Reopen closed tab** |
| The last branch or group you closed, all at once | Run **Undo close branch** in the palette |
| A tab from another window, or from a while ago | In the palette, turn on [**Recently closed**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/command-palette.md#search-in-more-places) and search for it |

**Reopen closed tab** also brings back the history behind the Back button. **Undo close branch** loads the pages again without it.

**How these work together with Firefox's own Reopen Closed Tab**

Firefox's **Reopen Closed Tab** (<kbd>Command+Shift+T</kbd> (macOS) / <kbd>Ctrl+Shift+T</kbd> (Windows/Linux)) and Context Tree's **Reopen closed tab** use the same list. After **Close branch**, Firefox's own brings back the whole branch, and Context Tree's one tab at a time. After **Undo close branch**, neither of them brings the branch back a second time.

**Undo close branch** is in the palette only while there is something to bring back. Tabs of the branch that are open again already stay as they are.

If the branch was the whole window, the undo opens the window again, with everything that closed with it. If you opened the context again meanwhile, the tabs go into that window. You can use Firefox's **Reopen Closed Window** instead. The tabs are saved in the context again either way.

If the context has changed since its window closed, what it has saved stays as it is, and the window only adds to it. See [“This window is older than the saved context”](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/contexts.md#this-window-is-older-than-the-saved-context).

## Select several tabs

Click a tab, then hold <kbd>Shift</kbd> and click another one: both and everything between them are selected. Or click the button with the check marks beside the search field, and then each tab you want.

With several tabs selected, buttons at the top let you copy, group, move or close them. The menu of a selected tab works for all of them. **Select visible** takes every tab the sidebar shows, for example what a search found.

## The tab menu

Right-click a tab to see what you can do with it.

[Image: The menu of a tab in the sidebar, with commands to open, move, rename, group and close it, and their keyboard shortcuts]

Most of it is what Firefox has too. These are special:

- **New tab below** opens a tab right after this one and its branch, on the same level. **New child tab** opens one under it.
- **Duplicate tab** makes a copy with the same history, name and note.
- **Unload tab** frees the memory of a page and keeps its tab. The page loads again when you click it. The tab you are viewing can't be unloaded.
- **Pin tab** puts the tab at the top of the sidebar, where it stays while you scroll. A pinned tab leaves its branch, and goes back there when you unpin it, unless you moved it or parked the context in between. Only a pinned tab can have another pinned tab under it.
- **Copy as Markdown** copies the title and address as a link, for apps that use Markdown.

The [command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/command-palette.md) has the same commands. There they work for the tabs selected in the sidebar, or for the tab you are viewing.

### The menu below the tabs

Right-click the empty space below the tabs for what concerns the whole window: a new tab, **Reopen closed tab**, the name and note of the context, **Park context** and **Archive context…**.

## What the marks mean

| Mark | Meaning |
| --- | --- |
| **−** or **+** on the icon | The tab has child tabs, shown or collapsed |
| **5m**, **2d** | How long ago the tab was opened. Hover over the tab for the exact time |
| A sheet of paper | The tab has a [note](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/names-and-notes.md). Click to read it |
| A crescent | The page is not loaded. Click the tab to load it |
| A speaker | The page plays sound. Click to mute it. Crossed out: it is muted |
| A triangle | The page couldn't be loaded. The tab keeps its last title |
| Two panes | The tab is in a [split view](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/groups-and-containers.md#split-views) |
| A colored icon beside the title | The tab is in a [container](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/groups-and-containers.md#containers) |

When you make the sidebar narrow, the ages hide and buttons turn into icons, so that the titles have room. Hover over an icon for its name.

When you change tabs outside the sidebar, the list scrolls to the tab you are viewing. It waits while you search, drag or select.
