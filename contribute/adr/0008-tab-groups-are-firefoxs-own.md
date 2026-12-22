# 0008. Tab groups are Firefox's own groups

## Status

Proposed – awaiting user review

## Context

Issue #175 asks for groups of tabs inside a context: visible in the sidebar, with a note, and movable and closable as a whole. They should also work in plain Firefox, whose tab strip has had groups since version 138. The extension's minimum is 140, which has both `tabs.group` and the `tabGroups` API. Firefox has no permission text for `tabGroups`.

Checked in Firefox Developer Edition 163:

- A group keeps its ID when it moves to another window, when it is saved, closed and reopened, and when its window is reopened. Extension IDs are derived from the ID in Firefox's session data.
- A group's tabs are always next to each other. Pinned tabs cannot be in one, and groups do not nest.
- `tabs.move` changes membership by position, and the result at a group's edge depends on the direction of the move.
- When all tabs of a group close together, also through an extension, Firefox saves the group in its own list of groups and takes the tabs out of its list of closed tabs. Extensions can read the closed tabs, but not the groups or their tabs, so Reopen closed tab in Context Tree would not find them.
- When a group's only tab closes by itself, Firefox forgets the group, also when the user closes the tab in the tab strip.

## Decision

- Firefox owns an open group: its tabs, name, color and folding. `tab-groups.js` reads them on every request and keeps no copy that could disagree.
- Context Tree adds the group's note, stored by group ID in `tabGroupNotes.v1`.
- A saved context stores `groups`, and its grouped tabs a `groupId`. Reopening creates new groups with new IDs and copies the notes.
- Groups are at the top level of the sidebar, drawn as cards, and each holds its own tree. A tab whose parent is outside its group shows under its nearest ancestor in the group, or at the group's top level. The stored parent stays, so ungrouping puts the tab back.
- After every reorder, `applyGroups` sets the membership that the tree asks for. With groups in the window, only the dragged branch moves, because a tab that moves alone leaves its group.
- Before Context Tree closes a whole group or parks a window, it dissolves the groups. The tabs then stay in the list of closed tabs, and Firefox's list of groups does not gain a copy each time.
- `closedGroups.v1` keeps the group of closed tabs, one record per group with its newest details and the IDs of the tabs, for the latest 200 groups. However a tab comes back, with Reopen closed tab or Reopen Closed Window, in Firefox or Context Tree, it joins its group again, also when Firefox reopens it inside another group.
- A tab leaves the record once it is open, and the record ends when its group is open again and then ungrouped, so a group that the user ungroups does not come back.
- Tabs that close while their group stays open are recorded too, whoever closes them. When Firefox closes a whole group, the group is Firefox's to restore.
- A group made from a record has a new ID, and the other records of the group follow it (`renameRecordedGroups`), so tabs that come back later do not make a second group.

## Alternatives considered

- **Groups of our own, stored in tab metadata.** Rejected: they would not show in Firefox's tab strip, and they would be a second kind of group beside Firefox's.
- **Group pages (`group.html`), as the Sidebery import makes.** Rejected: each is an extra tab, and Firefox does not see a group. They stay for imports.
- **Groups nested in branches or in other groups.** Rejected: Firefox's groups are flat, so the sidebar would show a place that the tab strip cannot. Tabs nest inside a group, which covers the need.

- **Leaving closed groups to Firefox.** Rejected: its own commands bring them back, but the tabs are missing from Context Tree's Reopen closed tab and its list of closed tabs, and an undo would leave a copy in Firefox's list.

## Consequences

- Without Context Tree the groups keep working in Firefox; only the notes are not shown.
- Closing a named window with Firefox's own button still leaves Firefox's saved copy of its groups.
- Clients of the local API do not see groups yet. A client cannot reparent a tab across a group's edge.
- Chrome's group IDs do not survive a browser restart, so in the experimental Chrome build a note is lost then, unless its context was parked.
