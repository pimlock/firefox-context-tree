# Local CLI & Read-Only Pairing

> Pair a read-only macOS CLI client over Firefox native messaging to inspect approved contexts.

Context Tree includes a local macOS bridge (`bridge/bridge.py`) backed by Firefox native messaging. Local clients can pair for read-only access to approved named contexts without exposing cookies, page contents, or write capabilities.

## Pair a read-only client on macOS

1. Install or update the native messaging host:
   ```sh
   uv run bridge/bridge.py install
   ```
2. Reload Context Tree in Firefox. If the host is disconnected, click **Connect local clients** in **Context Tree Settings → Security → Local connection**, or run **Connect local clients** from the command palette.
3. Start pairing from the CLI:
   ```sh
   uv run bridge/bridge.py pair-review
   ```
   Compare the displayed code in **Context Tree Settings → Security → Read-only access**.
4. Select the named contexts to share and click **Approve read-only access**. Optionally enable **Allow reading saved contexts** to include those contexts while they are closed, and **Allow reading tab notes** to include complete note text.
5. Read the tabs in approved contexts:
   ```sh
   uv run bridge/bridge.py review
   ```

> **Caution**
>
> The read-only credential is stored in an owner-only file at `~/.context-tree/review.token`. Keep it out of source control, logs, and prompts.

## Troubleshooting the connection

If **Connect local clients** fails, check the setup:

```sh
uv run bridge/bridge.py doctor
```

It checks the Firefox registration in `~/Library/Application Support/Mozilla/NativeMessagingHosts/context_tree.json` (including that it allows this extension's ID), the launcher and its Python interpreter, and whether a host is already running (with its PID). Each problem comes with a fix; most are fixed by running `install` again, which also replaces a registration left by an older or locally built version.

## Managing scope and revoking access

In **Context Tree Settings → Security → Read-only access** (or run **Manage read-only access** from the command palette):

- Click **Save access** to update the approved contexts, saved-context setting, or note setting.
- Click **Revoke access** to invalidate the credential immediately. Pair again after revoking or rotating.
- Enable **Allow all contexts** to include all current and future named contexts (this hides individual context checkboxes). Clear it to choose specific contexts (**Select all** selects only the current list).
- Enable **Allow reading saved contexts** to also read the approved contexts that are [parked](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-159/getting-started/concepts.md#contexts). It is off by default, and grants approved before this option existed read open contexts only until you enable it and click **Save access**. It never adds a context you have not approved.

## What read-only access exposes

Read-only access returns:

- Context names, stable IDs, and `state`: `"open"` for a context with a window, `"parked"` for a saved context without one
- Stable tab IDs, web tab titles (a tab's [name](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-159/guides/sidebar-and-contexts.md#tab-names-notes-and-age) when it has one), sanitized HTTP/HTTPS URLs (without credentials, query strings, or fragments), and parent relationships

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

Parked contexts appear only with **Allow reading saved contexts**. They follow the same URL, title, and note rules as open ones, and reading them does not open them. Use the returned IDs to [propose changes](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-159/integrations/actions.md) to their tabs.

It **excludes** private windows, unnamed windows, pages that are not HTTP/HTTPS, page contents, cookies, passwords, and browsing history.

The same credential can also bring an approved open tab to the front:

```json
{"v":2,"method":"review.focus","token":"…","contextId":"…","tabId":"…"}
```

This only changes which tab and window are active. The read-only credential cannot approve or execute changes, and the socket rejects unrestricted API calls even if a caller bypasses the CLI.

### Tab notes and `workIssues`

Full tab notes are excluded unless **Allow reading tab notes** is enabled in Firefox. When enabled, tabs include a `note` field with their complete note text (which may contain sensitive information). Clients cannot expand this permission via request parameters. If an export is too large for native messaging, select fewer contexts, or disable saved-context or note access.

Older grants that permitted only issue-number tags continue returning `workIssues` without exposing full notes until you save updated settings. Full-note exports also retain derived `workIssues` for compatibility.

## CLI exit codes

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Request failed or Firefox rejected it |
| `2` | Invalid CLI usage |
| `3` | Firefox or the Context Tree native messaging host is not connected |
