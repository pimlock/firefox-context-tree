# Why Context Tree?

> How Context Tree turns a crowded tab bar into structured working knowledge you can move through without losing flow.

Have you ever looked at your tab bar, seen a hundred tiny favicons squished together, and had no idea which ones still matter?

That was me, most days. A code review in one corner, an article I meant to finish, three docs pages for a bug I'd half-fixed, and a research rabbit hole from last Tuesday — all flat, all the same width, all competing for attention. Switching tasks meant either closing everything (and losing my place) or keeping everything open (and losing my mind).

Context Tree is what I built to get out of that.

[Visual comparison: a condensed 100-tab browser bar with unreadable favicons versus the same work organized into named contexts, tab groups, nested tab trees, and inline notes]

## Built for flow

**Stay in flow across tasks.** Give each window a name — `Ancient trees`, `Apartment hunt`, `Q3 roadmap` — and it becomes a [context](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-374/getting-started/concepts.md). When you switch gears, **park** the window to save its tabs and close it, then bring it back tomorrow right where you left off. You only look at the tabs for what you're doing right now.

**Turn open tabs into working knowledge.** Links you open from a page stay nested under it as a tree, so you can see how a train of thought unfolded instead of staring at a flat list. Cluster related pages in Firefox tab groups, and attach short inline notes to tabs or contexts so you remember *why* you kept something open days later.

**Keep track of what matters.** Fold a finished research branch out of the way, close an entire rabbit hole in one move, and see at a glance which tabs are fresh and which have been sitting untouched.

**Keyboard-centric.** One [command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-374/guides/command-palette.md) searches open tabs, parked contexts, recently closed tabs, bookmarks, and every action — jump anywhere without breaking stride.

## Bring your agent

Once your tabs have structure — named contexts, trees, groups, and notes — an AI agent can actually help maintain them. Tell it "close the tabs for PRs that are already merged" or "group these research tabs" and let it draft the cleanup.

Handing a program the keys to my browser didn't sit right, though. So Context Tree has a small local command, `context-tree`, with two rules:

- **Reading is opt-in.** Each tool pairs on its own, and you choose which contexts it can see. It gets titles and cleaned-up URLs, never page contents, cookies or history.
- **Changing needs your approval.** An agent can only *propose* an exact batch of changes. You review the batch in Firefox, with the precise list of tabs it touches, and approve it.

[Working with AI agents](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-374/integrations/agents.md) walks through the setup.

## What it isn't

- **Not a sync service.** Everything stays in your Firefox profile. Context Tree makes no network requests. Only tools that you pair on this computer can read your tabs, and only after you [allow it in Firefox](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-374/integrations/cli-and-read-only.md#firefoxs-permission).
- **Not a session manager for history.** A parked context keeps URLs, the tree, notes and pins. Back/forward history, scroll position and unsaved form drafts are not kept.
- **Not on Windows for agents (yet).** The sidebar and palette work wherever Firefox 140+ runs. The `context-tree` command, for the CLI and agents, runs on macOS and Linux.

Ready? [Install Context Tree and name your first window](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-374/getting-started/installation.md). It takes about two minutes.
