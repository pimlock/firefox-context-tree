# Command line & client pairing

> Install the context-tree command, pair it with Firefox, and read your contexts from a terminal.

`context-tree` is one program that does four jobs: Firefox starts it as Context Tree's native messaging host, and you run it as a command line, as an [MCP server for agents](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-199/integrations/agents.md), and as the backend of the [Alfred workflow](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-199/integrations/alfred.md). It runs on macOS and Linux. Windows is not supported yet.

Your terminal, AI agents and the MCP server share one pairing, the `cli` client; Alfred pairs on its own. For each client you choose which contexts it may read, whether it sees parked contexts and notes, and whether its changes need your approval. A client never sees page contents, cookies, passwords or history.

## Install

1. Install the command.

   On macOS with Homebrew:
   ```sh
   brew install pimlock/tap/context-tree
   ```
   On macOS or Linux without Homebrew, the install script downloads the latest release to `~/.local/bin`, checks its SHA-256, and registers it with Firefox (`context-tree setup --no-pair`):
   ```sh
   curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh
   ```
   Pass a tag to install a specific release (`curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s v1.4.0`). `CONTEXT_TREE_BIN_DIR` changes the folder, and `CONTEXT_TREE_SKIP_REGISTER=1` skips the registration.
2. Set it up. After Homebrew:
   ```sh
   context-tree setup
   ```
   After the install script, use the full path, which also works while `~/.local/bin` is not on your `PATH`:
   ```sh
   ~/.local/bin/context-tree setup
   ```
   If you set `CONTEXT_TREE_BIN_DIR`, use that folder instead. The other examples on this page use the short name, which needs the folder on your `PATH`. Without it, use the full path there too. `setup` and the other commands print the full path in their next steps when the short name would not work, and Settings always shows it on Linux.

   `setup` registers the command with Firefox: it writes the native messaging manifest to `~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json` on macOS, or `~/.mozilla/native-messaging-hosts/context_tree.json` on Linux. It also replaces a registration left by an older version and removes files the old Python bridge left in `~/.context-tree`.
3. When `setup` says it is waiting for Firefox, reload Context Tree in Firefox, or turn on **Let tools on this computer use Context Tree** in **Context Tree Settings → Tools and agents**. The command palette has **Connect local clients** too.
4. `setup` then pairs this command line: it prints a pairing code and waits for you to approve it, as described in [Pair a client](#pair-a-client). Add `--write` (`context-tree setup --write`) if the command line and AI agents should also propose changes.

Run `context-tree setup` again whenever something stops working. It repairs the registration and leaves a paired client as it is. `--no-pair` only registers, and `--no-wait` gives up instead of waiting for Firefox. `context-tree setup --remove` removes the registration.

## Pair a client

`setup` pairs the command line, whose client name is `cli`. AI agents and the MCP server use it too. The [Alfred workflow](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-199/integrations/alfred.md) pairs as `alfred`. To give another tool access of its own, pair it under its own name.

1. Ask to pair. Add `--write` if the client should also propose changes, and a name for a client other than the command line:
   ```sh
   context-tree pair --write
   ```
   The command prints a pairing code and waits for you to approve it.
2. In Firefox, open **Context Tree Settings → Tools and agents** (or run **Manage local clients** from the command palette). The request shows the client's name and the same code. Approve only if the codes match.
3. Choose what the client may read:
   - **All contexts, now and later** includes every named context, also ones you create later. Leave it clear to pick contexts one by one.
   - **Parked contexts too** adds the chosen contexts while they are [parked](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-199/getting-started/concepts.md#contexts). Reading one does not open it.
   - **Tab notes** adds the full text of tab notes.
   - **Changes to tabs** is the client's [level](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-199/integrations/actions.md#per-tool): **Read only**, **Ask first** or **Don’t ask**. It starts on **Ask first** when the client asked with `--write`.

   While **Approve everything automatically** is on, there is nothing to choose: the client gets full access.
4. Click **Approve**. The command prints what the client may do and exits.

`context-tree pair` without a name pairs the command line. Commands pick another client with `--client NAME`, for example `context-tree status --client alfred`.

`--name` sets the label Firefox shows (at most 60 characters). `--no-wait` prints the code and returns at once; running `pair` again picks up the same request and waits for it. A pairing request expires after 10 minutes. Running `pair` for a client that is already paired does nothing, unless you add `--write` to a read-only client. Add `--force` to pair again with a new token. When a paired client asks again, Firefox shows its current access on the request, and approving updates that client. Its old token keeps working until you approve, and stays if you reject or ignore the request.

> **Caution**
>
> Each client's token is in an owner-only file, `~/.context-tree/clients/NAME.token`. Firefox keeps only its SHA-256 digest. Keep the file out of source control, logs and prompts.

## Read your contexts

```sh
context-tree status                 # connection, this client's access, approval mode
context-tree contexts               # contexts this client may read
context-tree context "PR reviews"   # one context's tab tree (name or ID)
context-tree search login bug       # tabs whose title, URL or note has every word
context-tree focus CONTEXT TAB_ID   # switch to a tab, opening a parked context first
context-tree open CONTEXT           # switch to a context's window, opening it if parked
```

`contexts` prints one line per context with its state, tab count, name and ID. `context` prints the tree, with each tab's title, host and ID, and its note when the client may read notes. Add `--json` to any command for machine-readable output, and `--client NAME` to act as another paired client. `context-tree help` lists every command.

`focus` and `open` only change which window and tab are in front, and only for contexts the client may read. Opening a parked context needs **Parked contexts too**.

## Manage clients

**Context Tree Settings → Tools and agents** lists every paired client with its level and a summary of its access. Changes are saved at once:

- Click **Read only**, **Ask first** or **Don’t ask** to change its level.
- Open the summary to choose what it can see and which changes may skip the question.
- **Remove access** removes the client at once. Its token stops working, and the client has to pair again.

If you paired a read-only client with the old Python bridge, its grant still works and shows under **Read-only access** on the same page, where **Revoke access** removes it. Pair the tool again with `context-tree pair` and revoke the old grant.

## What a client sees

A context has its ID, name, `state` (`"open"` with a window, `"parked"` without one) and its tabs. A tab has a stable ID, its parent's ID, its title (its [name](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-199/guides/sidebar-and-contexts.md#tab-names-notes-and-age) when it has one), and its URL without credentials, query string or fragment. It may also have `active`, `openedAt`, `lastUsedAt`, and `note` when the client may read notes.

```json
{
  "id": "<stable context ID>",
  "name": "PR reviews",
  "state": "parked",
  "tabs": [
    {"id": "<stable tab ID>", "parentId": null, "title": "Fix login", "url": "https://github.com/acme/app/pull/12"}
  ]
}
```

Clients never see private windows, unnamed windows, pages that are not HTTP or HTTPS, page contents, cookies, passwords or history. Use the returned IDs to [propose changes](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-199/integrations/actions.md).

With notes, a tab also has `workIssues`: the issue numbers found in its note.

## Troubleshooting

If a command says Firefox is not connected, or Settings shows a problem with the connection, run:

```sh
context-tree doctor
```

After the install script, the full path works too:

```sh
~/.local/bin/context-tree doctor
```

It checks the Firefox registration (including that it allows this extension and starts this binary), whether a host is running and why the last one stopped, the extension's protocol, and this client's pairing. Each problem comes with a fix. Most are fixed by running `context-tree setup` again. If Firefox says the host is too old, update it (`brew upgrade context-tree`, or run the install script again), then run `context-tree setup`.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | The request failed, Firefox rejected it, or a batch failed |
| `2` | Invalid command-line usage |
| `3` | Firefox or the Context Tree host is not connected |
| `4` | An action is still waiting for approval, or still running |
| `5` | This client is not paired, or may not do this |
