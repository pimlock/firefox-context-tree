# The context-tree command

> Install the context-tree command, allow it in Firefox, and read your contexts from a terminal.

`context-tree` is a small program for the terminal, for macOS and Linux. It connects other tools with Context Tree: your terminal, [AI agents](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/integrations/agents.md) and [Alfred](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/integrations/alfred.md). You don't need it for anything in Firefox itself.

Each tool has a name and its own access. Your terminal and your agents share the name `cli`, which Firefox shows as **Command line**. Alfred has the name `alfred`.

## Install

1. **Install the program.**

   On macOS with Homebrew:
   ```sh
   brew install pimlock/tap/context-tree
   ```
   On macOS or Linux without Homebrew:
   ```sh
   curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh
   ```

2. **Connect it with Firefox.** After Homebrew:
   ```sh
   context-tree setup
   ```
   After the install script:
   ```sh
   ~/.local/bin/context-tree setup
   ```
   Add `--write` if your terminal and agents should also propose changes.

3. **Allow the connection.** When `setup` waits for Firefox, turn on **Let tools on this computer use Context Tree** in **Context Tree Settings → Tools and agents** (the command palette has **Connect tools**). Context Tree doesn't start the program before you do this. After that, it connects by itself whenever Firefox starts.

4. **Approve the tool**, as described below.

**Options of the install script, and your PATH**

The script downloads the latest version to `~/.local/bin`, checks its SHA-256 checksum, and registers it with Firefox (`context-tree setup --no-pair`).

- **A certain version:** `curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s v1.4.0`
- **Another folder:** set `CONTEXT_TREE_BIN_DIR`
- **Without registering it:** set `CONTEXT_TREE_SKIP_REGISTER=1`
- **For the experimental Chrome version:** `curl -fsSL https://pimlock.github.io/firefox-context-tree/install.sh | sh -s -- --browser chrome` (or `chromium`)

The examples on this page use the short name `context-tree`. It works if its folder is on your `PATH`. If not, use the full path. The commands themselves print the full path when it is needed, and Settings shows it once the program has connected.

**What setup writes, and how to repair or remove it**

`setup` writes a small file that tells Firefox where the program is:

- **macOS:** `~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json`
- **Linux:** `~/.mozilla/native-messaging-hosts/context_tree.json`

It also replaces older ones, and removes the files of the old Python bridge from `~/.context-tree`.

Run `context-tree setup` again to repair the connection. Tools you approved stay approved. `--no-pair` only registers the program, `--no-wait` doesn't wait for Firefox, and `context-tree setup --remove` removes the file. [Remove everything](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/help/privacy.md#remove-everything) has the rest.

`setup` and `doctor` are for Firefox, unless you add `--browser chrome` or `--browser chromium` for the [experimental Chrome version](https://github.com/pimlock/firefox-context-tree/blob/main/chrome/README.md#native-host).

## Approve a tool

`setup` asks for access for the command line. Any other tool asks the same way:

1. **Ask.** `--write` asks to propose changes too. Without a name, it is the command line.
   ```sh
   context-tree pair --write
   ```
   The command prints a code and waits.

2. **Find the request in Firefox:** open **Settings → Tools and agents**, or run **Manage tools** in the command palette. Check that the name and the code are the same.

3. **Choose what it may do.**
   - **All contexts, now and later**, or only the ones you tick.
   - **Parked contexts too**: also read them while they are parked. Reading doesn't open them.
   - **Tab notes**: also read your notes.
   - **Changes to tabs**: **Read only**, **Ask first** or **Don’t ask**. See [Changes and approval](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/integrations/actions.md).

4. **Click Approve.** The first time, Firefox asks for its permission as well. Choose **Allow**. If you choose **Deny**, the tool is not approved, and you can click **Approve** again.

While **Approve everything automatically** is on, there is nothing to choose: the tool gets full access.

> **Caution**
>
> Each tool that you connect with this command has a secret key in `~/.context-tree/clients/NAME.token`. Other accounts on your computer can't read the file, and Firefox keeps only a fingerprint of it. Don't put it in a repository, a log or a chat.

**Names and options for pair**

- **Another tool with its own access:** `context-tree pair NAME`, and then `--client NAME` with every command, as in `context-tree status --client alfred`.
- **The name that Firefox shows:** `--name "My tool"`, up to 60 characters.
- **Don't wait:** `--no-wait` prints the code and ends. Run `pair` again to wait for the same request. It ends after 10 minutes.
- **Ask again:** `pair` does nothing for a tool that is approved, unless you add `--write` to a tool that could only read, or `--force` for a new key. Firefox shows what the tool may do now. The old key works until you approve, and stays if you don't.

## Read your contexts

```sh
context-tree status                 # the connection, and what this tool may do
context-tree contexts               # the contexts it may read
context-tree context "Flat hunt"    # the tab tree of one context, by name or ID
context-tree search garden view     # tabs whose title, address or note has every word
context-tree focus CONTEXT TAB_ID   # go to a tab in Firefox, and open its context first if it is parked
context-tree open CONTEXT           # go to a context, and open it if it is parked
```

`contexts` shows each context's state, number of tabs, name and ID. `context` shows each tab's title, site, ID and note, if notes are allowed, and marks the active and pinned tabs. A tab that failed to load has its earlier title and **(couldn't load)**.

Add `--json` for output that programs can read. `context-tree help` lists everything. To change tabs, see [Changes and approval](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/integrations/actions.md#propose-a-change).

## Change or remove access

[**Settings → Tools and agents**](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-452/reference/settings.md#what-each-tool-can-do) lists every approved tool. A change works at once, also for a request that is running:

- Click **Read only**, **Ask first** or **Don’t ask**.
- Click the line below to choose other contexts, or kinds of changes that need no approval.
- Click **Remove access** to end it. The tool has to ask again.

**Tools that you connected with the old Python bridge**

They still work, but can't change tabs. Settings shows them under **Read-only access**. To use everything, install `context-tree`, run `context-tree setup`, and approve the tool again. Then click **Revoke access** for the old one.

## What a tool can read

A tool gets only the contexts you allowed. For each one it gets the name, whether it is open or parked, and its tabs:

- the title, or your own name for the tab
- the address, without what follows a `?` or `#`
- its place in the tree, and whether it is pinned, active, or failed to load
- when it was opened and last viewed
- the notes of tabs and of the context, if you ticked **Tab notes**

It never gets unnamed or private windows, archived contexts, tabs that aren't web pages, or addresses with a user name in them. It never gets what is on a page, cookies, passwords or your history.

**How it looks as JSON**

```json
{
  "id": "<stable context ID>",
  "name": "Flat hunt",
  "state": "parked",
  "tabs": [
    {"id": "<stable tab ID>", "parentId": null, "title": "Sunny flat with a balcony", "url": "https://homefinder.example/sunny-flat"}
  ]
}
```

Tabs can also have `active`, `pinned`, `openedAt`, `lastUsedAt`, and `failed`, which is `true` when the page could not be loaded. With **Tab notes**, contexts and tabs have a `note`, and tabs have `workIssues`, the issue numbers in their note.

## Firefox's permission

Firefox has its own switch for data that leaves an add-on. Without it, no tool can read any of your tabs. A tool still gets the version of Context Tree, and whether you approved it. Firefox asks for it when you approve your first tool, and calls it **browsing activity** and **website content**. That means the addresses, titles and notes of your tabs.

Firefox's text says that the data goes to the developer. That is the same text for every add-on. Context Tree sends it only to the tools you approved.

- **To take it back:** open Firefox's **Add-ons Manager**, then **Context Tree → Permissions and data**. Every tool then gets an error that says so.
- **To give it again:** click **Allow in Firefox…** in **Settings → Tools and agents**, or run **Let paired tools read your tabs** in the palette.

If you approved a tool before this permission existed, Context Tree opens a tab named **Tools need your OK** once, when the tool first asks for something. Click **Allow in Firefox…** there. The tools stay approved. `context-tree status` and `context-tree doctor` also tell you when it is missing.

## When it does not work

This command finds most problems and says how to fix each one:

```sh
context-tree doctor
```

If you used the install script and `~/.local/bin` is not on your `PATH`:

```sh
~/.local/bin/context-tree doctor
```

It checks whether Firefox knows the program, whether the program runs and for which browser, whether the versions fit, and which access you have. Running `context-tree setup` again often helps.

### Firefox is not connected

This is exit code 3. Run `context-tree doctor` first, and then `context-tree setup`. In Firefox, check the first switch in **Settings → Tools and agents**. If it is on, turn it off and on.

If Firefox says that the program is too old, update it with `brew upgrade context-tree`, or run the install script again, then run `context-tree setup`.

### Not paired or not allowed

This is exit code 5. The tool isn't approved yet, or you removed it: run `context-tree pair` and approve it in Firefox. If it can read but not change tabs, run `context-tree pair --write`, or choose **Ask first** in Settings. If the message is about sharing tabs, see [Firefox's permission](#firefoxs-permission).

**All exit codes**

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | The request failed, Firefox refused it, or a change failed |
| `2` | The command was written in a wrong way |
| `3` | Firefox or the program that Firefox starts is not connected |
| `4` | A change still waits for approval, or is still running |
| `5` | The tool is not approved, is not allowed to do this, or Firefox doesn't allow sharing tabs |

If the tool isn't approved yet, `status --json` ends with `5` and prints one document, with the state in `status` and the reason in `error`.
