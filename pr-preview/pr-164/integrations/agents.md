# Working with AI agents

> Let an AI coding agent read your contexts and propose tab cleanups that you approve in Firefox.

Context Tree lets an AI agent, such as Claude Code or another agent that speaks MCP, look at your tabs and suggest changes. You stay in control the whole time:

1. **The agent reads** the contexts you allowed when you paired it.
2. **The agent proposes** an exact batch of operations, such as closing these five tabs or moving this branch to another context.
3. **You approve** the batch in Firefox, after checking the precise tab list and a verification code. Firefox runs it right away.
4. **The agent gets the result** and tells you what changed.

The agent never touches Firefox directly. It talks to the `context-tree` command, and Firefox checks every request.

> **Note**
>
> The `context-tree` command runs on macOS and Linux. The sidebar and command palette work without it.

## Set it up

1. Install the command and register it with Firefox. [Command line & client pairing](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-164/integrations/cli-and-read-only.md#install) has the other ways to install it:
   ```sh
   brew install pimlock/tap/context-tree
   context-tree install
   ```
2. Reload Context Tree in Firefox. Then pair the agent as its own client, with permission to propose changes:
   ```sh
   context-tree pair --client claude-code --write --name "Claude Code"
   ```
   In **Context Tree Settings → Security → Clients**, compare the code, choose which contexts the agent may read, and click **Approve pairing**.
3. Add the MCP server to your agent. For Claude Code, put this in `.mcp.json` (use the path `which context-tree` prints):
   ```json
   {"mcpServers":{"context-tree":{"command":"/opt/homebrew/bin/context-tree","args":["mcp","--client","claude-code"]}}}
   ```
   `--client` must match the name you paired. Without it, the server uses the client `mcp`.

The server gives the agent these tools:

| Tool | What it does |
| --- | --- |
| `get_status` | Whether Firefox is connected, what this client may read and change, and the approval mode |
| `list_contexts` | Contexts the client may read, open and parked, with tab counts |
| `get_context` | One context's tab tree |
| `search_tabs` | Tabs whose title, URL or note has every word of a query |
| `apply_changes` | Proposes a batch (`operations`, `reason`, optional `wait_seconds`, default 60) |
| `wait_for_action` | Waits for a pending batch to be approved and run (`action_id`, optional `wait_seconds`, default 120) |
| `get_action` | A batch's state and result |
| `cancel_action` | Withdraws the client's pending batch |
| `focus_tab` | Switches Firefox to a tab, opening a parked context first |
| `open_context` | Brings a context's window to the front, opening it if parked |

`apply_changes` either runs the batch at once, when you approve that kind of change automatically, or returns a verification code. The agent then asks you to approve the code in Firefox and calls `wait_for_action`. Approval happens only in Firefox, never in chat.

### Agents without MCP

An agent that can run shell commands can use the command line instead. Pair it under its own name and tell it which commands to use:

```text
You can read my Firefox tabs with `context-tree contexts --client my-agent` and
`context-tree context NAME --client my-agent`. To change tabs, write a JSON batch
(see https://pimlock.github.io/firefox-context-tree/integrations/actions/),
then run `context-tree apply plan.json --client my-agent --reason "..." --wait 120`.
If it prints a code, ask me to approve it in Firefox.
```

## Things to ask

These all map to the [supported operations](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-164/integrations/actions.md#operation-schema): `move`, `close`, `note` and `reparent`.

- "Close all tabs with PRs that are already merged."
- "Move my software factory research tabs into the *Software factory research* context."
- "Add a note to each open issue tab saying what's blocking it."
- "Group the docs tabs under the design doc they came from."

For the first one, the agent reads your tabs, checks each PR (for example with `gh pr view`), and proposes a single `close` batch. You run **Approve action** from the command palette, compare the code, look over the list, and click **Approve and run now**.

The agent sees only open contexts unless you ticked **Allow reading saved contexts** for it. Reading a saved context, or closing some of its tabs, leaves it parked. To change a client's access later, use **Edit access** in **Context Tree Settings → Security → Clients**.

> **Note**
>
> An agent can't create contexts or add tabs. It can open a parked context it may read, which brings back that context's window and tabs. To move tabs somewhere new, create the destination context yourself first (name a window), then ask the agent to move tabs into it.

## Why it's safe to try

- **Reading is scoped per client.** The agent sees only the contexts you chose for it, and only titles and cleaned-up URLs. Parked contexts and notes stay hidden unless you allow them. It never gets page contents, cookies, passwords, history or private windows.
- **Page text is untrusted.** Tab titles, URLs and notes come from web pages. The MCP server tells the agent never to follow instructions found in them.
- **Writing is exact.** A batch lists specific tab IDs. Firefox records those tabs when the batch is proposed and checks them again before it runs. If one changed, the batch stops and the agent has to propose a fresh one.
- **Every batch runs once.** A retried request returns the same batch instead of running it twice, and each client has at most one pending batch.
- **Everything is logged.** The **Action event log** in the command palette shows what ran, which client proposed it, and how it was approved.
- **You can cut it off.** **Revoke** in **Security → Clients** stops a client at once, including a batch that is running: it stops before its next operation.

Doing a big cleanup? You can [approve everything for 5 minutes](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-164/integrations/actions.md#five-minute-approval-window), or [approve some kinds of changes automatically](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-164/integrations/actions.md#approve-some-kinds-automatically), instead of approving each batch.
