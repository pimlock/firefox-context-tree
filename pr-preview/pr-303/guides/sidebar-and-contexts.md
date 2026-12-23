# Sidebar & Contexts

> Manage named windows, tab trees, multi-select, tab names, notes, sound, and the tab menu in the sidebar.

## Naming and parking contexts

Firefox's header at the top of the sidebar shows the current window's context name. In an unnamed window, Context Tree adds an **Unnamed window** row below it, with the pencil and box icons beside it. Once the window has a name, those icons move next to the search box.

> **Note**
>
> Before Firefox 161, the new sidebar's header doesn't reliably show the context name, so Context Tree keeps its own name row in named windows too. If you use Firefox's older sidebar style on those versions, you'll see the name twice.

- **Name or rename**: Click the pencil icon, double-click **Unnamed window** (or, before Firefox 161, the context name), or run **Name this window** / **Rename this context** from the command palette. The name field opens above the search box. Press **Enter** to save (leaving the window open) or **Esc** to cancel.
- **New context**: Run **New context** from the command palette and type a name to open a new window saved under that name.
- **Park context**: Parking saves the context's tabs and closes its window. Click the box icon, or run **Park context** from the command palette, and confirm. In an unnamed window, both ask for a name first. Reopen the context anytime from the **Contexts** panel.
  - To park without the question, turn off **Settings → Tabs and contexts → Ask before parking a context**, or run **Don't ask before parking** in the command palette (**Ask before parking** turns it back on). Pages that warn before closing, such as an editor with unsaved changes, still ask. Unsaved text in pages that don't warn before closing is lost without this reminder.
  - If a page asks whether to leave, the command palette closes so you can see the question. Parking waits a few seconds for your answer; if the window is still open then, its tabs are already saved, and the window's sidebar says so, as does the palette the next time you open it there. After **Switch**, the window that stayed open comes back to the front. Choosing **Leave page**, even later, closes the window and parks the context. Choosing **Stay on page** keeps the window and the context open.
  - If a page can't be reached when you park, Context Tree saves the title the page had before, not Firefox's error title. If it never knew one, it saves the address.
  - A tab whose site has not answered yet has no address that Context Tree could save. Parking waits two seconds for it. If the page still doesn't show, nothing is saved or closed, and a message names the tab, as **New Tab** when you typed the address in a new tab: wait for the page or close the tab, then park again. **Switch** does the same.

Firefox doesn't let extensions open some pages, such as `about:` pages (for example Settings or Add-ons) and `file://` files. Context Tree still saves these tabs. When the context reopens, each one appears in its place in the tree as a placeholder page that shows the original title and URL. Click **Copy URL** on the page (or use **Copy URL** from the tab's menu or the command palette), then paste it into the address bar.

## Archive

Archive a context that you are done with for now but may want again. It is saved with all its tabs, and no longer shows up in the command palette, in **Move to…**, or to connected tools.

- **Archive**: Run **Archive context…** from the command palette, from a context's actions (**→**), or from the [menu below the tabs](#menu-below-the-tabs). You can add or edit the context's note first, to remember what it was about. An open context's window closes, as when you park it.
- **Find**: Run **Search archive** from the command palette, or open **Archive** in the sidebar of Settings. The search covers context names and notes, and the titles, addresses and notes of their tabs. Click a tab to open its page in a new tab; the archive keeps it.
- **Restore**: **Restore** makes it a parked context again, and **Restore and open** also opens it. If another context took its name, a number is added, as in **Trip (2)**.
- **Delete…** removes it from the archive for good.

## Tree tabs and drag-and-drop

- Links opened in new tabs appear as children under their opener when Firefox exposes that relationship.
- Click a branch arrow to fold or expand a subtree.
- **Drag and drop**: Drag a tab to the top or bottom edge of another row to place it before or after that branch, or drop it in the middle to make it the last child. You can also drag a tab from one open window's sidebar into another window's sidebar—onto a row to place it there, or into the empty space below the tree to append it at root level. Its children move with it, and Firefox's tab bar shows the tabs in the same order as the tree.
- **Closing branches**: Closing a folded tab closes the parent and all of its descendants. Right-click any parent and choose **Close branch** to close the entire branch even while expanded.

### Undo close branch

Run **Undo close branch** from the command palette to restore the latest branch with reopenable pages closed through Context Tree to its original context and position. It recreates tabs from their saved URLs and tree metadata (Firefox navigation history and in-page drafts are not restored). Tabs of the branch that you already reopened with **Reopen closed tab** stay as they are, and the rest of the branch is restored around them. After an undo, **Reopen closed tab** and Firefox's **Reopen Closed Tab** no longer bring the branch back a second time. When the branch was every tab of its window, Firefox closed the window, and after an undo its **Reopen Closed Window** no longer opens a second copy either; if you use **Reopen Closed Window** first, the branch is back and there is nothing left to undo. Either way, when the window of a named context comes back, the tabs that came back are saved in the context again, so closing the window later keeps them. Tabs you open after that are not saved when you close the window; park the context instead to keep them. Once every tab of the branch is back, there is nothing left to undo, and the palette no longer lists the command.

## Tab groups

Context Tree shows Firefox's own tab groups. A group in the sidebar and in Firefox's tab bar is the same group, so its tabs, name, color, and whether it is collapsed always match, whichever side you change. Each group is a colored card in the sidebar, and the tabs in it keep their tree.

- **Create a group**: Right-click a tab, or a selection, and choose **Add to new group…**. Child tabs come along. In selection mode, **Group…** does the same. A group made from inside a branch goes below that branch, and its tabs go back when you ungroup them.
- **Add or remove tabs**: Drag a tab onto a group's name, or beside a tab in the group. Drag it out to remove it. The tab's menu has **Add to group…** and **Remove from group**.
- **Move a group**: Drag its name up or down, or into another window's sidebar. **Move group to…** in its menu moves it to another context.
- **Collapse a group**: Click its name.
- **Group note**: Right-click the group's name and choose **Add group note…**. Click the note icon to show the note under the name. **Always show notes** applies to group notes too. Firefox itself does not show the note.
- **Ungroup** removes the group and keeps its tabs open. **Close group** closes them all; run **Undo close branch** in the command palette to bring the group back. **Reopen closed tab** also puts a tab back in its group, with the group's name, color, and note.

Right-click a group's name, or focus it and press **Shift+F10**, for its menu, which also renames the group and changes its color. The command palette has the same commands for the group of the active tab or selection, and **Add current tab to group…**.

Groups come back with their tabs, names, colors, and notes when you park and reopen a context. When you move only some of a group's tabs to another context, those tabs leave the group. As in Firefox, pinned tabs can't be in a group, and groups can't contain other groups.

## Container tabs

A tab in one of Firefox's containers shows the container's icon in its color. Hover over it for the name. Create, rename, and delete containers in Firefox: open its settings and search for **Containers**.

- **Open a tab in a container**: Right-click a tab, choose **New tab in container…**, and pick the container. A new child tab and a duplicate stay in the original tab's container.
- **Change a tab's container**: Choose **Reopen in container…** in its menu, or **No container** there to take it out. Firefox can't change the container of an open page, so the page loads again and starts without its history. The tab keeps its place, children, name, note, and group. **Reopen closed tab** brings the old one back beside it, with its history and without the children. If the page asks whether to leave and you stay, nothing changes. A tab that still waits for its site stays as it is, so try again when the page shows.

The command palette has both commands, for the active tab or the selection, and in a tab's actions. They are missing while Firefox has no containers. Pages such as Firefox's settings and extension pages can't be reopened in a container.

If you delete a container in Firefox, saved tabs that were in it open without a container. The window's sidebar says how many, or the palette the next time you open it there. When a tool's approved batch opened them, the event log says it.

## Multi-select and moving tabs

- Click the selection icon beside the sidebar search field, or choose **Select tabs in the sidebar** in the command palette, to select multiple tabs to group, move, close, reload, mute, unload, or copy.
- Click a tab, then **Shift+click** another to select both and every visible tab between them. **Shift+click** again to adjust the range. Outside selection mode, **Shift+click** starts a range from the active tab.
- Right-click any row (or selection) to move the tab or branch to another named context.

By default, Context Tree moves tabs in the background. When the destination needs a new window, Firefox shows it for a moment, and then the window you were in comes back to the front. To follow moved tabs, enable **Settings → Tabs and contexts → Switch to the destination after moving tabs** (focusing the active tab if it moved, or the first selected tab otherwise).

## Narrow sidebar

Drag the sidebar's edge to make it narrower. Below about 270 pixels, tab titles get the room: age badges are hidden, and pinned tabs and the actions of selection mode become icons. Hover over an icon for its name, or over a row for the tab's age. Right-click a tab or a selection for the same actions with their names, and look in the command palette for age badges.

## Tab menu

Right-click a tab, or focus it and press **Shift+F10**, to open its menu. The order follows Firefox's own tab menu, with **Close tab** in the last section. Most of these are also in the command palette, as commands and in a tab's actions:

- **New tab below**: Opens a new tab after the clicked tab and its branch, at the same level. Below a pinned tab, it opens after the last pinned tab. In the palette, it opens after the last selected tab, or after the active tab.
- **Reload tab**: Loads the page again. An unloaded tab loads in the background.
- **Mute tab / Unmute tab**: Turns a tab's sound off or on, also while it is unloaded. When the selected tabs differ, the tab you right-click decides: if it is muted, all of them are unmuted. The palette lists the command that applies, or both when the selected tabs differ. A tab that plays sound shows a speaker on its row, and a muted tab shows a crossed-out speaker; click it to mute or unmute that tab, as in Firefox's tab strip. Pinned shortcuts show the same icon.
- **Pin tab / Unpin tab**: Pinned shortcuts stay fixed below the sidebar controls while you scroll.
- **Duplicate tab**: Creates a sibling copy that keeps the tab's navigation history, name, and note.
- **Unload tab**: Frees page memory while keeping the tab in its branch. Select multiple rows to unload them together. Unloaded tabs show a crescent marker and reload when selected (Firefox keeps the active tab loaded).
- **Reopen closed tab**: Restores the last tab closed in this window, with its navigation history. Choose it again for the tab closed before that. Tabs you closed together in Context Tree go back to their original order. After **Close branch**, this brings the tabs back one by one, often children first. Each tab goes back to its place, and a child rejoins its parent when the parent is back; use [**Undo close branch**](#undo-close-branch) to restore the whole branch at once. Tabs reopened from Firefox's **History** menu come back the same way, and Firefox's own **Reopen Closed Tab** shortcut brings back the whole branch. It never reopens closed windows or tabs from other windows; to find those tabs, search [recently closed tabs](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-303/guides/command-palette.md#search-toggles) in the palette.
- **New tab**: Click **+ New tab** after the last row (or run **New tab** from the command palette) to open a new tab in the current window.

**Reload tab**, **Mute tab**, **Unload tab**, and **Duplicate tab** apply to every selected tab when you right-click one of them. They don't include the descendants of a folded tab.

**Bringing closed tabs back**: **Reopen closed tab** and Firefox's own **Reopen Closed Tab** key (**Command+Shift+T** on macOS, **Ctrl+Shift+T** elsewhere) use the same list of tabs closed in this window, newest first. After **Close branch**, **Reopen closed tab** brings the tabs back one at a time, while Firefox's key brings back the whole branch. [**Undo close branch**](#undo-close-branch) in the command palette rebuilds the latest closed branch in its context at once, and is listed only while there is one to restore. To find a tab closed in another window or longer ago, turn on [**Recently closed tabs**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-303/guides/command-palette.md#search-toggles) in the palette.

### Menu below the tabs

Right-click the empty space below the tabs, or the **+ New tab** button, for the actions of the whole window: **New tab**, **New tab in container…**, **Reopen closed tab**, **Select tabs**, **Name this window** or **Rename context**, the context note, **Park context**, and **Archive context…**. From the keyboard, focus **+ New tab** and press **Shift+F10**. The command palette has the same actions.

## Tab names, notes, and age

- **Names**: Right-click a tab and choose **Rename tab…**, or run **Rename tab…** in the command palette, to show your own name instead of the page title, for example a short name for a pinned tab. The name stays when the page changes its title or navigates. Hover over the row to see the page title, and search the sidebar or the palette by either one. To show the page title again, click **Use page title** in the dialog, or save an empty name. Renaming a [group page imported from Sidebery](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-303/integrations/sidebery-import.md) renames the page itself, so it always needs a name. Names stay with tabs when moved, duplicated, or parked and reopened.

- **Notes**: Right-click a tab and choose **Add note** or **Edit note**, or run **Add note…** or **Edit note…** in the command palette. Click a tab's note icon to toggle showing the note inside its row, under the title. To show every note without clicking, turn on **Settings → Appearance → Always show notes**, or run **Show all notes** in the command palette; the note icons and the menu's **Show note** / **Hide note** are then gone. **Hide all notes** turns it off again and hides every note. Save an empty note to clear it. Notes stay with tabs when moved or when a context is parked and reopened.
- **Age**: The sidebar and the command palette show a tab's age when Context Tree recorded its opening. Hover over the row for the exact date and time, and for when you last viewed the tab. Moving, unloading, parking, and reopening a saved context preserve both times. Older tabs without a recorded opening time have no age badge. To hide the badges, turn off **Settings → Appearance → Show tab ages**, or run **Hide tab ages** in the command palette; hovering a row still shows when the tab was opened.

## Appearance

Under **Settings → Appearance**, choose how dense the tab tree is and whether rows have dividers. Open sidebars change right away.

- **Show lines between tabs**: Draws a thin line above each tab in the tree. Off by default.
- **Density**: **Compact** has shorter rows and smaller text, so more tabs fit; **Comfortable** has taller rows and larger text. **Default** is the standard size.

## Your tabs

**Your tabs** shows where your open tabs stand right now. Open it from the menu in **Settings**, or run **Your tabs** in the command palette. Settings' Home shows the same four counts.

- **Open tabs**, and how many windows they are in.
- **Loaded**: tabs that Firefox holds in memory. The rest are unloaded and load when you select them.
- **Duplicates**: extra copies of pages that are open more than once, counted by exact address. Blank and new-tab pages are not counted. The page lists each such page with the number of tabs and windows it is in.
- **New this week**: tabs opened in the last 7 days. Tabs without a recorded opening time are not counted.

**Open tabs by site** lists the ten sites with the most tabs. `github.com` and `docs.google.com` open a breakdown: GitHub tabs by repository and by kind (pull requests, issues, code, other pages), Google Docs tabs by kind of document.

The page counts tabs that are open now, in every window. Parked tabs are not counted, and Context Tree never sees private windows. Everything is read from tab addresses on your computer; Context Tree does not contact the sites. The counts follow your tabs as you open and close them.
