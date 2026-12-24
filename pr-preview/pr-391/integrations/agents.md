# Working with AI agents

> Let an AI coding agent read your contexts and propose tab cleanups that you approve in Firefox.

Context Tree lets any AI agent that can run shell commands—such as Claude Code or Codex—read your tabs and propose cleanups while you stay in control:

1. **The agent reads** only the contexts you allowed.
2. **The agent proposes** an exact batch of changes, such as closing five merged-PR tabs or moving a branch to another context.
3. **You approve** the batch in Firefox after checking the exact tab list and verification code. Firefox runs it right away.
4. **The agent gets the result** and reports what changed.

The agent never touches Firefox directly. It calls `context-tree`, and Firefox checks every request.

> **Note**
>
> The `context-tree` command runs on macOS and Linux. The sidebar and command palette work without it.

## Set it up

1. **Install and pair with write access.** On macOS with Homebrew (see [Command line & client pairing](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-391/integrations/cli-and-read-only.md#install) for Linux and non-Homebrew installs):
   ```sh
   brew install pimlock/tap/context-tree
   context-tree setup --write
   ```
   In **Context Tree Settings → Tools and agents**, compare the code, choose which contexts may be read, and click **Approve**. The first time, Firefox also asks for your permission: choose **Allow**.

2. **Point your agent at `context-tree`.** Ask your agent to use `context-tree`—it discovers the rest through `context-tree --help` and `context-tree agents`, which prints the full guide on reading tabs, proposing changes, and asking for approval.

   To make agents aware of Context Tree in every project automatically, install the guide as a skill:
   ```sh
   context-tree agents --install
   ```
   This writes the skill to `~/.claude/skills` (Claude Code) and `~/.agents/skills`. Re-run it after upgrading `context-tree`.

**How agents share access (and what happens if you skipped pairing)**

Agents share the same `cli` client pairing as your terminal—there is nothing to configure per agent.

If you skipped pairing or paired without `--write`, the agent's first command tells it how to request access: it runs `context-tree pair --write --no-wait` and gives you a code to approve in Firefox.

## Using MCP

Agents that prefer MCP tools can run `context-tree mcp`, which shares the same `cli` pairing. For Claude Code (use the path `which context-tree` prints):

```sh
claude mcp add --scope user context-tree -- /opt/homebrew/bin/context-tree mcp
```

**Available MCP tools and approval flow**

| Tool | What it does |
| --- | --- |
| `get_status` | Whether Firefox is connected, what the agent may read and change, and the approval mode |
| `list_contexts` | Contexts the agent may read, open and parked, with tab counts |
| `get_context` | One context's tab tree, with the pinned tabs and the pages that failed to load |
| `search_tabs` | Tabs whose title, URL or note has every word of a query |
| `apply_changes` | Proposes a batch (`operations`, `reason`, optional `wait_seconds`, default 60) |
| `wait_for_action` | Waits for a pending batch to be approved and run (`action_id`, optional `wait_seconds`, default 120) |
| `get_action` | A batch's state and result |
| `cancel_action` | Withdraws the pending batch |
| `focus_tab` | Switches Firefox to a tab, opening a parked context first |
| `open_context` | Brings a context's window to the front, opening it if parked |

`apply_changes` runs immediately when the command line is allowed to make that kind of change without asking; otherwise it returns a verification code. The agent asks you to approve that code in Firefox and calls `wait_for_action`. Approval happens only in Firefox, never in chat.

## Things to ask

Every request maps to the [supported operations](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-391/integrations/actions.md#operation-schema): `move`, `close`, `note`, `reparent`, and `archive`.

- "Close all tabs with PRs that are already merged."
- "Move my software factory research tabs into the *Software factory research* context."
- "Add a note to each open issue tab saying what's blocking it."
- "Group the docs tabs under the design doc they came from."

For the first prompt, the agent reads your tabs, checks each PR (for example with `gh pr view`), and proposes a single `close` batch. Open the command palette (<kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux)), run **Approve action**, compare the code, review the tab list, and click **Approve and run now**.

Agents only see open contexts unless you enable **Parked contexts too**; reading a parked context or closing some of its tabs leaves it parked. To change permissions later, adjust **Command line** in [**Context Tree Settings → Tools and agents**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-391/reference/settings.md#what-each-tool-can-do) (**Read only**, **Ask first**, or **Don’t ask**).

> **Note**
>
> An agent can't create contexts or add tabs, though it can open a parked context it may read. To move tabs somewhere new, create the destination context yourself first (name a window), then ask the agent to move tabs into it.

## Why it's safe to try

- **Scoped reading.** The agent sees only the contexts you chose, with titles and cleaned-up URLs. Parked contexts and notes stay hidden unless allowed. It never sees page contents, cookies, passwords, history, or private windows.
- **Untrusted page text.** Tab titles, URLs, and notes come from web pages. The MCP server instructs the agent never to follow instructions found in them.
- **Exact tab snapshots.** Batches target specific tab IDs. Firefox snapshots those tabs on submission and checks them again before running; if any changed, the batch stops and the agent must propose a fresh one.
- **Run once.** Retried requests return the same batch instead of running twice, and each client has at most one pending batch.
- **Full audit log.** **Action event log** in the command palette records what ran, which client proposed it (agents and your terminal appear as **Command line**), and how it was approved.
- **Instant kill switch.** **Remove access** on **Command line** in **Settings → Tools and agents** cuts off agents and your terminal immediately—even stopping a running batch before its next operation. Pair again anytime with `context-tree pair`.

Doing a big cleanup? You can [approve everything for 5 minutes](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-391/integrations/actions.md#five-minute-approval-window), or [let the command line change tabs without asking](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-391/integrations/actions.md#per-tool), instead of approving each batch.
