# Approved Actions & Automation

> Propose exact batches of tab moves, closures, note edits, reparenting, or archiving, and approve them in Firefox.

A paired client can propose an exact batch of tab operations. Firefox shows every tab the batch will touch and runs it only when you approve—or immediately if you allow that tool to skip asking.

To propose changes, a client must be set to **Ask first** or **Don’t ask** (pair with `context-tree pair --write`, or change it later in Settings). A client can only modify contexts it may read; changing parked contexts requires **Parked contexts too**, and editing notes requires **Tab notes**.

## Propose and approve a batch

Create a JSON array of operations—for example, moving every tab and branch from one context to another:

```json
[
  {
    "type": "move",
    "source": "Hosting and previews",
    "destination": "Documentation",
    "all": true
  }
]
```

1. **Submit the batch:**
   ```sh
   context-tree apply plan.json --reason "Group the hosting docs"
   ```
   When approval is needed, `apply` prints a verification code and action ID and exits with code `4`:
   ```text
   Not applied yet. Approve code 4f2a-91c0 in Firefox. Run “Approve action” in the Context Tree command palette, or open Context Tree Settings → Tools and agents. Action 4f2a91c0….
   Then run: context-tree wait 4f2a91c0…
   ```

2. **Open the approval card in Firefox.** The toolbar button shows how many requests are waiting. Click it, then click the same message next to the scopes at the top of the palette. Or open the command palette (<kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux)) and run **Approve action** (opens in its own window so it won't disturb the target tabs), or check **Waiting for your approval** at the top of Context Tree Settings (**Home** or **Tools and agents**).

3. **Verify and approve.** Compare the verification code, read the reason, inspect the exact tab list and any warning about saved tabs that will be lost, and click **Approve and run now** (or **Reject request** to discard it). Firefox runs the batch immediately even if the client stopped waiting.

   [Image: A request from “Travel helper” with its reason, a code to compare, and the two tabs it wants to close]

4. **Read the result:**
   ```sh
   context-tree wait ACTION_ID
   ```

To submit and wait in one command, pass `--wait SECONDS` to `apply` (stopping the command while it waits withdraws the batch). If the batch is approved automatically, `apply` runs it right away and prints `Done.` with what changed.

**Input formats, management commands, and exit codes**

- **Input options:** `--reason` accepts up to 200 characters. The JSON file can also be an object `{"operations": [...], "reason": "..."}`, and `-` reads from standard input.
- **Wait timeout:** `context-tree wait` waits up to 120 seconds by default (`--wait SECONDS`, max 300).
- **Other commands:**
  - `context-tree action [ACTION_ID]` — shows a batch's state (defaults to this client's latest batch).
  - `context-tree cancel ACTION_ID` — withdraws this client's pending batch.
- **Exit codes:** `apply` and `wait` exit `0` when the batch ran, `4` while waiting for approval or still running, and `1` if it failed, was rejected, expired, or was cancelled.

## Operation schema

Each object in the array requires a `type` (up to **100 operations** per batch):

| Operation | Required fields | Optional fields |
| --- | --- | --- |
| `move` | `source`, `destination`, and either `all: true` or `tabIds` | `includeDescendants` |
| `close` | `context` and either `all: true` or `tabIds` | `includeDescendants` |
| `note` | `context`, `tabId`, `note` | — |
| `reparent` | `context`, `tabId`, `parentId` | — |
| `archive` | `context` | `note` |

- `archive` puts away a whole context: Firefox saves it, closes its window if it is open, and moves it to the [archive](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/guides/sidebar-and-contexts.md#archive). `note` replaces the context's note. Tools cannot see or restore archived contexts, so it must be the last operation on that context in the batch. If that window is older than the context and lacks saved tabs, only the user can decide to lose them: the batch is refused with `conflict`, and nothing in it runs.
- **Contexts** are referenced by exact name or stable context ID.
- **Tabs** are referenced by stable Context Tree tab IDs (from `context-tree context` or `context-tree search`, not Firefox's internal tab IDs).
- `parentId: null` moves a tab to the top level. In an open context, `reparent` also moves the tab in the tab strip, to follow the tree. A pinned tab can only have a pinned parent; anything else fails with `invalid_params`. The `pinned` field of a tab tells which ones are.
- `note` replaces the entire note (up to 10,000 characters); `""` clears it.
- `includeDescendants` defaults to `false`. Moving `all: true` preserves parent links; closing a parent attaches unselected children to the nearest surviving ancestor.

**Behavior with parked and empty contexts**

Changes within or between parked contexts update their saved trees while keeping them parked. Moves involving an open context may briefly open a parked context and park it again. A source context left empty stays saved with no tabs, and its window closes.

A change to an open context is saved right away, and changes nothing else in the saved context: saved tabs that aren't open, such as tabs you closed by hand since you last saved it, stay. A tab that the tool closes leaves the context, also when you had saved it. When a batch leaves a context with no tabs, its saved tabs that aren't open are removed too, and this can't be undone. The approval card then says how many saved tabs will be lost, and how many of them aren't open; the event log says how many that weren't open were removed. If the number that aren't open changes before you approve, the batch is refused with `stale_snapshot`.

## Safety guarantees

- **One batch per client:** Each client can have at most one pending or running batch at a time.
- **10-minute expiry:** Unapproved batches expire automatically after 10 minutes.
- **Snapshot verification:** Firefox checks that every touched tab is unchanged before running, and checks again before each step; if something moved or changed, the batch stops instead of guessing.
- **No rollback:** Completed steps stay applied if a later step fails or Firefox restarts mid-batch.

**Queueing, idempotency, snapshots, and result details**

- **Queueing & conflicts:** Submitting a second batch while one is pending or running returns a `conflict` error. **Waiting for your approval** shows one card per client side by side; since AI agents and your terminal share the `cli` client, they take turns.
- **Idempotency:** `apply` attaches a random idempotency key so retried calls return the existing batch instead of creating a duplicate.
- **What snapshots check:** On submission, Firefox records the URL, parent, note, pin, and container for every tab named in the batch, their branches, and target parents (or every tab when `all: true`). Unrelated tabs in the same context can still change freely, unless that changes how many of the lost tabs on the approval card aren't open. If any recorded tab changed when the batch starts, it stops with `stale_snapshot` and you should re-read and propose a fresh batch.
- **What each step checks:** Before every step, Firefox compares all tabs of the contexts that the step works on with the approved plan: which tabs there are, their order, parent, note, name, pin, container, and whether they are folded. Any difference stops the batch before that step, also when you open or close a tab there. URLs count only for the tabs that the step names, and for a new parent, because other pages can redirect at any time. (`archive` takes every tab of its context, so there every URL counts.) A tab that `close` names must still be at the URL on the approval card. For the other types, a tab that the batch itself opened from a parked context may also be where its page redirected to.
- **What counts as done:** A step is done when its own tabs have moved or closed, or have the note or the parent, whatever else happened in the window meanwhile. A tab that you open there stays open.
- **Partial runs & results:** If a step fails or Firefox restarts mid-batch, the result lists completed steps and warns that the current step may have partially run—inspect the contexts before proposing a follow-up. Finished results list each completed operation with its tabs, plus the new revision and tab count for each changed context.

## Automatic approvals

[**Context Tree Settings → Tools and agents**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-453/reference/settings.md#tools-and-agents) offers three ways to skip the approval card. Run `context-tree status` anytime to see the active approval mode.

### Five-minute approval window

Click **Allow for 5 minutes**. Every batch from write-enabled clients runs immediately inside `apply` until the timer ends (the deadline never extends). Click **Stop now** to end it early.

### Per tool

Each connected client has one of three levels:

| Level | What the tool can do |
| --- | --- |
| **Read only** | Reads allowed contexts and changes nothing |
| **Ask first** | Proposes changes; each batch waits for approval |
| **Don’t ask** | Applies any change in allowed contexts without asking |

Even on **Ask first**, you can skip approval for specific operation types: expand the client's details (or run **Choose automatic approvals** from the command palette) and tick **Move tabs & branches**, **Close tabs & archive contexts**, **Edit notes**, or **Change parents** under **Skip asking for**. Archiving with a note needs both **Close tabs & archive contexts** and **Edit notes**. Batches containing only ticked types run immediately; anything else still asks.

### Approve everything automatically

Turn on **Approve everything automatically** to let every paired client read all contexts (including parked ones and notes) and apply changes without asking. New clients still need their pairing code approved. Turning it off restores each tool's previous access and level.

> **Caution**
>
> With automatic approval on, a paired client can move or close tabs, replace notes, reparent trees, or archive contexts without asking. Closing tabs can lose unsaved work, removing parked tabs may have no restore path, and nothing is rolled back.

Except for **Approve everything automatically**, automatic approval never expands what a client can read—and it never grants access to page contents, cookies, passwords, or JavaScript/shell execution. Only Context Tree Settings can enable it, and revoking access or automatic approval stops a running batch after its current operation.

## Event log and analytics

- **Action event log** (command palette or Settings menu) lists approved batches newest first with client name, operation summaries, timestamps, approval method, completed steps, errors, and how many saved tabs that weren't open a batch removed.
- **Action analytics** (Settings, command palette, or the event log) shows daily counts and top actions over the last 7 or 30 days, stored locally in your Firefox profile.
