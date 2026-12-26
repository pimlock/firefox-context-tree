# Install & quick start

> Install Context Tree in Firefox, name your first window, switch between contexts from the keyboard, and hide Firefox's built-in tab bar.

By the end of this page you'll have Context Tree installed, a named window with a tab tree, and Firefox's built-in tab bar out of your way. It takes about two minutes and requires Firefox 140 or newer on desktop.

## Install

1. Open the [latest release on GitHub](https://github.com/pimlock/firefox-context-tree/releases/latest) in Firefox and click the `.xpi` file under **Assets**.
2. Click **Continue to Installation**, then **Add** when Firefox prompts you.

New versions install automatically.

**Firefox downloaded the `.xpi` file instead of prompting?**

Open `about:addons`, click the gear menu, choose **Install Add-on From File…**, and select the downloaded `.xpi` file.

**Check or change automatic update settings**

Automatic updates are enabled in Firefox by default. You can check or change this anytime in `about:addons` under the gear menu (**Update Add-ons Automatically**). While a page of Context Tree is open in a tab, such as Settings or a group page, an update waits until Firefox starts the next time.

## Quick start

After a fresh install, Context Tree opens **Getting started**: a few short steps, checked off as you do them. **Hide these steps** puts them away. To see them again, open **Settings → Getting started** or run **Getting started** in the command palette.

The same steps, in more detail:

1. **Open the sidebar.** Click the **Sidebars** button in Firefox's toolbar and choose **Context Tree**.

2. **Name your current window.** Click the pencil icon beside **Unnamed window** at the top of the sidebar, type a task name (for example, `Lisbon in May`), and press <kbd>Enter</kbd>.

3. **Open a child tab.** Hold <kbd>Command</kbd> (macOS) / <kbd>Ctrl</kbd> (Windows/Linux) and click a link. The new tab appears under the page you came from, so you can fold or close an entire research branch at once.

   [Image: A Firefox window named “Lisbon in May”. The sidebar shows its tabs as a tree, with places to stay nested under a city guide and two tab groups]

4. **Move a tab.** In the sidebar, drag a tab up or down, or drop it onto another tab to put it under that one.

5. **Put Firefox's own tabs away.** The sidebar already lists your tabs. See [Hide Firefox's built-in tab bar](#hide-firefoxs-built-in-tab-bar) below.

6. **Park the context, and bring it back.** Click **Park context** at the top of the sidebar and confirm. Context Tree saves the tabs and closes the window. To bring them back, click the Context Tree icon in Firefox's toolbar or press <kbd>Control+Command+J</kbd> (macOS) / <kbd>Alt+J</kbd> (Windows/Linux) to open **Contexts**. Type a few letters to filter your open and saved contexts:

   - Press <kbd>Enter</kbd> on an open context to focus its window, or on a saved context to reopen it in a new window.
   - Press <kbd>Command+Enter</kbd> (macOS) / <kbd>Ctrl+Enter</kbd> (Windows/Linux) on a saved context to **Switch** — saving your current window's tabs, closing it, and opening the one you picked.

   [Image: The Contexts popup below the toolbar button, with the current window, two other open contexts, three saved ones, and a preview of the tabs]

7. **Run any action from the command palette.** Press <kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux) (or click the terminal icon in the sidebar toolbar) to search open tabs, parked contexts, bookmarks, recently closed tabs, and every command.

> **Tip**
>
> Want different keys? Open [**Settings → Shortcuts**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-441/reference/settings.md#shortcuts) and click **Edit in Firefox**, or see the full [Keyboard shortcuts](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-441/guides/keyboard-shortcuts.md) reference.

## Hide Firefox's built-in tab bar

Once your tabs live in the Context Tree sidebar, Firefox's top tab bar duplicates every tab and takes up vertical space. The cleanest way to get it out of the way uses Firefox's built-in vertical tabs — no custom CSS required:

1. Right-click an empty spot in Firefox's tab bar and choose **Turn on Vertical Tabs**. This moves the tabs from the top into Firefox's sidebar. You can also search for **Vertical tabs** in Firefox's settings.
2. Collapse Firefox's built-in tab strip to a narrow icon rail by clicking the **Sidebars** button in the toolbar, or click the gear icon at the bottom of the sidebar (**Customize sidebar**) and choose **Hide tabs and sidebar** if you want the toolbar button to toggle it completely out of view.
3. Open **Context Tree** from the sidebar launcher. Your tree takes over the sidebar with the horizontal tab bar gone.

[Image: The same window with vertical tabs: Firefox’s own tabs are a narrow column of icons at the left edge, next to the Context Tree sidebar]

## What a saved window contains

When you save or park a context, Context Tree keeps:

- Tab URLs, order, and parent–child tree links
- Folding state, pinned tabs, container IDs, tab notes, and recorded opening times
- Firefox tab groups (names, colors, and member tabs) and the active tab

When you **Switch** to a saved context, Context Tree opens the destination window before closing the current one, so your current tabs stay safe if anything prevents reopening.

**What isn't saved (history, form drafts, split views)**

Reopening a parked context recreates its tabs. It does **not** preserve back/forward navigation history, scroll position, unsaved form drafts, or split views, so save any in-page drafts before parking a window.

**Supported pages & placeholder tabs**

Supported pages include HTTP/HTTPS pages, blank pages, the standard new-tab page, and top-level extension pages (reopened in the same Firefox profile with that extension installed). Pages Firefox doesn't let extensions open directly — such as `about:` pages and `file://` links — are saved too and come back as placeholder pages.

## Next steps

- [Learn the core concepts](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-441/getting-started/concepts.md): Contexts, parking, tab trees, and branches.
- [Master the command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-441/guides/command-palette.md): Search everything and act without leaving the keyboard.
- [Bring in an AI agent](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-441/integrations/agents.md): Let an agent tidy your tabs, with your approval.
- [Get to know the sidebar](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-441/guides/sidebar-and-contexts.md): Trees, groups, notes, and parking in detail.
