# Install and first steps

> Add Context Tree to Firefox, name your first window, and put it away and open it again.

Context Tree is a free add-on for Firefox on a computer, version 140 or newer. Installing it takes a minute, and the first steps take about two more.

## Install

1. In Firefox, open the [latest version](https://github.com/pimlock/firefox-context-tree/releases/latest). Under **Assets**, click the file that ends in `.xpi`.
2. Firefox asks whether you want to install it. Click **Continue to Installation**, then **Add**.

**Firefox saved the file instead of asking**

Open the **Add-ons Manager**: type `about:addons` in the address bar and press <kbd>Enter</kbd>. Click the gear, choose **Install Add-on From File…**, and pick the file you downloaded.

**How it stays up to date**

Firefox updates its add-ons by itself. To check, open the **Add-ons Manager** (`about:addons`), click the gear, and look at **Update Add-ons Automatically**. While a page of Context Tree is open in a tab, such as Settings, an update waits until you start Firefox again.

## Quick start

After the installation, Context Tree opens **Getting started** in a tab: a short list of things to try, which checks itself off as you do them.

[Image: The Getting started page with its first steps, two of them checked off]

Here are the same steps with a little more help:

1. **Look at the sidebar.** It lists the tabs of this window. If you don't see it, click **Sidebars** in Firefox's toolbar and choose **Context Tree**.

2. **Name this window.** Click the pencil at the top of the sidebar, type what you are doing, such as `Lisbon in May`, and press <kbd>Enter</kbd>. A window with a name is called a **context**.

3. **Open a link in a new tab.** Hold <kbd>Command</kbd> (macOS) / <kbd>Ctrl</kbd> (Windows/Linux) and click a link. The new tab appears under the page you came from.

   [Image: A Firefox window named “Lisbon in May”. The sidebar shows its tabs as a tree, with places to stay nested under a city guide and two tab groups]

4. **Move a tab.** In the sidebar, drag a tab up or down. Drop it onto another tab to put it under that one.

5. **Shrink Firefox's own tabs.** You don't need them twice. [Here is how](#hide-firefoxs-built-in-tab-bar).

6. **Put the window away.** Click **Park context** (the box with a lid) at the top of the sidebar and confirm. Context Tree saves the tabs and closes the window. If it was your only window, an empty one opens.

7. **Open it again.** Click the Context Tree button in Firefox's toolbar, or press <kbd>Control+Command+J</kbd> (macOS) / <kbd>Alt+J</kbd> (Windows/Linux). Pick your context from the list and press <kbd>Enter</kbd>. All its tabs are back, in the same tree.

   [Image: The list of contexts below the toolbar button, with the current window, two other open contexts, three saved ones, and a preview of the tabs]

That is all you need. To see the list in Firefox again, open **Settings → Getting started**.

## Hide Firefox's built-in tab bar

The sidebar already lists your tabs, so you don't need them twice. You can shrink Firefox's own tabs to a narrow column of icons:

1. Right-click an empty spot in Firefox's tab bar and choose **Turn on Vertical Tabs**. The tabs move from the top to the side.
2. Click **Sidebars** at the left end of the toolbar. The tabs shrink to icons.
3. If the Context Tree sidebar closed, click its icon in that column.

[Image: The same window with vertical tabs: Firefox’s own tabs are a narrow column of icons at the left edge, next to the Context Tree sidebar]

To hide the icons too, click the gear at the bottom of the column (**Customize sidebar**) and choose **Hide tabs and sidebar**. The **Sidebars** button then shows and hides all of it.

## Next steps

- [Core concepts](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/getting-started/concepts.md): The few words these pages use.
- [Contexts](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/contexts.md): Put a task away, open it again, and what is saved.
- [The tab tree](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/tab-tree.md): Move, close and bring back tabs and branches.
- [Command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/command-palette.md): Find a tab or run a command from the keyboard.
