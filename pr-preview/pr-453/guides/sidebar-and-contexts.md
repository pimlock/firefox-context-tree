# Sidebar & Contexts

> Manage named windows, tab trees, multi-select, tab names, notes, sound, and the tab menu in the sidebar.

[Image: The sidebar of the context “Lisbon in May”: a context note at the top, tabs nested under a city guide, a note under a holiday flat, and the tab groups Flights and Food]

## Naming and parking contexts

Firefox's sidebar header shows the current window's context name. In an unnamed window, Context Tree adds an **Unnamed window** row below it with pencil and box icons beside it. Once the window has a name, those icons move next to the search box.

- **Name or rename**: Click the pencil icon, double-click **Unnamed window**, or run **Name this window** / **Rename this context** from the command palette. Type a name (for example, `Ancient trees` or `Q3 roadmap`) and press <kbd>Enter</kbd> to save or <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) to cancel.
- **New context**: Run **New context** from the command palette and type a name to open a new window saved under that name.
- **Saved while open**: An open context saves its tabs by itself, usually about half a second after a change, and within 5 seconds while changes continue or after a slow save. So closing its window with Firefox's own button keeps the latest tabs. (Changed page titles alone, and which tab is selected, can take up to 15 seconds.) A tab you close while the window stays open leaves the context, unless you had saved it yourself: tabs that were open when you named or last parked the context stay saved, and come back when you close the window that way and reopen the context. So does the last tab, whose closing closes the window. Parking saves only the tabs that are open.
- **Older window**: A window can be older than its context, for example when Firefox's **Reopen Closed Window** brings back a window after you saved the context in another one. The sidebar then says **This window is older than the saved context**. New tabs in that window are saved, but pages you open in its other tabs and their order aren't, so that the newer saved tabs stay as they are. To keep that window instead, park it: this replaces the context's saved tabs with the tabs in the window. If saved tabs aren't open in it, Context Tree first says how many and which ones would go, also for **Switch** and **Archive context…**, and with **Ask before parking** off.
- **Park context**: Parking saves the context's tabs and closes its window. Click the box icon or run **Park context** from the command palette, then confirm. In an unnamed window, Context Tree asks for a name first. Reopen the context anytime from the **Contexts** panel. Firefox opens its window without the sidebar, and doesn't let extensions change that; run **Toggle sidebar** in the command palette to show it.
  - To park without confirming, turn off [**Settings → Tabs and contexts → Ask before parking a context**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#tabs-and-contexts), or run **Don't ask before parking** in the command palette (**Ask before parking** turns it back on). Pages that warn before closing, such as an editor with unsaved changes, still ask; unsaved text in pages that don't warn is lost without this reminder.

**Sidebar header before Firefox 161**

Before Firefox 161, the new sidebar's header doesn't reliably show the context name, so Context Tree keeps its own name row in named windows too (and you can double-click it to rename). If you use Firefox's older sidebar style on those versions, you'll see the name twice.

**Edge cases when parking (unsaved pages, slow or unreachable tabs)**

- **Pages that ask whether to leave**: The command palette closes so you can see the prompt. Parking waits a few seconds for your answer; if the window is still open then, its tabs are already saved, and the sidebar says so (as does the palette the next time you open it there). After **Switch**, the window that stayed open comes back to the front. Choosing **Leave page**, even later, closes the window and parks the context; choosing **Stay on page** keeps both open.
- **Unreachable pages**: If a page can't be reached when you park, Context Tree saves the title the page had before instead of Firefox's error title (or the address if it never knew a title).
- **Tabs still waiting for a site**: A tab whose site has not answered yet has no address that Context Tree can save. Parking (and **Switch**) waits two seconds for it. If the page still doesn't show, nothing is saved or closed, and a message names the tab (as **New Tab** when you typed the address in a new tab). Wait for the page or close the tab, then park again.

**Restricted pages (`about:` and `file://` placeholders)**

Firefox doesn't let extensions open some pages, such as `about:` pages (Settings, Add-ons) and `file://` files. Context Tree still saves these tabs. When the context reopens, each one appears in its place in the tree as a placeholder page showing the original title and URL. Click **Copy URL** on the page (or choose **Copy URL** from the tab's menu or the command palette), then paste it into the address bar.

## Archive

Archive a context that you are done with for now but may want again. It is saved with all its tabs, and no longer shows up in the command palette, in **Move to…**, or to connected tools.

- **Archive**: Run **Archive context…** from the command palette, from a context's actions (<kbd>Right</kbd>), or from the [menu below the tabs](#menu-below-the-tabs). You can add or edit the context's note first, to remember what it was about. An open context's window closes, as when you park it.
- **Find**: Run **Search archive** from the command palette, or open **Archive** in the sidebar of Settings. The search covers context names and notes, and the titles, addresses and notes of their tabs. Click a tab to open its page in a new tab; the archive keeps it.
- **Restore**: **Restore** makes it a parked context again, and **Restore and open** also opens it. If another context took its name, a number is added, as in **Trip (2)**.
- **Delete…** removes it from the archive for good.

## Tree tabs and drag-and-drop

- **Automatic nesting**: Links opened in new tabs appear as children under their opener when Firefox exposes that relationship.
- **Aligned levels**: Tabs on the same level line up their site icons in one column (pinned tabs show their pin before the icon). A parent tab shows a small box on its icon: **−** while expanded, **+** while folded.
- **Fold and expand**: Click the box on the parent's icon—or click the active parent's row again—to fold or expand its branch. The command palette also has **Collapse child tabs** and **Expand child tabs**.
- **The current tab stays in view**: When you switch tabs outside the sidebar, for example with Firefox's shortcuts, the list scrolls just enough to show the tab, or the collapsed branch or group it is in. The sidebar also opens at the current tab. The list stays where it is while you search, drag, edit something, or select several tabs in the sidebar.
- **Pages that fail to load**: A tab whose page can't be reached keeps the title it had before, or shows its address if it never had one, with a warning triangle beside it. The triangle goes away when the page loads. You can still find the tab by its title, here and in the command palette. **Your tabs** shows the same title and triangle. A tab that crashed shows Firefox's own title instead.
- **Drag and drop**: Drag a tab to the top or bottom edge of another row to place it before or after that branch, or drop it in the middle to make it the last child. You can also drag a tab from one open window's sidebar into another window's sidebar—onto a row to place it there, or into the empty space below the tree to append it at root level. Its children move with it, and Firefox's tab bar keeps the same order as the tree.
- **Closing branches**: Closing a folded tab closes the parent and all of its descendants. Right-click any parent and choose **Close branch** to close the entire branch even while expanded.
- **Empty contexts**: When closing a branch closes every tab of a context's window, the context stays saved with no tabs until you undo it. Any other way of closing its last tabs keeps the tabs the context had saved: one by one in the sidebar or the palette's tab results, as a selection without a folded branch, or as a whole [tab group](#tab-groups). Removing the last tab of a saved context in the palette also leaves it empty. Opening an empty context gives you a new window with a blank tab, and the first pages you load there are saved in the context. The blank tab itself is not.

### Undo close branch

Run **Undo close branch** from the command palette to restore the latest branch with reopenable pages closed through Context Tree to its original context and position. It recreates tabs from their saved URLs and tree metadata (Firefox navigation history and in-page drafts are not restored). Once every tab of the branch is back, there is nothing left to undo and the palette no longer lists the command.

**How Undo close branch interacts with Firefox's Reopen Closed Tab and Window**

- Tabs of the branch that you already reopened with **Reopen closed tab** stay as they are, and the rest of the branch is restored around them.
- After an undo, **Reopen closed tab** and Firefox's **Reopen Closed Tab** no longer bring the branch back a second time.
- When the branch was every tab of its window, Firefox closed the window. The undo then restores the whole window, including tabs outside the branch that were selected and closed with it, and Firefox's **Reopen Closed Window** no longer opens a second copy; if you use **Reopen Closed Window** first, the branch is back and there is nothing left to undo. If you opened the empty context again in the meantime, the undo adds the tabs to that window and closes its blank tab if you haven't used it.
- If the context had saved tabs that weren't open when you closed the branch, they are saved again too, in their places, but not opened. Tabs you closed or removed since then stay gone.
- Either way, when a named context's window comes back, the restored tabs are saved in the context again, so closing the window later keeps them. They are saved right away, and again as their pages load and as you open more tabs. If the context changed after that window closed, for example because you opened it again, everything it has saved stays as it is: tabs, order, names, notes, and addresses. Only new tabs, and names, notes, and folding that you change in the window, are added. Pages you go to in its other tabs, and a new arrangement, are saved when you park the context.

## Tab groups

Context Tree shows Firefox's native tab groups. A group in the sidebar and in Firefox's tab bar is the same group, so its tabs, name, color, and collapsed state always match. Each group appears as a colored card in the sidebar, and the tabs inside it keep their tree.

- **Create a group**: Right-click a tab or selection and choose **Add to new group…** (child tabs come along), or click **Group…** in selection mode. A group created from inside a branch sits below that branch, and its tabs return when ungrouped.
- **Add tabs**: Drag a tab onto a group's name to make it the first tab in the group (or the last one if the group is collapsed), or to the group's bottom edge to put it at the end. The whole group lights up when the tab would join it at the top level. If only a tab in the group is highlighted, your tab would become its child.
- **Remove tabs**: Drag a tab out of the group. A line just above or below the group, with the group not lit up, marks a place outside it. A tab dragged into another window's sidebar leaves its group too, even as the only tab in it; drag the group's name to move the whole group.
- **Without dragging**: Use **Add to group…** and **Remove from group** in the tab menu or the command palette. <kbd>Option+Shift+Right</kbd> (macOS) / <kbd>Alt+Shift+Right</kbd> (Windows/Linux) also moves a tab into the group right above it.
- **Move a group**: Drag its name up or down, or into another window's sidebar. Choose **Move group to…** in its menu to move it to another context.
- **Collapse a group**: Click its name or its collapse button.
- **Group note**: Right-click the group's name and choose **Add group note…**. Click the note icon to toggle showing it under the name (**Always show notes** applies to group notes too; Firefox itself does not display the note).
- **Ungroup or close**: **Ungroup** removes the group and keeps its tabs open. **Close group** closes all of its tabs; run **Undo close branch** in the command palette to bring the group back. **Reopen closed tab** also puts a tab back in its group with the group's name, color, and note.

Right-click a group's name, or focus it and press <kbd>Shift+F10</kbd>, to rename it, change its color, or access group actions. The command palette offers the same commands for the group of the active tab or selection, plus **Add current tab to group…**.

Groups survive parking and reopening with their tabs, names, colors, and notes. Moving only some of a group's tabs to another context removes those tabs from the group. As in Firefox, pinned tabs can't be grouped and groups can't contain other groups.

## Split views

A tab in one of Firefox's split views has a small icon of two panes, with its own side filled. Hover over it to see which tab is on the other side. Search results in the command palette show the same icon.

Firefox keeps the two tabs next to each other, so Context Tree moves them together too: dragging, grouping, or moving one tab to another context takes the other one along. If the two tabs have different parents in the tree, only the one you drag gets a new parent. A tab that you drop between them goes after both. To swap the sides, drag one of the tabs to the other side of its neighbor.

To make or separate a split view, use Firefox's own tab menu. Split views need Firefox 149 or later and aren't kept when a context is parked.

## Container tabs

A tab in one of Firefox's containers shows the container's icon in its color; hover over it for the container name. With a high-contrast theme, which removes the colors, containers that share an icon also show the first letter of their name. Manage containers in Firefox by opening `about:preferences` and searching for **Containers**.

- **Open a tab in a container**: Right-click a tab, choose **New tab in container…**, and pick a container. New child tabs and duplicates stay in the original tab's container.
- **Change a tab's container**: Choose **Reopen in container…** in its menu, or **No container** to remove it. Because Firefox can't change the container of an open page in place, the page reloads without its navigation history while keeping its tree position, children, name, note, and group. **Reopen closed tab** brings the old tab back beside it (with its history, without the children).

Both commands are also in the command palette (for the active tab, the selection, or a tab's actions) whenever Firefox has containers configured.

**Reopening limits and deleted containers**

- Pages such as Firefox's settings and extension pages can't be reopened in a container.
- If a page asks whether to leave and you stay, nothing changes. A tab still waiting for its site stays as it is—try again once the page loads.
- If you delete a container in Firefox, saved tabs from that container reopen without a container. The window's sidebar (or the palette next time you open it there) reports how many tabs were affected; when a tool's approved batch opened them, the event log records it.

## Multi-select and moving tabs

- Click the selection icon beside the sidebar search field, or run **Select tabs in the sidebar** in the command palette, to select multiple tabs to group, move, close, reload, mute, unload, or copy.
- Click **Select visible** to select every tab the sidebar shows, for example the ones its search found. In the command palette, run **Select visible tabs**.
- Click a tab, then **Shift+click** another to select both and every visible tab between them; **Shift+click** again to adjust the range. Outside selection mode, **Shift+click** starts a range from the active tab.
- Right-click any row or selection to move the tab or branch to another named context.

By default, Context Tree moves tabs in the background. When the destination needs a new window, Firefox briefly shows it and then returns focus to the window you were in. To follow moved tabs instead, enable [**Settings → Tabs and contexts → Switch to the destination after moving tabs**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#tabs-and-contexts), or run the command of the same name (focusing the active tab if it moved, or the first selected tab otherwise).

## Narrow sidebar

Drag the sidebar's edge to make it narrower. Below about 270 pixels, tab titles get priority: age badges hide, and pinned tabs and selection-mode actions switch to icons. Hover over an icon for its name or over a row for the tab's age. Right-click a tab or selection for labeled actions, or open the command palette to see age badges.

## Tab menu

Right-click a tab, or focus it and press <kbd>Shift+F10</kbd>, to open its menu. The order follows Firefox's own tab menu, with **Close tab** in the last section, and it shows the [keys](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/keyboard-shortcuts.md#sidebar-tab-tree) that run an action straight from the tab list. The command palette has the same actions, for the active tab or for the tabs you selected in the sidebar. **Show note** and **Select tab** are in the palette while the sidebar is open:

- **New tab below**: Opens a new tab after the clicked tab and its branch at the same level (below a pinned tab, after the last pinned tab). In the palette, it opens after the last selected tab or the active tab.
- **Reload tab**: Reloads the page (an unloaded tab loads in the background).
- **Mute tab / Unmute tab**: Toggles a tab's sound, even while unloaded. When selected tabs have mixed states, the tab you right-click decides; the palette lists whichever command applies (or both when states differ). Playing tabs show a speaker icon and muted tabs show a crossed-out speaker—click the icon to toggle sound, including on pinned shortcuts.
- **Pin tab / Unpin tab**: Keeps pinned shortcuts fixed below the sidebar controls while you scroll. Because Firefox keeps pinned tabs first, a pinned tab can only be at the top level or under another pinned tab. Pinning a child moves it out of its branch, and its own children stay under it. Unpinning puts it back in its branch, unless you moved it or parked the context in between.
- **Duplicate tab**: Creates a sibling copy right after the tab's whole branch, in the sidebar and in Firefox's tab bar. The copy keeps the tab's navigation history, name, note, container, and tab group, but not its pin.
- **Unload tab**: Frees page memory while keeping the tab in its branch. Select multiple rows to unload them together. In the palette, select the tab in the sidebar first, or search for it and press <kbd>Right</kbd>. Unloaded tabs show a crescent marker and reload when selected (Firefox keeps the active tab loaded).
- **Reopen closed tab**: Restores the last tab closed in this window with its navigation history. You stay on the tab you are viewing, unless the one you closed was the current one. Choose it again for earlier tabs. Tabs closed together return in their original order.
- **New tab**: Click **+ New tab** after the last row, or run **New tab** from the command palette.

**Reload tab**, **Mute tab**, **Unload tab**, and **Duplicate tab** apply to every selected tab when you right-click one of them; they do not include hidden descendants of a folded tab.

**Bringing closed tabs back: Reopen closed tab vs. Undo close branch**

**Reopen closed tab** and Firefox's built-in **Reopen Closed Tab** shortcut (<kbd>Command+Shift+T</kbd> (macOS) / <kbd>Ctrl+Shift+T</kbd> (Windows/Linux)) share the same list of tabs closed in this window, newest first:

- After **Close branch**, **Reopen closed tab** restores tabs one by one (often children first, reattaching children once their parent returns), whereas Firefox's shortcut brings back the whole branch. Tabs reopened from Firefox's **History** menu behave like **Reopen closed tab**.
- [**Undo close branch**](#undo-close-branch) in the command palette rebuilds the latest closed branch in its context at once, and appears only while there is one to restore.
- Neither reopens closed windows or tabs from other windows—to find those, turn on [**Recently closed tabs**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/command-palette.md#search-toggles) in the command palette.

### Menu below the tabs

Right-click the empty space below the tabs, or the **+ New tab** button, for the actions of the whole window: **New tab**, **New tab in container…**, **Reopen closed tab**, **Select tabs**, **Name this window** or **Rename context**, the context note, **Park context**, and **Archive context…**. From the keyboard, focus **+ New tab** and press <kbd>Shift+F10</kbd>. The command palette has the same actions.

## Tab names, notes, and age

- **Names**: Right-click a tab and choose **Rename tab…** (or run **Rename tab…** in the command palette) to display your own label instead of the page title—handy for shortening pinned tabs. Custom names persist across title changes, navigation, moves, duplicates, and parking. Hover over a row to see the underlying page title; search works on both. Click **Use page title** (or save an empty name) to clear it.
- **Notes**: Choose **Add note** / **Edit note** from the tab menu or command palette, which uses the tab selected in the sidebar, or the active tab. Click a tab's note icon to toggle showing the note beneath its title. To show all notes automatically, enable [**Settings → Appearance → Always show notes**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#appearance) or run **Show all notes** in the command palette (**Hide all notes** turns it back off). A long note then shows three lines: click **more** under it to read the rest, and **less** to shorten it again. **Show full note** in the tab menu and the command palette does the same. Save an empty note to clear it. Notes persist across moves and parking.
- **Context note**: Click the note button at the top of the sidebar to write a note for the whole context. Once there is one, the button shows and hides it under the toolbar, and the pencil beside the note edits it. **Always show notes** keeps it open too.
- **Links in notes**: Click an `http://` or `https://` address in a note to open it in a new tab, or middle-click it to open it in the background. From the keyboard, choose **Open link in note** in the tab's menu or the command palette. A link from a tab's note opens as that tab's child, and one from a group's note opens in the group.
- **Age**: The sidebar and command palette show how long ago a tab was opened when Context Tree recorded its opening time. Hover over a row for the exact opened and last-viewed timestamps. Both timestamps survive moving, unloading, parking, and reopening. Older tabs without a recorded opening time show no badge. To hide badges, turn off [**Settings → Appearance → Show tab ages**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#appearance) or run **Hide tab ages** in the command palette (hovering still shows the timestamps).

## Appearance

Choose the row height, how branches fold, and whether lines, notes and tab ages show under [**Settings → Appearance**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#appearance). Open sidebars change at once.

## Your tabs

**Your tabs** summarizes your open tabs right now. Open it from the menu in **Settings** or run **Your tabs** in the command palette (Settings Home shows the same four counts):

- **Open tabs** and how many windows they span.
- **Loaded**: tabs currently held in memory by Firefox (the rest are unloaded and load when selected).
- **Duplicates**: extra copies of pages open more than once by exact URL (excluding blank and new-tab pages), listed with their tab and window counts.
- **New this week**: tabs opened in the last 7 days (excluding tabs without a recorded opening time).

**Open tabs by site** lists the ten sites with the most tabs. `github.com` breaks down by repository and kind (pull requests, issues, code, other pages), and `docs.google.com` breaks down by document type.

Counts reflect currently open tabs across all non-private windows (parked tabs and private windows are excluded). Everything is computed locally from tab addresses in Firefox—Context Tree never contacts any site—and updates live as you open and close tabs.
