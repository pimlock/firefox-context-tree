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

**Auto-save**:
Storing an **Open context**'s tabs by itself soon after they change. A tab that only an auto-save had saved leaves the **Context** when the user closes it. Tabs that the user saved (by naming, saving or parking the **Context**) stay.
_Avoid_: Sync, backup

**Parked context**:
A **Saved context** with no open window; its stored **Tab tree** is the only copy. Lists in the interface mark it as **Saved**; the docs say parked.
_Avoid_: Closed context, archived context, hibernated

**Archived context**:
A **Context** put away for later, with its **Tab tree** and note. Only the Archive page shows it; it is in no list, search or **Client**'s reach until the user restores it, which makes it a **Parked context** again.
_Avoid_: Hidden context, deleted context

**Archive** (verb):
To turn a **Context** into an **Archived context**. An **Open context** is parked first.
_Avoid_: Park, delete

**Unnamed window**:
A normal Firefox window that is not bound to any **Context**.
_Avoid_: Unbound context

**Park**:
To save an **Open context** and close its window, turning it into a **Parked context**.
_Avoid_: Close, save and close, hibernate, archive. **Save** means storing tabs while the window stays open.

**Switch**:
To park the current **Open context** while opening another **Context** in its place.
_Avoid_: Replace, park & switch. Going to an **Open context**'s window without parking anything is **Open**, not **Switch**.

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
A **Branch** whose descendants are hidden in the sidebar; closing its root closes the whole **Branch**. The interface and the docs say **collapsed**.
_Avoid_: Collapsed tab

**Tab note**:
Free text attached to a **Tab node** that travels with it across moves and parking.
_Avoid_: Comment, annotation

**Context note**:
Free text attached to a **Context**, shown under the sidebar's toolbar. It stays with the context while it is parked.
_Avoid_: Description, window note

**Tab name**:
A name the user gives a **Tab node**, shown instead of its page title until removed. It travels with the tab across moves and parking. Stored as the node's `label`. A **Group page** keeps its name in its own URL instead.
_Avoid_: Label (in the UI), alias, custom title

**Tab group**:
A named, colored set of neighboring tabs that Firefox itself keeps, with a note added by Context Tree. It is not a **Tab node**: it sits at the top level and holds its own **Tab tree**.
_Avoid_: Folder, section, **Branch** (a parent tab with its descendants)

**Container**:
One of Firefox's own containers, which keeps the cookies of its tabs apart. Firefox fixes a tab's container when the tab opens, so **reopening** a **Tab node** in another container loads its page in a new tab, which takes the node's place.
_Avoid_: Profile, account, identity

**Group page**:
An extension page that stands in for a Sidebery group as a **Tab node**. Its name and its page title are the same thing: renaming it changes the page's heading, title, and URL. It can sit inside a **Tab group**, which is Firefox's own and has a separate name.
_Avoid_: Folder tab, group (a **Tab group** is different)

**Branch undo**:
The record of the latest closed **Branch** that can be recreated in its original **Context** and position.
_Avoid_: Undo stack, history

## Local clients

**Native host**:
The `context-tree` binary (`native-rs/`) that Firefox starts over native messaging. It relays requests from the local socket to the extension. The same binary is the command line, the MCP server and the Alfred backend.
_Avoid_: Bridge (that was the old Python host), daemon, server

**Client**:
A local tool that pairs with Context Tree under its own name, such as `cli`, `alfred` or an agent's MCP server. Each client has its own token in `~/.context-tree/clients/NAME.token` and its own **Scopes**. The interface and the docs say **tool**; only the API page says client.
_Avoid_: App, consumer

**Scopes**:
What a paired **Client** may do: read all **Contexts** or chosen ones, also read **Parked contexts**, read **Tab notes**, and propose **Action requests** (write), each kind of change with or without asking. The user picks them in Settings → Tools and agents and can edit or remove them there. While everything is approved automatically, every paired **Client** may read and change everything.
_Avoid_: Permissions (in the API), grant

**Review grant**:
The single read-only permission of protocol 2, made by the old Python bridge. Protocol 3 treats it as a read-only **Client** until the user revokes it.
_Avoid_: Using it for protocol 3 clients

**Pairing code**:
The short code derived from a credential digest that the user compares in Context Tree settings: `xxxx-xxxx-xxxx-xxxx` before approving a **Client**, `xxxx-xxxx` (the verification code) before approving an **Action request**.
_Avoid_: PIN, OTP

**Action request**:
A batch of up to 100 operations (move, close, note, reparent, archive) proposed by a **Client** with write scope. Each client has at most one pending or running batch. The interface and the docs say **request**. It runs as soon as it is approved, at most once.
_Avoid_: Job, command, plan

**Action snapshot**:
The tabs an **Action request** touches (the named tabs, their **Branches**, and the parents they attach to), recorded when it is submitted and rechecked on approval and during execution. Other tabs may change freely.
_Avoid_: Baseline

**Approval screen**:
The popup window that shows only the waiting **Action requests** from Settings, where the user approves or rejects an **Action request**. It is never bound to a **Context**, so it is in no **Tab tree** or **Action snapshot**.
_Avoid_: Approval window (a period of time, see below)

**Approval window**:
A five-minute period, started only from Context Tree settings, during which **Action requests** from every **Client** with write scope are approved automatically.
_Avoid_: Session, lease, auto-approve timer

**Approval policy**:
The persistent choice of what runs without asking: for each **Client**, the operation types in its level ("Don't ask", or "Skip asking for" under "Ask first"), or "Approve everything automatically" for all of them.
_Avoid_: Unrestricted mode (the old receipt label), trust mode

**Receipt**:
The client-visible result of an **Action request**: its state, approval mode, completed and total steps, the completed operations with their tabs, and the new revisions of the changed **Contexts**.
_Avoid_: Log entry

**Action event log**:
The read-only page listing **Receipts** of approved or executed **Action requests**, newest first.
_Avoid_: Audit log, history page
