# Changes and approval

> How a tool proposes changes to your tabs, how you approve them in Firefox, and how to let it work without asking.

A tool can propose changes to your tabs: move or close them, write notes, change the tree, or archive a context. It sends them as one **request**. Firefox shows you the tabs in it, and nothing changes until you approve, unless you [let the tool work without asking](#let-a-tool-change-tabs-without-asking).

The tool needs **Ask first** or **Don’t ask** in [**Settings → Tools and agents**](https://pimlock.github.io/context-tree/pr-preview/pr-469/reference/settings.md#what-each-tool-can-do). It can change only what it may read.

## Approve a request

1. **Open it.** The Context Tree button in the toolbar shows how many requests wait. Click it, and then the line about the request. Or run **Approve action** in the command palette (<kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux)). Requests also show at the top of Settings.

2. **Check it.** Is the code the one that the tool shows? Read the reason, and look at the tabs. If saved tabs will be lost, it says so.

   [Image: A request from “Travel helper” with its reason, a code to compare, and the two tabs it wants to close]

3. **Click Approve and run now**, or **Reject request**. It runs at once, even if the tool has stopped waiting.

A request that you don't answer ends after 10 minutes.

### A request was rejected

If you didn't reject it yourself, a tab in it has most likely changed since the tool looked. You may have closed or moved it. Firefox then stops instead of guessing. Ask the tool to look again and make a new request. Until you approve, changes to other tabs rarely matter. While the request runs, leave its contexts alone.

## Let a tool change tabs without asking

> **Caution**
>
> A tool that doesn't ask can close tabs, replace notes and archive contexts on its own. Text you typed into a page can be lost, and not everything can be undone.

### For five minutes

Click **Allow for 5 minutes** on a request or in **Settings → Tools and agents**. Every tool that may propose changes then makes them at once. After five minutes they ask again. **Stop now** ends it early.

### For one tool

In **Settings → Tools and agents**, each tool has three levels:

| Level | What the tool can do |
| --- | --- |
| **Read only** | Read the contexts you allowed, and go to them |
| **Ask first** | Propose changes. Each request waits for you |
| **Don’t ask** | Make any change in these contexts |

With **Ask first**, you can still allow some kinds of changes. Click the line below the tool, and tick them under **Skip asking for**: **Move tabs & branches**, **Close tabs & archive contexts**, **Edit notes** or **Change parents**. A request runs without asking only if everything in it is ticked. Archiving with a note needs both kinds.

Without asking, every tool can also go to a tab or context it may read, and open it if it is parked.

### For every tool

**Approve everything automatically** lets every approved tool read all your open and parked contexts, with their notes, and change them without asking. A new tool still needs your approval. When you turn it off, each tool has its earlier access again.

No setting lets a tool see what is on a page, your cookies or passwords, or run code. Only you can change these settings, in Firefox. If you take access away while a request runs, it stops after the current step.

## See what tools did

- **Action event log**, in the palette and in Settings, lists the requests that were approved, among the last 100: the tool, the changes, when, how it was approved, and any error.
- **Action analytics** counts what you and your tools did on each of the last 30 days. The numbers stay in Firefox.

## Propose a change

This part is for people who write commands or tools. Put the changes in a file, as a JSON list:

```json
[
  {
    "type": "move",
    "source": "Flat hunt",
    "destination": "New kitchen",
    "all": true
  }
]
```

1. **Send it:**
   ```sh
   context-tree apply plan.json --reason "We found a flat"
   ```
   If it needs approval, the command prints a code and an action ID, and ends with exit code `4`:
   ```text
   Not applied yet. Approve code 4f2a-91c0 in Firefox. Run “Approve action” in the Context Tree command palette, or open Context Tree Settings → Tools and agents. Action 4f2a91c0….
   Then run: context-tree wait 4f2a91c0…
   ```

2. **Approve it in Firefox.**

3. **Read the result:**
   ```sh
   context-tree wait ACTION_ID
   ```

To do all this in one command, add `--wait SECONDS` to `apply`. If you stop the command while it waits, the request is taken back. A change that needs no approval runs at once, and `apply` prints `Done.` and what changed.

**Options, other commands and exit codes**

- **`--reason`** can have up to 200 characters.
- **The file** can also be `{"operations": [...], "reason": "..."}`, and `-` reads it from standard input.
- **`context-tree wait`** waits up to 120 seconds, or as long as `--wait SECONDS` says, at most 300.
- **`context-tree action [ACTION_ID]`** shows the state of a request, or of the tool's latest one.
- **`context-tree cancel ACTION_ID`** takes back a request that waits.
- **Exit codes** of `apply`, `wait` and `action`: `0` when it is done, `4` while it waits or runs, and `1` if it failed, was rejected or cancelled, or ended.

## Kinds of changes

A request has up to **100 operations**. Each has a `type`:

| `type` | Needs | Can have |
| --- | --- | --- |
| `move` | `source`, `destination`, and `all: true` or `tabIds` | `includeDescendants` |
| `close` | `context`, and `all: true` or `tabIds` | `includeDescendants` |
| `note` | `context`, `note` | `tabId` |
| `reparent` | `context`, `tabId`, `parentId` | |
| `archive` | `context` | `note` |

- **A context** is its exact name or its ID. **A tab** is its ID from `context-tree context` or `context-tree search`, not Firefox's own number for it.
- **`note`** replaces the whole note, up to 10,000 characters. `""` removes it. Without `tabId`, and with `archive`, it is the note of the context.
- **`reparent`** puts a tab under another one, and Firefox's tab bar follows. `parentId: null` puts it at the top level. A pinned tab can only go under a pinned one, and a tab and its parent must be in the same tab group. Otherwise it fails with `invalid_params`, and the message says why.
- **`includeDescendants`** takes the child tabs along. It is `false` unless you set it. When a parent closes or leaves without them, they move up to the nearest tab above that stays.
- **`archive`** saves a context, closes its window (or all of them, if several show it), and puts it in the [archive](https://pimlock.github.io/context-tree/pr-preview/pr-469/guides/contexts.md#archive). Tools can't see it or bring it back after that, so it must be the last operation on its context. If the window lacks saved tabs that you didn't close, only you can decide to lose them: the request is refused with `conflict`, and nothing in it runs.
- Changing a parked context needs **Parked contexts too**. Changing notes needs **Tab notes**.

**Parked contexts, and contexts that become empty**

A change in a parked context leaves it parked. A move between an open and a parked one can open the parked one for a moment. If a move leaves a context without tabs, its window closes and the context stays, empty.

A change in an open context is saved at once and changes nothing else that is saved: saved tabs that aren't open stay. A tab that the tool closes leaves the context, also if you had saved it.

If a request leaves a context without tabs, its saved tabs that aren't open are removed too, and this can't be undone. The request says how many will be lost, and how many of them aren't open. The event log says how many that weren't open were removed. If their number changes before you approve, the request is refused with `stale_snapshot`.

## What protects your tabs

- **One at a time:** a tool has at most one request that waits or runs.
- **Only the tabs in the request:** Firefox compares them before it starts and before each step, and stops if something is different.
- **No way back for a part:** if a step fails, or Firefox closes in the middle, the steps before it stay done.

**The exact rules**

- **A second request** gets a `conflict` error while the first waits or runs. Requests of different tools show next to each other. Your agents and your terminal are one tool, `cli`, so they take turns.
- **Sent twice, run once:** `apply` adds a random key, so a repeated call returns the same request.
- **What is compared at the start:** the address, parent, note, pin and container of every tab in the request, of their branches, and of new parents. With `all: true`, and for `archive`, of every tab. Also the note of the context, for `archive` and for a `note` without `tabId`. Other tabs in the context can change, unless that changes how many of the lost tabs in the request aren't open. If one of the compared tabs changed, the request ends with `stale_snapshot`.
- **What is compared before each step:** all tabs of the contexts in that step, with their order, parent, note, name, pin and container, and whether they are collapsed. Any difference stops the request there, also when you open or close a tab. Addresses count only for the tabs that the step names and for a new parent, because other pages can redirect at any time. For `archive`, every address counts. A tab that `close` names must still be at the address in the request. For the other kinds, a tab that the request itself opened from a parked context can also be where its page redirected to.
- **When a step is done:** when its own tabs have moved or closed, or have the note or the parent, whatever else happened in the window. A tab that you open there stays open.
- **When it stops in the middle:** the result lists the steps that are done, and says that the current one may be done in part. Look at the contexts before you try again. A finished result lists each operation with its tabs, and the new revision and number of tabs of each context.
