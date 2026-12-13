# Context Tree

Context Tree turns Firefox windows into named, parkable contexts whose tabs form a tree, and lets local clients read or change them only through explicit grants approved in Firefox.

## Contexts

**Context**:
A named collection of tabs arranged as a **Tab tree**, identified by a stable ID that survives renames.
_Avoid_: Workspace, session, project

**Open context**:
A **Context** bound to a live Firefox window; its **Tab tree** is read from that window.
_Avoid_: Live context, active context

**Saved context**:
A **Context** whose latest **Tab tree** has been stored in the profile, whether or not it is also open.
_Avoid_: Snapshot (when meaning the context itself), bookmark

**Parked context**:
A **Saved context** with no open window; its stored **Tab tree** is the only copy.
_Avoid_: Closed context, archived context, hibernated

**Unnamed window**:
A normal Firefox window that is not bound to any **Context**.
_Avoid_: Unbound context

**Park**:
To save an **Open context** and close its window, turning it into a **Parked context**.
_Avoid_: Close, save and close, hibernate, archive. **Save** means storing tabs while the window stays open.

**Switch**:
To park the current **Open context** while opening another **Context** in its place.
The UI says "Park & switch".
_Avoid_: Replace

**Unsupported page**:
A tab whose URL Firefox cannot reopen from an extension, such as `about:preferences` or a `file://` URL. It is saved like any other tab and reopens as a **Placeholder page**.
_Avoid_: Privileged tab, blocked tab

**Placeholder page**:
The Context Tree page (`placeholder.html`) that stands in for a reopened **Unsupported page**. It keeps the tab's place in the **Tab tree** and carries the original URL and title in its fragment, which the tab tree reports as the tab's URL and title.

## Tab trees

**Tab tree**:
The ordered tabs of a **Context**, each with an optional parent, folding, name, note, pin, and container.
_Avoid_: Tab list, hierarchy

**Tab node**:
One tab in a **Tab tree**, identified by a stable tab ID that survives moves, parking, and reopening.
_Avoid_: Row, item

**Branch**:
A **Tab node** together with all of its descendants.
_Avoid_: Subtree, group (a **Group page** is different)

**Nearest surviving ancestor**:
The closest ancestor of a **Tab node** that remains after other nodes are closed, moved away, or hidden; orphaned children attach to it.
_Avoid_: Grandparent, new parent

**Folded branch**:
A **Branch** whose descendants are hidden in the sidebar; closing its root closes the whole **Branch**.
_Avoid_: Collapsed tab

**Tab note**:
Free text attached to a **Tab node** that travels with it across moves and parking.
_Avoid_: Comment, annotation

**Tab name**:
A name the user gives a **Tab node**, shown instead of its page title until removed. It travels with the tab across moves and parking. Stored as the node's `label`, which is also how a **Group page** keeps its name.
_Avoid_: Label (in the UI), alias, custom title

**Group page**:
An extension page that stands in for a Sidebery group as a labelled **Tab node**.
_Avoid_: Folder tab

**Branch undo**:
The record of the latest closed **Branch** that can be recreated in its original **Context** and position.
_Avoid_: Undo stack, history

## Local clients

**Review grant**:
A user-approved, read-only permission for one paired client to read the open tabs of chosen **Contexts** (or all of them), optionally including those that are **Parked contexts** and **Tab notes**.
_Avoid_: Read token, review session

**Pairing code**:
The short code derived from a client's credential digest that the user compares in Context Tree settings before approving a **Review grant** or **Action request**.
_Avoid_: PIN, OTP

**Action request**:
A batch of up to 100 operations (move, close, note, reparent) proposed by a client against exact **Context** states, executed at most once after approval.
_Avoid_: Job, command, plan

**Action snapshot**:
The exact **Tab trees** of the affected **Contexts** captured when an **Action request** is prepared, rechecked before approval and execution.
_Avoid_: Baseline

**Approval screen**:
The popup window that shows only the Write access section of Settings, where the user approves or rejects an **Action request**. It is never bound to a **Context**, so it is in no **Tab tree** or **Action snapshot**.
_Avoid_: Approval window (a period of time, see below)

**Approval window**:
A five-minute period, started only from Context Tree settings, during which new **Action requests** are approved automatically.
_Avoid_: Session, lease, auto-approve timer

**Approval policy**:
The persistent "Approve all automatically" setting that approves every **Action request** until switched off.
_Avoid_: Unrestricted mode (the receipt label), trust mode

**Receipt**:
The client-visible record of an **Action request**'s state, approval mode, timestamps, and verified completed steps.
_Avoid_: Log entry, result

**Action event log**:
The read-only page listing **Receipts** of approved or executed **Action requests**, newest first.
_Avoid_: Audit log, history page
