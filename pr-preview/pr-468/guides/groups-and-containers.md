# Groups and containers

> Use Firefox's own tab groups, split views and containers in the Context Tree sidebar.

## Tab groups

Context Tree shows Firefox's own tab groups. A group in the sidebar is the same group as in Firefox's tab bar: its name, color and tabs always match. Inside a group, the tabs keep their tree.

- **Make a group:** right-click a tab and choose **Add to new group…**. Its child tabs come along. You can select several tabs first.
- **Add a tab:** drag it onto the group's name. The whole group lights up when the tab would join it. If only one tab in it lights up, yours would become a child of that tab.
- **Take a tab out:** drag it out of the group, or choose **Remove from group** in its menu.
- **Collapse a group:** click its name.
- **Move a group:** drag its name, also to a place in another window's sidebar. Or right-click the name and choose **Move group to…**.

Right-click a group's name to rename it, change its color, or add a [note](https://pimlock.github.io/context-tree/pr-preview/pr-468/guides/names-and-notes.md#notes). There you also find:

- **Ungroup**, which removes the group and keeps its tabs.
- **Close group**, which closes its tabs. Run **Undo close branch** in the palette to bring the group back.

Groups stay as they are when you park a context and open it again. If you move only some tabs of a group to another context, those leave the group. As in Firefox, a group can't contain pinned tabs or another group.

**More ways to place a tab in a group**

Drop a tab on the group's name to make it the first one, or on the group's bottom edge to make it the last. In a collapsed group it always becomes the last one. A line just above or below the group, while the group is not lit up, marks a place outside it.

From the keyboard, <kbd>Option+Shift+Right</kbd> (macOS) / <kbd>Alt+Shift+Right</kbd> (Windows/Linux) moves a tab into the group right above it. If you make a group from tabs inside a branch, it sits below that branch, and the tabs go back when you ungroup them.

A tab that you drag into another window leaves its group, even if it is the only tab in it. To move the group, drag its name.

## Split views

Firefox 149 and newer can show two tabs side by side. In the sidebar, both have a small icon of two panes, with their own side filled. Hover over it to see the other tab.

The two tabs belong together, so Context Tree moves them together. To swap the sides, drag one of them to the other side of its neighbor. To make or end a split view, use Firefox's own tab menu. Split views aren't kept when you park a context.

**When the two tabs have different parents**

If you drag one of them under another tab, only that one gets the new parent. A tab that you drop between the two goes after both.

## Containers

Firefox's containers keep the cookies of tabs apart, for example to be signed in to one site with two accounts. A tab in a container shows the container's icon in its color. Hover over it for the name.

- **Open a tab in a container:** right-click a tab and choose **New tab in container…**. Child tabs and copies stay in the same container.
- **Change the container of a tab:** choose **Reopen in container…** in its menu. The page loads again. The tab keeps its place, name, note and child tabs, but not the history behind its Back button. **Reopen closed tab** brings the old tab back beside it.

You make and edit containers in Firefox: open its settings and search for **Containers**.

**What to know about containers**

- Firefox's own pages and pages of add-ons can't be reopened in a container.
- If a page asks whether to leave and you stay, nothing changes. If a tab hasn't loaded yet, wait for it and try again.
- If you delete a container in Firefox, its saved tabs open without one. The palette tells you how many when you choose the saved context, before it opens, and the sidebar afterwards.
- With a high-contrast theme, containers with the same icon also show the first letter of their name.
