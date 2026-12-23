# Working with AI agents

> Let an AI coding agent read your contexts and propose tab cleanups that you approve in Firefox.

Context Tree lets an AI agent, such as Claude Code, Codex or any other agent that can run shell commands, look at your tabs and suggest changes. You stay in control the whole time:

1. **The agent reads** the contexts you allowed.
2. **The agent proposes** an exact batch of operations, such as closing these five tabs or moving this branch to another context.
3. **You approve** the batch in Firefox, after checking the precise tab list and a verification code. Firefox runs it right away.
4. **The agent gets the result** and tells you what changed.

The agent never touches Firefox directly. It runs the `context-tree` command, and Firefox checks every request.

> **Note**
>
> The `context-tree` command runs on macOS and Linux. The sidebar and command palette work without it.

## Set it up

1. Install the command and set it up, with permission to propose changes. [Command line & client pairing](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-303/integrations/cli-and-read-only.md#install) has the other ways to install it:
   ```sh
   brew install pimlock/tap/context-tree
   context-tree setup --write
   ```
   In **Context Tree Settings → Tools and agents**, compare the code, choose which contexts may be read, and click **Approve**.
2. Ask your agent to use `context-tree`. It finds the rest itself: `context-tree --help` points it to `context-tree agents`, which prints the full guide, including how to propose changes and when to ask you to approve them.

   To have your agents know about Context Tree in every project without asking, install the guide as a skill:
   ```sh
   context-tree agents --install
   ```
   This writes it to `~/.claude/skills` (Claude Code) and `~/.agents/skills` (agents that read that folder). Run it again after upgrading to update it.

Agents use the same access as your own terminal, the `cli` client. There is nothing to set up per agent. If you skipped step 1's pairing, or paired without `--write`, the agent's first command tells it how to ask: it runs `context-tree pair --write --no-wait` and gives you a code to approve in Firefox.

### MCP

Agents that prefer MCP tools can run `context-tree mcp`. It shares the same `cli` access. For Claude Code (use the path `which context-tree` prints):

```sh
claude mcp add --scope user context-tree -- /opt/homebrew/bin/context-tree mcp
```

The server gives the agent these tools:

| Tool | What it does |
| --- | --- |
| `get_status` | Whether Firefox is connected, what the agent may read and change, and the approval mode |
| `list_contexts` | Contexts the agent may read, open and parked, with tab counts |
| `get_context` | One context's tab tree |
| `search_tabs` | Tabs whose title, URL or note has every word of a query |
| `apply_changes` | Proposes a batch (`operations`, `reason`, optional `wait_seconds`, default 60) |
| `wait_for_action` | Waits for a pending batch to be approved and run (`action_id`, optional `wait_seconds`, default 120) |
| `get_action` | A batch's state and result |
| `cancel_action` | Withdraws the pending batch |
| `focus_tab` | Switches Firefox to a tab, opening a parked context first |
| `open_context` | Brings a context's window to the front, opening it if parked |

`apply_changes` either runs the batch at once, when the command line may make that kind of change without asking, or returns a verification code. The agent then asks you to approve the code in Firefox and calls `wait_for_action`. Approval happens only in Firefox, never in chat.

## Things to ask

These all map to the [supported operations](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-303/integrations/actions.md#operation-schema): `move`, `close`, `note`, `reparent` and `archive`.

- "Close all tabs with PRs that are already merged."
- "Move my software factory research tabs into the *Software factory research* context."
- "Add a note to each open issue tab saying what's blocking it."
- "Group the docs tabs under the design doc they came from."

For the first one, the agent reads your tabs, checks each PR (for example with `gh pr view`), and proposes a single `close` batch. You run **Approve action** from the command palette, compare the code, look over the list, and click **Approve and run now**.

The agent sees only open contexts unless you ticked **Parked contexts too**. Reading a saved context, or closing some of its tabs, leaves it parked. To change what agents and your terminal may do later, use **Command line** in **Context Tree Settings → Tools and agents**. It has one of three levels: **Read only**, **Ask first** or **Don’t ask**.

> **Note**
>
> An agent can't create contexts or add tabs. It can open a parked context it may read, which brings back that context's window and tabs. To move tabs somewhere new, create the destination context yourself first (name a window), then ask the agent to move tabs into it.

## Why it's safe to try

- **Reading is scoped.** The agent sees only the contexts you chose, and only titles and cleaned-up URLs. Parked contexts and notes stay hidden unless you allow them. It never gets page contents, cookies, passwords, history or private windows.
- **Page text is untrusted.** Tab titles, URLs and notes come from web pages. The MCP server tells the agent never to follow instructions found in them.
- **Writing is exact.** A batch lists specific tab IDs. Firefox records those tabs when the batch is proposed and checks them again before it runs. If one changed, the batch stops and the agent has to propose a fresh one.
- **Every batch runs once.** A retried request returns the same batch instead of running it twice, and each client has at most one pending batch.
- **Everything is logged.** The **Action event log** in the command palette shows what ran, which client proposed it, and how it was approved. Agents and your terminal appear as **Command line**.
- **You can cut it off.** **Remove access** on **Command line** in **Settings → Tools and agents** stops agents and your terminal at once, including a batch that is running: it stops before its next operation. Pair again with `context-tree pair`.

Doing a big cleanup? You can [approve everything for 5 minutes](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-303/integrations/actions.md#five-minute-approval-window), or [let the command line change tabs without asking](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-303/integrations/actions.md#per-tool), instead of approving each batch.
