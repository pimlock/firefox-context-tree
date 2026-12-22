# 0008. Tab groups are Firefox's own groups

## Status

Proposed – awaiting user review

## Context

Issue #175 asks for groups of tabs inside a context: visible in the sidebar, with a note, and movable and closable as a whole. They should also work in plain Firefox, whose tab strip has had groups since version 138. The extension's minimum is 140, which has both `tabs.group` and the `tabGroups` API. Firefox has no permission text for `tabGroups`.

Checked in Firefox Developer Edition 163:

- A group keeps its ID when it moves to another window, when it is saved, closed and reopened, and when its window is reopened. Extension IDs are derived from the ID in Firefox's session data.
- A group's tabs are always next to each other. Pinned tabs cannot be in one, and groups do not nest.
- `tabs.move` changes membership by position, and the result at a group's edge depends on the direction of the move.
- Firefox saves a copy of every group that closes in its own list of groups, also when an extension closes the tabs or the window. Extensions cannot read or change that list.

## Decision

- Firefox owns an open group: its tabs, name, color and folding. `tab-groups.js` reads them on every request and keeps no copy that could disagree.
- Context Tree adds the group's note, stored by group ID in `tabGroupNotes.v1`.
- A saved context stores `groups`, and its grouped tabs a `groupId`. Reopening creates new groups with new IDs and copies the notes.
- Groups are at the top level of the sidebar, drawn as cards, and each holds its own tree. A tab whose parent is outside its group shows under its nearest ancestor in the group, or at the group's top level. The stored parent stays, so ungrouping puts the tab back.
- After every reorder, `applyGroups` sets the membership that the tree asks for. With groups in the window, only the dragged branch moves, because a tab that moves alone leaves its group.
- Before Context Tree closes a whole group or parks a window, it dissolves the groups, so that Firefox's list does not gain a copy each time. If the window stays open, or Firefox reopens it, the groups are made again from the record.

## Alternatives considered

- **Groups of our own, stored in tab metadata.** Rejected: they would not show in Firefox's tab strip, and they would be a second kind of group beside Firefox's.
- **Group pages (`group.html`), as the Sidebery import makes.** Rejected: each is an extra tab, and Firefox does not see a group. They stay for imports.
- **Groups nested in branches or in other groups.** Rejected: Firefox's groups are flat, so the sidebar would show a place that the tab strip cannot. Tabs nest inside a group, which covers the need.

## Consequences

- Without Context Tree the groups keep working in Firefox; only the notes are not shown.
- Closing a named window with Firefox's own button still leaves Firefox's saved copy of its groups.
- Clients of the local API do not see groups yet. A client cannot reparent a tab across a group's edge.
- Chrome's group IDs do not survive a browser restart, so in the experimental Chrome build a note is lost then, unless its context was parked.
