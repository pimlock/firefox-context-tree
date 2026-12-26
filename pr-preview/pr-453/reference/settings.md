# Settings

> Every Context Tree setting, what it does, its default, and its command in the command palette.

To open Settings, run **Settings** in the [command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/command-palette.md), or click the gear at the bottom of the palette. A change applies at once, also in sidebars that are already open.

Not sure where something is? Type a word into **Find a setting**, which searches every page. **Home** has the settings people change most often, and shows how many tabs you have open.

[Image: The Appearance page of Settings, with density, the collapse button, tab ages, notes and lines between tabs]

Many settings also have a command in the palette. Where the tables list two, the palette shows the one that changes the setting as it is now. Only **Connect tools** and **Disconnect tools** are always both there.

## Appearance

How the sidebar looks. See also [Tab names, notes, and age](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/sidebar-and-contexts.md#tab-names-notes-and-age).

| Setting | What it does | Default | Palette command |
| --- | --- | --- | --- |
| **Density** | Row height and text size. **Compact** fits more tabs. **Comfortable** has taller rows and larger text. | Default | **Choose sidebar density…** |
| **Collapse button** | Where a tab with child tabs has the button that hides or shows them. **Box on the site icon** is a small − or +. **Count at the end of the row** shows how many tabs are inside, and leaves a little less room for titles. | Box on the site icon | **Show collapse buttons as counts** / **Show collapse buttons on site icons** |
| **Click the current tab to collapse its child tabs** | Click the tab you are viewing to hide its child tabs, and again to show them. A click on any other tab only opens it. | On | **Don't collapse child tabs when you click the current tab** / **Click the current tab to collapse its child tabs** |
| **Show tab ages** | Shows how long ago each tab was opened, such as 5m or 2d, in the sidebar and the palette. When off, hover over a tab to see it. | On | **Hide tab ages** / **Show tab ages** |
| **Always show notes** | Shows the notes of the context, tab groups and tabs in the sidebar. A long note shows three lines. When off, click a note icon to read one. | Off | **Show all notes** / **Hide all notes** |
| **Show lines between tabs** | Draws a thin line above each tab in the sidebar. | Off | **Show lines between tabs** / **Hide lines between tabs** |

## Tabs and contexts

What happens when you open, move and [park](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/getting-started/concepts.md#moving-between-contexts) tabs.

| Setting | What it does | Default | Palette command |
| --- | --- | --- | --- |
| **Open new tabs** | Where Firefox's new tab button and shortcut place a tab: **At the end of the window**, **As a child of the current tab**, or **Below the current tab**. | At the end of the window | **Choose where new tabs open…** |
| **Ask before parking a context** | Asks you to confirm before parking closes the window. When off, unsaved text is lost without a reminder, except in pages that warn you themselves. Context Tree still asks when parking an older window would remove saved tabs from the context. | On | **Don’t ask before parking** / **Ask before parking** |
| **Switch to the destination after moving tabs** | Brings the other window to the front when you move tabs there. When off, you stay where you are. | Off | **Switch to the destination after moving tabs** / **Don’t switch to the destination after moving tabs** |

## Search

What the palette searches besides your open tabs. See [Search toggles](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/command-palette.md#search-toggles).

| Setting | What it does | Default | In the palette |
| --- | --- | --- | --- |
| **Include bookmarks in tab search** | Also finds your bookmarks. Firefox asks for permission to read them the first time. | Off | The **Bookmarks** button below the results |

### Keys for the search buttons

Under **Turn sources on and off while searching**, you choose the keys of the three buttons below the palette's results. Click a shortcut and press the new keys. <kbd>Backspace</kbd> clears it and <kbd>Escape</kbd> (macOS) / <kbd>Esc</kbd> (Windows/Linux) cancels. **Restore defaults** brings all three back.

| Setting | What the key turns on or off | Default |
| --- | --- | --- |
| **Bookmarks** | Your bookmarks | <kbd>Command+B</kbd> (macOS) / <kbd>Ctrl+B</kbd> (Windows/Linux) |
| **Parked contexts** | Tabs in parked contexts | <kbd>Command+P</kbd> (macOS) / <kbd>Ctrl+P</kbd> (Windows/Linux) |
| **Recently closed tabs** | Tabs you closed not long ago | <kbd>Command+R</kbd> (macOS) / <kbd>Ctrl+R</kbd> (Windows/Linux) |

## Shortcuts

Keys that work anywhere in Firefox. Firefox manages them: click **Edit in Firefox** to change one. If one of them can't work, for example because it opens a Firefox menu in your language, this page says so. See [Keyboard shortcuts](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/keyboard-shortcuts.md) for all other keys.

| Setting | What it does | Default | Palette command |
| --- | --- | --- | --- |
| **Open Contexts** | Opens the palette on your contexts. | <kbd>Control+Command+J</kbd> (macOS) / <kbd>Alt+J</kbd> (Windows/Linux) | Type `@` |
| **Open command palette** | Opens the palette on the commands. | <kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux) | None |
| **Search tabs** | Opens the palette on your tabs. | <kbd>Control+Command+L</kbd> (macOS) / <kbd>Alt+L</kbd> (Windows/Linux) | **Search tabs** |
| **Toggle sidebar** | Shows or hides the Context Tree sidebar in this window. | <kbd>Control+Command+S</kbd> (macOS) / <kbd>Alt+Shift+L</kbd> (Windows/Linux) | **Toggle sidebar** |
| **Go to previous tab** | Returns to the tab you viewed before this one. | <kbd>Control+Command+U</kbd> (macOS) / <kbd>Alt+U</kbd> (Windows/Linux) | **Go to previous tab** |

## Tools and agents

Whether other programs on your computer, such as an AI agent or Alfred, can use Context Tree. If you don't use any, leave this off. [Working with AI agents](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/agents.md) explains how to set one up.

Most of these settings show only while the first one is on.

| Setting | What it does | Default | Palette command |
| --- | --- | --- | --- |
| **Let tools on this computer use Context Tree** | Lets the `context-tree` command and other tools connect. Each one still needs your approval first. | Off | **Connect tools** / **Disconnect tools** |
| **Approve everything automatically** | Every connected tool can read and change all your tabs without asking. [Read the risks](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/actions.md#approve-everything-automatically) before you turn this on. | Off | **Choose automatic approvals** |
| **Approve everything for a short while** | **Allow for 5 minutes** lets tools that may propose changes make them without asking. Then they ask again. **Stop now** ends it early. | Off | None |

If Firefox doesn't allow sharing tabs with tools yet, this page also shows **Allow in Firefox…** (palette command **Let paired tools read your tabs**). See [Firefox's permission](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/cli-and-read-only.md#firefoxs-permission).

### What each tool can do

Each connected tool has its own settings. You choose them when you approve the tool, and can change them here at any time. The palette command **Manage tools** opens this list.

| Setting | What it does | Default |
| --- | --- | --- |
| **Changes to tabs** | **Read only**: the tool changes nothing. **Ask first**: you approve each change. **Don’t ask**: the tool makes changes on its own. | Ask first if the tool asked to make changes, otherwise Read only |
| **All contexts, now and later** | The tool can read every context, also ones you create later. When off, you pick the contexts. | Off |
| **Parked contexts too** | The tool can also read the chosen contexts while they are parked. | Off |
| **Tab notes** | The tool can read your notes. | Off |
| **Skip asking for** | With **Ask first**, kinds of changes the tool can make without asking: **Move tabs & branches**, **Close tabs & archive contexts**, **Edit notes**, **Change parents**. | None |

**Remove access** disconnects a tool for good. It has to ask again to come back.

A tool that you paired with the old Python bridge shows under **Read-only access** instead. See [Manage clients](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/cli-and-read-only.md#manage-clients) for how to pair it again.

## Getting started

**Show the steps** opens a short list of things to try, and **Hide these steps** puts it away. The palette has **Getting started**, and **Hide getting started** while the steps show.
