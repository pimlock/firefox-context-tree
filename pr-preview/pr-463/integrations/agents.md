# Work with an AI agent

> Let an AI agent on your computer read the tabs you choose and suggest changes that you approve in Firefox.

An AI agent that runs on your computer, such as Claude Code or Codex, can tidy your tabs for you. You stay in control:

1. The agent reads the contexts you allow. It can also bring them to the front, and open parked ones that it may read.
2. It proposes changes, such as closing five tabs.
3. You see the exact list in Firefox and approve it, or not.

You need macOS or Linux, and an agent that can run commands. Everything else in Context Tree works without this.

> **Note**
>
> What an agent reads usually goes to the company that runs its AI model. Allow only contexts that you would show it. See [Privacy](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-463/help/privacy.md#what-tools-can-read).

## Set it up

You do this once, in a terminal.

1. **Install the `context-tree` command.** On macOS with [Homebrew](https://brew.sh):
   ```sh
   brew install pimlock/tap/context-tree
   context-tree setup --write
   ```
   For Linux, or without Homebrew, see [Install](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-463/integrations/cli-and-read-only.md#install). `--write` lets the agent propose changes. Leave it out if it should only read.

2. **Allow it in Firefox.** When `setup` asks for it, open **Settings → Tools and agents** in Context Tree and turn on the first switch. A request named **Command line** appears. Check that its code is the one in the terminal, choose the contexts, and click **Approve**. The first time, Firefox asks for your permission too: click **Allow**.

3. **Tell your agent about it.** Say "use `context-tree`". It finds out the rest with `context-tree agents`, which prints a guide for agents. To make it known in every project:
   ```sh
   context-tree agents --install
   ```
   This writes the guide to `~/.claude/skills` and `~/.agents/skills`. Run it again after you update `context-tree`.

All your agents and your terminal share this one access, with the name **Command line**.

## Things to ask

- "Close the tabs about flights. They are booked."
- "Which tabs have I not looked at for a month?"
- "Move everything about the kitchen to the context *New kitchen*."
- "Add a note to each flat that says what it costs."
- "Close the tabs of pull requests that are merged."

When the agent proposes something, the Context Tree button in the toolbar shows a number. Click it, or run **Approve action** in the [command palette](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-463/guides/command-palette.md) (<kbd>Control+Command+K</kbd> (macOS) / <kbd>Alt+K</kbd> (Windows/Linux)). Compare the code, look at the list, and click **Approve and run now**. [More about approving](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-463/integrations/actions.md)

An agent can move and close tabs, write notes, change the tree and archive contexts. Without asking, it can go to a tab or context it may read, and open it if it is parked. But it can't make a new context or open new pages. To move tabs to a new context, make it first.

It sees parked contexts only if you tick **Parked contexts too**. You can change all this at any time in [**Settings → Tools and agents**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-463/reference/settings.md#what-each-tool-can-do).

## What protects your tabs

- **It sees little:** titles and addresses, and notes if you allow them. Never what is on a page, your passwords, your history or private windows.
- **It changes only the tabs in the request.** If one of them changed since, the request stops.
- **Each request runs once**, and an agent can have only one at a time.
- **Page titles can lie.** A website could put instructions for the agent in its title. The guide and the MCP server tell the agent not to follow them, but a model can still fall for it. This is why you approve the list.
- **You can look back.** **Action event log** in the palette lists what was done, for whom, and how it was approved.
- **You can stop it.** **Remove access** in Settings ends it at once, even in the middle of a request.

If you trust an agent with a big cleanup, you can [let it work without asking](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-463/integrations/actions.md#let-a-tool-change-tabs-without-asking), for five minutes or for good.

## Use MCP instead

Some agents work better with MCP, a standard way to give an AI model tools. `context-tree mcp` is such a server. It has the same access as the command line. For Claude Code:

```sh
claude mcp add --scope user context-tree -- /opt/homebrew/bin/context-tree mcp
```

Use the path that `which context-tree` prints.

**The MCP tools**

| Tool | What it does |
| --- | --- |
| `get_status` | Whether Firefox is connected, what the agent may read and change, and whether changes need approval |
| `list_contexts` | The contexts it may read, with their number of tabs |
| `get_context` | The tab tree of one context, with pinned tabs and pages that failed to load |
| `search_tabs` | Tabs whose title, address or note has every word of a query |
| `apply_changes` | Proposes changes (`operations`, `reason`, optional `wait_seconds`, 60 by default) |
| `wait_for_action` | Waits until a request is approved and done (`action_id`, optional `wait_seconds`, 120 by default) |
| `get_action` | The state and result of a request |
| `cancel_action` | Takes back a request that waits |
| `focus_tab` | Goes to a tab in Firefox, and opens its context first if it is parked |
| `open_context` | Goes to a context, and opens it if it is parked |

`apply_changes` runs at once if the command line may make this kind of change without asking. Otherwise it returns a code. The agent asks you to approve it in Firefox and calls `wait_for_action`. You can approve only in Firefox, never in the chat.

**If you skipped the setup**

The agent's first command tells it how to ask for access: it runs `context-tree pair --write --no-wait` and gives you a code to approve in Firefox.
