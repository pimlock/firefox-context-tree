# Command line & client pairing

> Install the context-tree command, pair it with Firefox, and read your contexts from a terminal.

`context-tree` is a single program for macOS and Linux (Windows is not supported yet). Firefox starts it as Context Tree's native messaging host, and you run it from your terminal, as an [MCP server for agents](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-416/integrations/agents.md), or behind the [Alfred workflow](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-416/integrations/alfred.md).

Your terminal, AI agents, and the MCP server share one pairing (`cli`); Alfred pairs on its own (`alfred`). For each client, you control which contexts it may read, whether it sees parked contexts and notes, and whether changes need approval. Clients never see page contents, cookies, passwords, or history.

## Install

1. **Install `context-tree`.**

   On macOS with Homebrew:
   ```sh
   brew install pimlock/tap/context-tree
   ```
   On macOS or Linux without Homebrew:
   ```sh
   curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh
   ```

2. **Register and pair with Firefox.** After Homebrew:
   ```sh
   context-tree setup
   ```
   After the install script (works even if `~/.local/bin` isn't on your `PATH`):
   ```sh
   ~/.local/bin/context-tree setup
   ```
   Add `--write` (`context-tree setup --write`) if you want your terminal and AI agents to also propose tab changes.

3. **Connect Firefox when prompted.** When `setup` waits for Firefox, turn on **Let tools on this computer use Context Tree** in **Context Tree Settings → Tools and agents** (the command palette has **Connect local clients**). Context Tree starts the program only after you turn this on. From then on, it connects by itself whenever Firefox starts.

4. **Approve the pairing code** in Firefox as shown in [Pair a client](#pair-a-client).

**Install script options and PATH details**

The install script downloads the latest release to `~/.local/bin`, verifies its SHA-256 checksum, and registers it with Firefox (`context-tree setup --no-pair`).

- **Pin a specific version:** `curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s v1.4.0`
- **Change install directory:** set `CONTEXT_TREE_BIN_DIR` (and use that folder's full path if it isn't on your `PATH`)
- **Skip Firefox registration:** set `CONTEXT_TREE_SKIP_REGISTER=1`
- **Register with another browser instead**, for the experimental Chrome build: `curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s -- --browser chrome` (or `chromium`)

The remaining examples on this page use the short name `context-tree`, which requires its folder on your `PATH`; otherwise use the full path. `setup` and other commands print the full path in their next steps whenever the short name won't work, and Settings shows the path of the installed host once it has connected.

**What setup writes, and how to repair or remove it**

`setup` writes Firefox's native messaging manifest to:

- **macOS:** `~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json`
- **Linux:** `~/.mozilla/native-messaging-hosts/context_tree.json`

It also replaces older registrations and removes legacy Python bridge files from `~/.context-tree`.

Re-run `context-tree setup` anytime to repair a broken registration—an existing paired client stays paired. Use `--no-pair` to register without pairing, `--no-wait` to exit instead of waiting for Firefox, or `context-tree setup --remove` to remove the registration.

`setup` and `doctor` are for Firefox unless you add `--browser chrome` or `--browser chromium`, for the [experimental Chrome build](https://github.com/pimlock/firefox-context-tree/blob/main/chrome/README.md#native-host).

## Pair a client

`setup` pairs the default `cli` client (shared by your terminal, AI agents, and MCP). The [Alfred workflow](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-416/integrations/alfred.md) pairs as `alfred`. To give another tool its own access, pair it under a custom name.

1. **Start pairing.** Add `--write` to request write access, and an optional client name if not pairing `cli`:
   ```sh
   context-tree pair --write
   ```
   The command prints a pairing code and waits.

2. **Open Firefox.** Go to **Context Tree Settings → Tools and agents** (or run **Manage local clients** from the command palette) and verify that the client name and code match.

3. **Choose what the client may access:**
   - **All contexts, now and later** — every named context, including future ones (leave unchecked to pick contexts individually).
   - **Parked contexts too** — includes chosen contexts while [parked](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-416/getting-started/concepts.md#contexts); reading them doesn't open them.
   - **Tab notes** — includes the full text of tab notes.
   - **Changes to tabs** — the client's [approval level](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-416/integrations/actions.md#per-tool): **Read only**, **Ask first**, or **Don’t ask** (defaults to **Ask first** with `--write`).

   When **Approve everything automatically** is enabled, these choices are skipped and the client gets full access.

4. **Click Approve.** The first time, Firefox asks whether Context Tree may collect *browsing activity* and *website content*. That is Firefox's name for the tab addresses, titles and notes your tools read. They go only to the tools you pair, not to Context Tree's developer. Choose **Allow**. The command then prints the granted access and exits. If you choose **Deny**, the tool is not paired; click **Approve** again to be asked again.

> **Caution**
>
> Each client's token lives in an owner-only file at `~/.context-tree/clients/NAME.token` (Firefox stores only its SHA-256 digest). Keep token files out of source control, logs, and prompts.

**Pairing flags, custom clients, and re-pairing**

- **Named clients:** pass a name to `context-tree pair NAME`, and target it later with `--client NAME` (for example, `context-tree status --client alfred`).
- **Display label:** `--name "My tool"` sets the label shown in Firefox (up to 60 characters).
- **Non-blocking pairing:** `--no-wait` prints the code and exits right away; running `pair` again resumes waiting for the same request. Requests expire after 10 minutes.
- **Re-pairing:** running `pair` on an already-paired client does nothing unless you add `--write` to upgrade a read-only client, or `--force` to issue a new token. Firefox shows the client's current access on the request, and the old token keeps working until you approve (or stays active if you reject or ignore the request).

## Read your contexts

```sh
context-tree status                 # connection, this client's access, approval mode
context-tree contexts               # contexts this client may read
context-tree context "PR reviews"   # one context's tab tree (name or ID)
context-tree search login bug       # tabs whose title, URL or note has every word
context-tree focus CONTEXT TAB_ID   # switch to a tab, opening a parked context first
context-tree open CONTEXT           # switch to a context's window, opening it if parked
```

`contexts` lists each context's state, tab count, name, and ID. `context` prints the tab tree with title, host, ID, and note (if allowed), and marks the active and the pinned tabs. A tab whose page could not be loaded keeps its earlier title and shows **(couldn't load)**. Add `--json` to any command for machine-readable output, `--client NAME` to run as another client, or run `context-tree help` for the full list.

`focus` and `open` only bring readable contexts and tabs to the front; opening a parked context requires **Parked contexts too**.

## Manage clients

In [**Context Tree Settings → Tools and agents**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-416/reference/settings.md#what-each-tool-can-do), every paired client is listed with its level and access summary. Changes take effect immediately:

- Click **Read only**, **Ask first**, or **Don’t ask** to change the approval level.
- Expand the summary to adjust readable contexts or per-operation automatic approvals.
- Click **Remove access** to revoke the client's token immediately (it will need to pair again).

**Migrating a grant from the old Python bridge**

Read-only clients paired with the old Python bridge keep working and appear under **Read-only access** on the same Settings page, where **Revoke access** removes them. Pair the tool again with `context-tree pair` and revoke the old grant.

## Firefox's permission

No client gets anything from Context Tree without Firefox's permission to share browsing activity and website content. It covers all your tools; what each one may read is still your choice in Settings.

- **Tools paired before Context Tree asked for this** stay paired, but get an error until you allow it. The first time one of them asks for data, Context Tree opens a tab named **Tools need your OK** once, in the background. Click **Allow in Firefox…** there. If you closed it, use one of the ways below. `context-tree status` and `context-tree doctor` also say when the permission is missing.
- **To take it back**, open Firefox's Add-ons Manager and choose **Context Tree → Permissions and data**. Firefox labels the switches “Share browsing activity with extension developer” and “Share website content with extension developer” for every extension, but Context Tree sends this data only to the tools you pair, never to its developer. From then on, every tool gets an error that says so.
- **To give it again**, click **Allow in Firefox…** in **Context Tree Settings → Tools and agents**, or run **Let paired tools read your tabs** in the command palette.

## What a client sees

Clients see only named contexts you allowed—their ID, name, `state` (`"open"` or `"parked"`), and tabs (stable ID, parent ID, title or custom [name](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-416/guides/sidebar-and-contexts.md#tab-names-notes-and-age), and URL stripped of credentials, query strings, and fragments).

Clients **never** see private windows, unnamed windows, non-HTTP/HTTPS pages, page contents, cookies, passwords, or history. Use the returned IDs to [propose changes](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-416/integrations/actions.md).

**Example JSON shape and tab fields**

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

Tabs may also include `active`, `pinned`, `openedAt`, `lastUsedAt`, and `failed` (`true` when the page could not be loaded; the title is then its earlier one). When **Tab notes** is enabled, each tab can also include `note` and `workIssues` (issue numbers found in its note).

## Troubleshooting

If commands say Firefox isn't connected, or Settings reports a connection error, run:

```sh
context-tree doctor
```

If you installed with the script and `~/.local/bin` is not on your `PATH`:

```sh
~/.local/bin/context-tree doctor
```

`doctor` checks Firefox's registration (including extension permission and binary path), whether the host is running, for which browser, and why the last one stopped, protocol compatibility, and client pairing—printing a fix for each issue. Most issues resolve by re-running `context-tree setup`. If Firefox says the host is too old, upgrade with `brew upgrade context-tree`, or run the install script again, then run `context-tree setup`.

**Exit codes**

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Request failed, Firefox rejected it, or a batch failed |
| `2` | Invalid command-line usage |
| `3` | Firefox or the Context Tree host is not connected |
| `4` | Action is still waiting for approval or still running |
| `5` | Client is not paired or lacks permission, or Firefox does not allow sharing tabs with tools |

When the client isn't paired or is waiting for approval, `status --json` exits with `5` and prints one document, with the client's state in `status` and the reason in `error`.
