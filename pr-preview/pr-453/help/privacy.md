# Privacy

> What Context Tree stores and where, what other programs can read, and how to remove everything.

**Context Tree sends nothing to its developer or to any server.** It has no account, no ads and no tracking. What it knows stays in Firefox on your computer, unless you connect another program yourself.

## What it stores

Context Tree saves these things in your Firefox profile, the folder where Firefox keeps your bookmarks and settings too:

- **Your contexts**, open, parked and archived: their names and notes, and for each tab the title, the full address, your name and note for it, its place in the tree, its group and container, and when you opened and last viewed it. Also when you last used each context.
- **Tabs you closed lately**, as far as **Undo close branch** and tab groups need them. These can be from windows without a name too.
- **The notes of tab groups**, also in windows without a name.
- **Your settings**, and which commands you use often, so that they come first.
- **How often you and your tools did what** on each of the last 30 days, for example how many times tabs were closed. This is what **Action analytics** shows.
- **The tools you connected**: their names, what they may do, and the last 100 requests of all of them, with the titles and addresses of the tabs and the notes in them.

A name or note that you typed but didn't save is not stored in your profile. Context Tree keeps it in memory for a day at most, until you quit Firefox, to offer it again.

Firefox itself remembers the note, the name, the times and the place in the tree of a tab together with the tab, so that they are back after a restart. It does this for open tabs, and for tabs and windows you closed lately.

Nothing of this is encrypted by Context Tree. Someone who can use your computer account can read it, as they can read your bookmarks. Firefox's sync doesn't copy it to your other devices.

## What it can't see

- **What is on your pages.** It has no permission to read or change them. It can't see what you type there, or your passwords, and it doesn't read cookies. But a title or an address can tell something about a page, such as the words of a web search.
- **Private windows.** Context Tree doesn't run in them.
- **Your browsing history.** It can't read the list of pages you visited. It knows the tabs that are open, in your contexts, or closed lately.
- **Your bookmarks**, unless you turn on searching them. Firefox asks for your permission then. They are searched on your computer and not stored.

## What goes over the internet

Context Tree itself makes no connections, and neither does the `context-tree` command. Two things happen around it:

- **Firefox looks for updates** of Context Tree, as of every add-on. This says nothing about your tabs.
- **Pages load** when you open a tab or a context, as with any tab.

When you click a link in Context Tree to this website or to GitHub, you visit it like any other page.

## What tools can read

A tool is another program on your computer, such as an AI agent or Alfred. There is none until you install one, turn on the connection in Settings, and approve that tool. Then it can read, in the contexts you chose:

- the name of the context, and the titles, addresses and times of its tabs, and their order in the tree
- which tabs are current, pinned, or failed to load
- your notes, if you allow that too
- parked contexts, if you allow that too

Addresses are cut off at `?` and `#`, because that part can hold secrets. A tab whose address has a user name or password in it is left out. A tool never gets unnamed or private windows, archived contexts, or what is on a page. [The full list](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/integrations/cli-and-read-only.md#what-a-tool-can-read)

> **Caution**
>
> Context Tree can't control what a tool does with this. An AI agent usually sends what it reads to the company that runs its model.

While **Approve everything automatically** is on, every tool you approved can read all your open and parked contexts with their notes, and change them without asking.

Without asking, a tool can also go to a tab or context it may read, and open it if it is parked. This is so for tools that can only read, too.

### Firefox's permission

Before a tool can read any of your tabs, Firefox asks you to allow sharing **browsing activity** and **website content**. This is Firefox's name for the addresses, titles and notes above. Firefox's text speaks of the developer, because it is the same for every add-on. The data goes to the tools you approved, and to nobody else.

You can take it back in Firefox's **Add-ons Manager**, under **Context Tree → Permissions and data**. From then on no tool can read your tabs.

### Stop a tool

In **Settings → Tools and agents**, click **Remove access** for one tool, or turn off the first switch to disconnect all of them. What a tool has already read, it may still have.

## Delete something

- **A context:** find it in the [command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/command-palette.md#close-park-and-delete) or on the [Archive page](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/contexts.md#archive) and choose **Delete…**. An open context has to be parked first.
- **A note:** save it empty. A copy can stay with a tab or window you closed before, until Firefox forgets it, and in a tool's request, until newer ones replace it.

## Remove everything

In Firefox, open the **Add-ons Manager** (`about:addons`), click **⋯** next to Context Tree, and choose **Remove**. Firefox deletes what Context Tree stored: contexts, archive, notes and settings. **This can't be undone.** [Keep what you still need](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/help/faq.md#what-happens-to-my-contexts-if-i-remove-context-tree) first.

Tabs that are open, and tabs and windows you closed lately, parked ones too, keep their names, notes, times and places in the tree in Firefox's own session data until Firefox forgets them.

If you installed the `context-tree` command, remove it too, in a terminal:

```sh
context-tree setup --remove
brew uninstall context-tree
rm -r ~/.context-tree
```

Without Homebrew, delete `~/.local/bin/context-tree` instead of the second line. If you ran `context-tree agents --install`, also delete the folder `manage-context-tree` in `~/.claude/skills` and `~/.agents/skills`.

## Check it yourself

Context Tree is open source: the GitHub sign at the top of this page leads to its code. Firefox lists what an add-on may do in the **Add-ons Manager**, under **Permissions and data**.

If you have a question, [ask on GitHub](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/help/faq.md#something-else-is-wrong). What you write there is public.
