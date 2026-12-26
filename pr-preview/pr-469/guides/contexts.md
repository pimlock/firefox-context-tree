# Contexts

> Name a window, park it and open it again, and what Context Tree saves on its own.

A context is a window with a name, and its tabs. This page is about naming, putting away and opening contexts, and about what is saved.

[Image: The sidebar of the context “Lisbon in May”: a context note at the top, tabs nested under a city guide, a note under a holiday flat, and the tab groups Flights and Food]

## Name a window

Click the pencil at the top of the sidebar, type a name, and press <kbd>Enter</kbd>. To change the name, click the pencil again.

To start with an empty window, run **New context** in the [command palette](https://pimlock.github.io/context-tree/pr-preview/pr-469/guides/command-palette.md).

**Where the name shows**

Firefox shows the name at the top of its sidebar. A window without a name has a row **Unnamed window** there instead, which you can also double-click.

Before Firefox 161, Firefox doesn't show the name reliably, so Context Tree always has a row of its own for it. With Firefox's older sidebar you then see the name twice.

## Park, open and switch

**Park** a context to put it away: click **Park context** (the box with a lid) at the top of the sidebar, or run **Park context** in the palette, and confirm. The tabs are saved and the window closes. A window without a name asks for one first.

**Open** it again from the list of contexts: click the Context Tree button in the toolbar, or press <kbd>Control+Command+J</kbd> (macOS) / <kbd>Alt+J</kbd> (Windows/Linux). The current tab and pinned tabs load at once. Other web pages load when you click their tab.

**Switch** parks this context and opens another in its place: in the same list, press <kbd>Command+Enter</kbd> (macOS) / <kbd>Ctrl+Enter</kbd> (Windows/Linux) on a parked context. The new window opens before the old one closes, so you never end up with none.

Firefox opens new windows without the sidebar. If it is missing, press <kbd>Control+Command+S</kbd> (macOS) / <kbd>Alt+Shift+L</kbd> (Windows/Linux).

> **Caution**
>
> Parking closes pages. Text that you typed into a page and didn't send is lost, so finish or copy it first.

If you'd rather not be asked each time, turn off [**Ask before parking a context**](https://pimlock.github.io/context-tree/pr-preview/pr-469/reference/settings.md#tabs-and-contexts).

## What is saved on its own

You don't have to save anything. While a context is open, Context Tree saves its tabs a few seconds after each change. If you close the window with its own ×, or quit Firefox, the context is still in your list.

There is one difference between the two ways to put a context away:

- **Park context** saves the tabs that are open, and no others.
- **Closing the window** also keeps some tabs you had closed: those that were there when you named the context or last parked it, and those you moved there with Context Tree. They come back when you open it. This way a tab that you closed by mistake isn't lost.

So if you cleaned up and want it to stay that way, park.

Context Tree doesn't save unnamed windows, and it doesn't work in private windows.

**How soon a change is saved**

Usually about half a second after it, and within 5 seconds while changes go on. A new page title alone, or which tab is selected, can take 15 seconds. If Firefox crashes, the last seconds can be missing.

A tab that you opened and closed again since you named or last parked the context leaves it for good. The same goes for an empty tab.

**A context without tabs**

A context stays in the list when its last tab is gone. If you close its tabs one by one, or as a tab group, it keeps only the tabs that also come back after closing the window (see above), and the last ones to close with it. If you close them all as one branch, or remove the last saved tab in the palette, it is empty.

An empty context opens with a blank tab. The first page you open there is saved.

### “This window is older than the saved context”

Firefox can bring back an old window of a context, for example with **Reopen Closed Window**, after you went on with the context in another one. The sidebar then says that this window is older.

While you only use the old window, the saved tabs stay as they are. New tabs in it are added to the context, but not the pages you open in its other tabs, or their order.

To go on with the saved tabs, close this window with its own × and open the context from the list.

To keep this window instead, park it. This replaces the saved tabs with the tabs in this window, with the pages they show here.

### “… saved tabs aren't open in this window”

This question comes when **Park context**, **Switch** or **Archive context…** would remove saved tabs that you didn't close: in an older window, or when Firefox didn't bring back every tab after a crash. It names them, also with **Ask before parking a context** turned off.

- **Open these tabs** brings them back into this window, and nothing is parked.
- **Cancel** changes nothing.
- **Park context** removes them from the context. You can't undo this.

## What a parked context keeps

| Kept | Not kept |
| --- | --- |
| Every tab's address and title, their order, and the tree | The history behind the Back button |
| Tab names and notes, and the note of the context | Text typed into a page, and how far you had scrolled |
| Pinned and collapsed tabs, and which tab was selected | Split views, and whether a tab was muted |
| Tab groups with their names, colors and notes | |
| The container of each tab | |
| When each tab was opened and last viewed | |

**Pages that Firefox doesn't let add-ons open**

Firefox's own pages, such as its settings, and files from your computer can't be opened by an add-on. They are saved too. When the context opens, a page named **Saved page** takes their place and shows the title and the address. Click **Copy URL** there and paste it into the address bar.

**When a context doesn't close or can't be parked**

- **A page asks whether to leave.** The tabs are saved already. Choose **Leave page**, and the window closes. If you stay, the window stays open and the sidebar tells you so.
- **A tab hasn't loaded yet.** Context Tree doesn't know its address, so it waits two seconds and then stops with a message that names the tab. Nothing is closed. Wait for the page or close the tab, then park again.
- **A page can't be reached.** Its tab keeps the title it had before.

## Archive

The archive is for contexts you are done with but may want again some day. An archived context keeps all its tabs. It shows only on the **Archive** page, and tools can't see it.

- **Archive a context:** run **Archive context…** in the palette, or right-click below the tabs in the sidebar. You can add a note about what it was. If it is open, its window closes. If two windows show the same context, both close and their tabs are archived together, with the pages of the newer window. When you restore it, it opens in one window.
- **Find it again:** run **Search archive** in the palette, or open **Archive** in Settings. You can search for names, notes and tabs, and open a single page without restoring the rest.
- **Get it back:** **Restore** makes it a parked context again, and **Restore and open** also opens it. If another context has its name now, it gets a number, as in **Trip (2)**.
- **Delete…** removes it for good.

[Image: The Archive page with a search field and two archived contexts, each with its note, its tabs, and buttons to restore or delete it]

## Delete a parked context

In the list of contexts, press <kbd>Right</kbd> on the context, or click **All actions** in the lower part. Then choose **Delete…** and confirm. This can't be undone.
