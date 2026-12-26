# Core concepts

> The few words Context Tree uses, such as context, park, branch and note, in one short page.

## Contexts

A **context** is a window with a name, and its tabs. You make one by naming a window, usually after what you do in it: a trip, a flat you are looking for, a report.

A context is either **open** or **parked**:

- **Open**: it has a window.
- **Parked**: its window is closed, and its tabs are saved until you open it again. Lists mark it as **Saved**.

A window without a name is an **unnamed window**. It works as in Firefox without Context Tree, and its tabs aren't saved.

[More about contexts](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/guides/contexts.md)

## Moving between contexts

- **Park**: save the tabs and close the window.
- **Open**: go to a context. If it is parked, its tabs open in a new window.
- **Switch**: park this context and open another one, in one step.
- **Archive**: put a context away for longer, out of every list.

## Tab trees

The sidebar shows the tabs of a window as a **tree**. A tab that you open from a page becomes a **child tab** of that page, which is its **parent**.

- A **branch** is a tab with everything under it. You can move, close or collapse it as one.
- A **tab group** is one of Firefox's own tab groups. It has a name and a color, and holds tabs or whole branches.
- A **note** is a short text of yours on a tab, a group or a context.

[More about the tab tree](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/guides/tab-tree.md)

## The command palette

The **command palette** is the search window of Context Tree. It finds contexts and tabs, and has a command for almost everything you can do. [More about the palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/guides/command-palette.md)

## Tools

A **tool** is another program on your computer that you allow to use Context Tree, such as an AI agent. You need none, and nothing is connected until you turn it on. [Work with an AI agent](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/integrations/agents.md)
