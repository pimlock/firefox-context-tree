# Core concepts

> The handful of words Context Tree uses (contexts, parking, tab trees and branches) and how they fit together.

Context Tree uses a small vocabulary. Once these terms click, the rest of the docs read easily.

## Contexts

A **context** is a named collection of tabs. You create one by giving a Firefox window a name. The name can change later; the context keeps a stable ID.

A context is always in one of these states:

| State | What it means |
| --- | --- |
| **Open** | The context is bound to a live Firefox window. Its tabs are the window's tabs. |
| **Parked** | The context has no open window; its tabs are stored in your profile until you reopen it. |

A window you haven't named is an **unnamed window**. It works like normal Firefox until you give it a name.

## Moving between contexts

- **Park** (**Park context** in the UI): save an open context's tabs and close its window.
- **Open**: go to a context without parking the current one. An open context's window comes to the front; a parked context's tabs are recreated in a new window.
- **Switch**: park the current context and open another one in its place, in one step.

Switching opens the destination before closing the source. If something goes wrong, you keep the window you had.

## Tab trees

The tabs of a context form a **tab tree**. Each tab can have a parent, usually the page that opened it.

- A **branch** is a tab plus everything beneath it. You can move, close or fold a branch as one unit.
- A **folded branch** hides its descendants. Closing the root of a folded branch closes the whole branch.
- When a parent goes away but its children stay, the children attach to the **nearest surviving ancestor**, so nothing drifts to the top level by surprise. This holds however the parent closed, in Context Tree or from Firefox's tab bar. If the parent is reopened, its children go back under it, next to it in Firefox's tab bar too. Children you reorder among themselves while their parent is closed go back in the new order; a child you place next to a tab of another parent, or inside a tab, stays where you put it.

A **tab group** is one of Firefox's own tab groups. It sits at the top level, holds its own tree of tabs, and can have a note. It moves, closes, parks, and reopens as one unit.

Tabs also carry **notes**, **pins**, **names** (shown instead of the page title) and their **container**, and all of these survive parking and reopening.

## Local clients

The optional `context-tree` command lets programs on your Mac or Linux machine, such as a terminal, Alfred or an AI agent, talk to Context Tree. Each pairing is a **client**: your terminal and AI agents share one, and Alfred has its own.

- **Read access** shows the open tabs of the contexts you choose for that client, and their saved tabs and notes if you allow it.
- **Approved actions** let a client propose an exact batch of moves, closes, notes, reparents or archives. Nothing changes until you approve the batch in Firefox, or you let that client make changes without asking.

[Working with AI agents](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-361/integrations/agents.md) explains how they fit together.
