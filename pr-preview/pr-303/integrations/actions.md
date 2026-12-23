# Approved Actions & Automation

> Propose exact batches of tab moves, closures, note edits, reparenting, or archiving, and approve them in Firefox.

A paired client can propose an exact batch of tab operations. Firefox shows you the batch, with every tab it touches, and runs it when you approve. You can also let a tool make changes without asking.

A client may propose changes only if it is set to **Ask first** or **Don’t ask**, which you choose when you [pair it](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-303/integrations/cli-and-read-only.md#pair-a-client) and can change later. Pair with `--write` to ask for it:

```sh
context-tree pair --write
```

A client can change only the contexts it may read. Changing a parked context needs **Parked contexts too**, and setting a note needs **Tab notes**.

## Propose and approve a batch

Write a JSON array of operations. For example, to move every tab and branch from one named context to another:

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

1. Submit it:
   ```sh
   context-tree apply plan.json --reason "Group the hosting docs"
   ```
   The reason (at most 200 characters) is shown on the approval card. The file can also be an object, `{"operations": [...], "reason": "..."}`, and `-` reads it from standard input.
2. If the batch needs your approval, the command prints a verification code and the action ID, and exits with code `4`:
   ```text
   Not applied yet. Approve code 4f2a-91c0 in Firefox. Run “Approve action” in the Context Tree command palette, or open Context Tree Settings → Tools and agents. Action 4f2a91c0….
   Then run: context-tree wait 4f2a91c0…
   ```
3. In Firefox, run **Approve action** from the command palette. It opens the approval screen in its own window, so it does not change the tabs in the request. Waiting batches also show at the top of Context Tree Settings, on **Home** and **Tools and agents**.
4. Under **Waiting for your approval**, find the card from your client. Compare the code, read the reason, and check each operation and its exact tab list.
5. Click **Approve and run now**. Firefox runs the batch at once, even if the client has stopped waiting. **Reject request** discards it.
6. Get the result:
   ```sh
   context-tree wait ACTION_ID
   ```
   It waits up to 120 seconds (`--wait SECONDS`, at most 300) and prints what changed.

To wait in one step, pass `--wait SECONDS` to `apply`. The command prints the code, waits for your approval, and prints the result. If you stop it while it waits, the batch is withdrawn.

If the batch is approved automatically (see below), `apply` runs it inside the call and prints `Done.` with what changed. There is no code to compare and nothing to wait for.

Other commands:

| Command | What it does |
| --- | --- |
| `context-tree action [ACTION_ID]` | Shows a batch's state. Without an ID, this client's latest batch. |
| `context-tree cancel ACTION_ID` | Withdraws this client's pending batch. |

`apply` and `wait` exit with `0` when the batch ran, `4` while it waits for approval or still runs, and `1` when it failed, was rejected, expired or was cancelled.

## Operation schema

Each object in the JSON array needs a `type`:

| Operation | Required fields | Optional fields |
| --- | --- | --- |
| `move` | `source`, `destination`, and either `all: true` or `tabIds` | `includeDescendants` |
| `close` | `context` and either `all: true` or `tabIds` | `includeDescendants` |
| `note` | `context`, `tabId`, `note` | — |
| `reparent` | `context`, `tabId`, `parentId` | — |
| `archive` | `context` | `note` |

- **Context references** are exact context names or stable context IDs.
- **Tab references** are stable Context Tree tab IDs (not Firefox's own tab IDs), as `context-tree context` and `context-tree search` print them.
- `parentId: null` makes a tab a top-level tab.
- `note` replaces the whole note (at most 10,000 characters); `""` removes it.
- `includeDescendants` defaults to `false`. Moving all tabs keeps parent links. Closing a parent keeps its unselected children and attaches them to the nearest surviving ancestor.
- `archive` puts away a whole context: Firefox saves it, closes its window if it is open, and moves it to the [archive](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-303/guides/sidebar-and-contexts.md#archive). `note` replaces the context's note. Tools cannot see, search or restore archived contexts, so it must be the last operation on that context in the batch.
- A batch has at most **100 operations**.
- Changes within or between parked contexts update their saved trees and leave them parked. Moves involving an open context may open a parked context for a moment and park it again. A source context left empty stays saved with no tabs, and its window closes.

## One batch per client

Each client has at most one pending or running batch. Submitting another returns a `conflict` error until the first one is approved, rejected, cancelled or expired. **Waiting for your approval** lists one card per client, so batches from several tools queue side by side. AI agents and your terminal share the `cli` client, so they take turns: one pending batch between them.

`apply` sends each batch with a random idempotency key. If the call is retried with the same key, Firefox returns the existing batch instead of creating a second one.

## Expiry, snapshots, and results

- A pending batch expires after **10 minutes**.
- When a batch is submitted, Firefox records the tabs it touches: the tabs it names, their branches, and the parents it attaches tabs to (or every tab of the context with `all: true`). For those tabs it records the URL, parent, note, pin and container. Other tabs in the same contexts can change freely.
- Firefox checks those tabs again when you approve and while the batch runs. If one changed, the batch stops with a `stale_snapshot` error. Read the tabs again and propose a fresh batch.
- Batches do not roll back. If a step fails or Firefox restarts mid-batch, the result lists the completed steps and warns that the current step may have partly run. Check the contexts before you propose a follow-up.
- A finished batch's result lists each completed operation with its tabs, and the new revision and tab count of each context it changed.

## Automatic approvals

**Context Tree Settings → Tools and agents** has three ways to skip the approval card.

### Five-minute approval window

Click **Allow for 5 minutes**. For five minutes, every batch from tools that may propose changes is approved and runs inside the `apply` call. The deadline never extends. Click **Stop now** to end it early.

### Per tool

Each connected tool has one of three levels:

| Level | What the tool can do |
| --- | --- |
| **Read only** | Reads the contexts you chose and changes nothing |
| **Ask first** | Proposes changes, and each batch waits for you |
| **Don’t ask** | Makes any change in the contexts you chose without asking |

A tool on **Ask first** can still skip the question for some kinds of changes. Open its details and tick them under **Skip asking for**: **Move tabs & branches**, **Close tabs & archive contexts**, **Edit notes**, **Change parents**. Archiving with a note also needs **Edit notes**. A batch made only of ticked kinds runs at once; any other batch still waits for you. Run **Choose automatic approvals** from the command palette to get there.

### Approve everything automatically

Turn on **Approve everything automatically** to let every paired client read all your contexts, including parked ones and notes, and change them without asking. A new client still needs its pairing code approved. Turning it off brings back the access and level each tool had.

> **Caution**
>
> While automatic approval is on, a paired client can move or close tabs, replace notes, or reparent trees without asking. Closures can lose unsaved work, removing parked tabs may have no restore path, and nothing is rolled back.

Except for **Approve everything automatically**, automatic approval does not let a client read more than you allowed. It never gives access to page contents, cookies, passwords, or JavaScript or shell execution. Only Context Tree's Settings can turn it on. Taking away access or automatic approval stops a running batch after its current operation.

`context-tree status` shows the current approval mode.

## Event log and analytics

- **Action event log** (from the command palette or the menu in Settings) lists approved batches newest first, with the client's name, operation summaries, times, approval method, completed steps and errors.
- **Action analytics** (from Settings, the command palette or the event log) shows daily counts and most-used actions over the last 7 or 30 days, stored in your Firefox profile.
