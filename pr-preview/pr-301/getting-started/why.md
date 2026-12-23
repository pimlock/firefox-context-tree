# Why Context Tree?

> The problem Context Tree solves, and the habits it was built around.

Have you ever looked at your tab bar, seen forty identical favicons, and had no idea which ones still matter?

That was me, most days. A code review in one corner, an article I meant to finish, three docs pages for a bug I'd half-fixed, and a research rabbit hole from last Tuesday. All in one window, all flat, all the same width. Switching tasks meant either closing everything (and losing my place) or keeping everything (and losing my mind).

Context Tree is what I built to get out of that. It works for me every day, and it may work for you too.

## Three ideas

**Tabs have a history, so show it.** When you open a link in a new tab, it belongs to the page you came from. Context Tree keeps that relationship and draws your tabs as a tree. You can fold a finished research branch out of the way, or close it in one go.

**A window is a task, so give it a name.** "Release 2.4", "Apartment hunt", "Q3 roadmap". Once a window has a name, it's a [context](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/getting-started/concepts.md). You can **park** it — saving its tabs and closing the window — and bring it back tomorrow right where you left off. Switching tasks stops being scary.

**Your hands are on the keyboard, so stay there.** One [command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/guides/command-palette.md) searches open tabs, parked contexts, recently closed tabs, bookmarks, and every command. Press a shortcut, type a few letters, press Enter.

## And then agents showed up

Once my tabs were organized, I wanted help keeping them that way. I wanted to tell an AI agent "close all the tabs for PRs that are already merged" and have it done.

Handing a program the keys to my browser didn't sit right, though. So Context Tree has a small local command, `context-tree`, with two rules:

- **Reading is opt-in.** Each tool pairs on its own, and you choose which contexts it can see. It gets titles and cleaned-up URLs, never page contents, cookies or history.
- **Changing needs your approval.** An agent can only *propose* an exact batch of changes. You review the batch in Firefox, with the precise list of tabs it touches, and approve it.

[Working with AI agents](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/integrations/agents.md) walks through the setup.

## What it isn't

- **Not a sync service.** Everything stays in your Firefox profile. Context Tree makes no network requests and collects no data.
- **Not a session manager for history.** A parked context keeps URLs, the tree, notes and pins. Back/forward history, scroll position and unsaved form drafts are not kept.
- **Not on Windows for agents (yet).** The sidebar and palette work wherever Firefox 140+ runs. The `context-tree` command, for the CLI and agents, runs on macOS and Linux.

Ready? [Install Context Tree and name your first window](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-301/getting-started/installation.md). It takes about two minutes.
