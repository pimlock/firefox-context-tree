# Why Context Tree?

> What Context Tree is for, what it does, and what it does not do.

Have you ever looked at a hundred tiny icons in your tab bar and had no idea which of them still matter?

That was me, most days. An article I meant to finish, three pages for a trip, a form I had half filled in, and last Tuesday's search for a new lamp, all in one row, all the same width. To start something new, I could close everything and lose my place, or keep everything and lose my mind.

Context Tree is what I built to get out of that.

[Visual comparison: a condensed 100-tab browser bar with unreadable favicons versus the same work organized into named contexts, tab groups, nested tab trees, and inline notes]

## What it does

**A window for each task.** Name a window, and it becomes a [context](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/contexts.md). When you are done for today, park it: its tabs are saved and the window closes. Open it tomorrow, and your tabs are back, in the same tree. Contexts you don't need for a long time can go to the [archive](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/contexts.md#archive).

**Tabs that remember where they came from.** A link you open appears [under its page](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/tab-tree.md), so you see how you got there. Collapse what you don't need now, move a whole branch, or close it at once, and bring it back if you change your mind.

**Notes for later you.** Write [why you kept a tab](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/names-and-notes.md), give it a shorter name, and see how long it has been open.

**Firefox's own features, in the tree.** [Tab groups, split views and containers](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/groups-and-containers.md) show in the sidebar and work together with it. Pinned tabs stay at the top.

**One search for everything.** The [command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/command-palette.md) finds open and parked tabs, contexts, bookmarks and closed tabs, and has a command for almost everything you can do. It works [from the keyboard](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/keyboard-shortcuts.md).

**Fewer tabs to look after.** [Your tabs in numbers](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/guides/your-tabs.md) shows pages that are open twice and the sites with the most tabs. Tabs you don't use can give their memory back without leaving the tree.

It looks right in Firefox's light and dark themes, and speaks English and Polish.

## An AI agent can help

If you use an AI agent on your computer, it can tidy up for you: "close the tabs about flights, they are booked". Context Tree has two rules for that:

- **It reads only what you allow.** You choose the contexts. It gets the titles and addresses of tabs, never what is on the pages.
- **It asks before it changes your tabs.** You see the list of tabs in Firefox, and approve it or not. You can also let it work without asking.

Without asking, it can also go to a tab or context it may read, and open it if it is parked.

This is optional and off until you turn it on. [Work with an AI agent](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/integrations/agents.md)

## What it isn't

- **It doesn't sync.** Your contexts stay in this Firefox, on this computer. See [Privacy](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/help/privacy.md).
- **It isn't a backup.** If you remove Context Tree, what it saved is gone.
- **It doesn't keep the inside of a page.** A tab that comes back loads its page again. Text you had typed, the place you had scrolled to, and the Back button's history are not kept.

Ready? [Install it and name your first window](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-451/getting-started/installation.md).
