# Install & quick start

> Install Context Tree in Firefox, name your first window, switch between contexts from the keyboard, and hide Firefox's built-in tab bar.

By the end of this page you'll have Context Tree installed, a named window with a tab tree, and Firefox's built-in tab bar out of your way. It takes about two minutes and requires Firefox 140 or newer on desktop.

## Install

1. Open the [latest release on GitHub](https://github.com/pimlock/firefox-context-tree/releases/latest) in Firefox and click the `.xpi` file under **Assets**.
2. Click **Continue to Installation**, then **Add** when Firefox prompts you.

If Firefox downloads the `.xpi` file instead of prompting, open `about:addons`, click the gear menu, choose **Install Add-on From File…**, and select the downloaded file.

New versions install automatically as long as automatic updates are enabled in Firefox. You can check or change this anytime in `about:addons` under the gear menu (**Update Add-ons Automatically**, enabled by default).

## Quick start

1. **Open the sidebar.** Click the **Sidebars** button in Firefox's toolbar and choose **Context Tree**.

2. **Name your current window.** Click the pencil icon beside **Unnamed window** at the top of the sidebar, type a task name (for example, `Ancient trees`), and press <kbd>Enter</kbd>.

   As you open links in new tabs, Context Tree nests them under the page you came from so you can fold or close an entire research branch at once.

   [Image: Context Tree sidebar showing a named window "Ancient trees" with nested Wikipedia tabs and a Bonsai tab group]

3. **Switch or park contexts from the keyboard.** Click the Context Tree icon in Firefox's toolbar or press <kbd>Command+Shift+.</kbd> (macOS) / <kbd>Ctrl+Shift+.</kbd> (Windows/Linux) to open **Contexts**. Type a few letters to filter your open and saved contexts:

   - Press <kbd>Enter</kbd> on an open context to focus its window, or on a saved context to reopen it in a new window.
   - Press <kbd>Command+Enter</kbd> (macOS) / <kbd>Ctrl+Enter</kbd> (Windows/Linux) on a saved context to **Park & switch** — saving your current window's tabs, closing it, and opening the one you picked.

   [Image: Context Tree Contexts switcher open from the toolbar, showing the current window and two saved contexts]

4. **Run any action from the command palette.** Press <kbd>Control+Shift+P</kbd> (macOS) / <kbd>Ctrl+Shift+,</kbd> (Windows/Linux) (or click the terminal icon in the sidebar toolbar) to search open tabs, parked contexts, bookmarks, recently closed tabs, and every command.

> **Tip**
>
> Want different keys? Open **Settings → Shortcuts** and click **Edit in Firefox**, or see the full [Keyboard shortcuts](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/guides/keyboard-shortcuts.md) reference.

## Hide Firefox's built-in tab bar

Once your tabs live in the Context Tree sidebar, Firefox's top tab bar duplicates every tab and takes up vertical space. The cleanest way to get it out of the way uses Firefox's built-in vertical tabs — no custom CSS required:

1. Open `about:preferences` in Firefox, scroll to **Tabs and browsing** (or search for **Vertical tabs**), and turn on **Vertical tabs**. This removes the top horizontal tab bar.
2. Collapse Firefox's built-in tab strip to a narrow icon rail by clicking the **Sidebars** button in the toolbar, or click the gear icon at the bottom of the sidebar (**Customize sidebar**) and choose **Hide tabs and sidebar** if you want the toolbar button to toggle it completely out of view.
3. Open **Context Tree** from the sidebar launcher. Your tree takes over the sidebar with the horizontal tab bar gone.

[Image: Firefox with Vertical tabs enabled and collapsed, leaving the Context Tree sidebar as the primary tab view]

> **Note**
>
> Prefer to remove the collapsed left icon rail completely? You can do that with a custom `userChrome.css` rule in your Firefox profile (`toolkit.legacyUserProfileCustomizations.stylesheets` set to `true` in `about:config`). Firefox's built-in Vertical tabs option is recommended first because it survives Firefox updates without maintenance.

## What a saved window contains

When you save or park a context, Context Tree keeps:

- Tab URLs, order, and parent–child tree links
- Folding state, pinned tabs, container IDs, tab notes, and recorded opening times
- Firefox tab groups (names, colors, and member tabs) and the active tab

Reopening a parked context recreates its tabs. It does **not** preserve back/forward navigation history, scroll position, unsaved form drafts, or split views, so save any in-page drafts before parking a window.

Supported pages include HTTP/HTTPS pages, blank pages, the standard new-tab page, and top-level extension pages (reopened in the same Firefox profile with that extension installed). Pages Firefox doesn't let extensions open directly — such as `about:` pages and `file://` links — are saved too and come back as placeholder pages.

When switching with **Park & switch**, Context Tree opens the destination window before closing the current one, so if Firefox cannot recreate the target window, your current tabs stay open.

## Next steps

- [Learn the core concepts](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/getting-started/concepts.md): Contexts, parking, tab trees, and branches.
- [Master the command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/guides/command-palette.md): Search everything and act without leaving the keyboard.
- [Bring in an AI agent](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/integrations/agents.md): Let an agent tidy your tabs, with your approval.
- [Coming from Sidebery?](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/integrations/sidebery-import.md): Import a window as a parked context.
