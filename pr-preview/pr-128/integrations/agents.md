# Working with AI agents

> Let an AI coding agent read your contexts and propose tab cleanups that you approve in Firefox.

Context Tree lets an AI agent, such as Claude Code or another terminal agent, look at your tabs and suggest changes. You stay in control the whole time:

1. **The agent reads** the contexts you approved, through the local CLI.
2. **The agent proposes** an exact batch of operations, such as closing these five tabs or moving this branch to another context.
3. **You approve** the batch in Firefox, after checking the precise tab list and a verification code.
4. **The agent executes** the batch once and gets a receipt.

The agent never touches Firefox directly. It runs `bridge/bridge.py` commands, and Firefox checks every request.

> **Note**
>
> The bridge is macOS only for now and needs [uv](https://docs.astral.sh/uv/). The sidebar and command palette work without it.

## Set it up

1. Clone the repository and install the native messaging host:
   ```sh
   git clone https://github.com/pimlock/firefox-context-tree.git
   cd firefox-context-tree
   uv run bridge/bridge.py install
   ```
2. Reload Context Tree in Firefox. Then pair read-only access and choose which contexts the agent may see. [Local CLI & Read-Only Pairing](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-128/integrations/cli-and-read-only.md) has the details:
   ```sh
   uv run bridge/bridge.py pair-review
   ```
3. Start your agent in the repository folder and tell it what the bridge can do. A short brief works well:
   ```text
   You can read my Firefox tabs with `uv run bridge/bridge.py review`.
   To change tabs, write a JSON batch (see docs/src/content/docs/integrations/actions.mdx),
   run `uv run bridge/bridge.py propose plan.json`, wait for me to approve it in
   Firefox, then run `uv run bridge/bridge.py execute REQUEST_ID`.
   ```

## Things to ask

These all map to the [supported operations](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-128/integrations/actions.md#operation-schema): `move`, `close`, `note` and `reparent`.

- "Close all tabs with PRs that are already merged."
- "Move my software factory research tabs into the *Software factory research* context."
- "Add a note to each open issue tab saying what's blocking it."
- "Group the docs tabs under the design doc they came from."

For the first one, the agent reads your tabs, checks each PR (for example with `gh pr view`), and proposes a single `close` batch. You open **Approve action** from the command palette, compare the code, look over the list, and click **Approve this batch once**.

The agent sees only open contexts by default. To include tabs in saved contexts, enable **Allow reading saved contexts** in **Context Tree Settings → Security → Read-only access**. Reading a saved context, or closing some of its tabs, leaves it closed.

> **Note**
>
> An agent can't create contexts or open new tabs. Create the destination context yourself first (name a window), then ask the agent to move tabs into it.

## Why it's safe to try

- **Reading is scoped.** The agent sees only the contexts you approved, and only titles and sanitized URLs. Saved contexts stay hidden unless you allow them. It never gets page contents, cookies, passwords, history or private windows. Tab notes are hidden unless you allow them.
- **Writing is exact.** A batch lists specific tab IDs. Before approval, and again before execution, Firefox checks that the tabs haven't changed. If anything moved, the batch is rejected and the agent has to propose a fresh one.
- **Every batch runs once.** Approvals expire after 10 minutes, and repeating `execute` returns the existing receipt instead of running the batch again.
- **Everything is logged.** The **Action event log** in the command palette shows what ran, when and how it was approved.

Doing a big cleanup? You can [approve everything for 5 minutes](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-128/integrations/actions.md#five-minute-approval-window) instead of clicking through each batch.
