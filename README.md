# Context Tree

A standalone Firefox extension for tree tabs and named windows. The sidebar and a macOS command-line client use the same versioned API.

## Install

Context Tree is signed by addons.mozilla.org as an unlisted (self-distributed) add-on. Firefox checks <https://pimlock.github.io/firefox-context-tree/updates.json> for new versions and installs them automatically.

1. Download the latest `.xpi` from [GitHub Releases](https://github.com/pimlock/firefox-context-tree/releases/latest).
2. In Firefox, open `about:addons`, click the gear menu, choose **Install Add-on From File…**, and select the `.xpi`. Alternatively, drag the file onto a Firefox window.
3. Open **Context Tree** from Firefox’s sidebar menu.
4. Click the pencil beside **Unnamed window** at the top of the sidebar, enter a name, and press Enter. Do the same for a second window.
5. Use the **Contexts** icon in the Firefox toolbar or press **Command+Shift+.**. Type to filter contexts by name. Press Enter on an open context to focus its window, or on a saved context to open it in a new window. **Command+Enter** (**Ctrl+Enter** elsewhere) on a saved context chooses **Save & replace**, which saves and closes your current named context while opening the selected one.

To try local changes alongside a signed installation, see [Test in a temporary Firefox profile](#test-in-a-temporary-firefox-profile). The add-on ID is `context-tree@pimlock.github.io`, and its storage belongs to the Firefox profile.

### Release

Releases are cut from a tag, and the tag is the version. `extension/manifest.json` on `main` keeps the placeholder version `0.0.0`. The release workflow writes the tag's version into its own checkout before signing, so a release never commits to `main`. To find the current release, look at the latest `v*` tag or GitHub Release.

The simplest way is **Actions → Tag release → Run workflow** on `main`. With the default `auto` bump, it picks the next version from the Conventional Commits since the last tag:
- A breaking change (`feat!:`, or `BREAKING CHANGE:` in the body) bumps the major version, or the minor version before 1.0.0.
- `feat:` bumps the minor version.
- Anything else bumps the patch version.

You can also choose `patch`, `minor` or `major` yourself. The workflow tags the head of `main` with `scripts/release.sh` and then starts the Release workflow for the new tag. A tag pushed with the workflow token doesn't trigger workflows by itself, so it dispatches the Release workflow explicitly.

To release from your machine instead, run this on `main`:

```sh
scripts/release.sh X.Y.Z --push   # or auto, patch, minor, major
```

The script requires `main` to match `origin/main`. It creates the annotated tag `vX.Y.Z` on that commit and pushes only the tag. Without `--push` it stops after tagging and prints the push command. Versions are plain `X.Y.Z` integers: Firefox doesn't accept suffixes such as `-beta`, and AMO refuses to sign a version twice, so each release must be newer than every earlier `v*` tag.

The tag starts `.github/workflows/release.yml`:

1. **Checks** confirm that the tag is newer than earlier tags, then run `scripts/test.sh` on the tagged commit.
2. **Sign on AMO** runs in the `release` environment, which holds `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`. The job has read-only repository access.
   - It writes the version into the manifest, then uploads with `scripts/sign.sh`. The lint step inside `sign.sh` runs without the secrets.
   - It waits up to 10 minutes for AMO to approve the version, then downloads the signed file with `scripts/amo.js` and checks it against AMO's SHA-256.
   - If the version was already uploaded, for example on a re-run, it skips the upload and collects the existing version.
3. **Publish** runs only once AMO has approved the version. It has write access but no AMO secrets. It creates the GitHub Release with the signed `.xpi`, `SHA256SUMS` and generated notes, then prepends the version to `updates.json` on `gh-pages`. Installed copies pick up the update on Firefox’s next update check.

AMO usually approves unlisted versions within minutes. If it holds a version for human review, the Release run ends successfully without publishing and its summary says the version is awaiting review. `.github/workflows/collect.yml` (**Collect signed release**) handles the rest:
- It runs every 6 hours. Run it by hand after AMO emails that review is done.
- It looks for release tags newer than the latest GitHub Release whose last Release run succeeded, and re-runs Release on each with `collect_only`, which skips the tests and upload.
- Once AMO approves, that run downloads the signed file and publishes it. If AMO rejected the version, the run fails. Release a new patch version, because AMO never accepts a version number twice.
- The collect workflow itself never sees the AMO credentials.

To retry a failed run, open **Actions → Release → Run workflow** and choose the tag under **Use workflow from**. Every step is safe to repeat. A version that AMO already has is collected instead of uploaded again.

One-time setup: create a `release` environment under **Settings → Environments**, limit its deployments to tags matching `v*`, optionally add yourself as a required reviewer, and add `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` as environment secrets. Get the credentials at <https://addons.mozilla.org/developers/addon/api/key/>.

To sign by hand instead, check out the tag, run `node scripts/release.js stamp vX.Y.Z`, then run `WEB_EXT_API_KEY=… WEB_EXT_API_SECRET=… scripts/sign.sh`. `sign.sh` refuses the placeholder `0.0.0`. It waits up to 15 minutes and writes the signed `.xpi` to `dist/`. If AMO holds the version, fetch it later with `node scripts/amo.js collect X.Y.Z dist/context_tree-X.Y.Z.xpi`, using the same credentials. Add it to `updates.json` with `node scripts/release.js add-update updates.json X.Y.Z <release asset URL> <sha256>` on the `gh-pages` branch.

Every signed build must keep `browser_specific_settings.gecko.update_url` in the manifest. A build without it stops receiving updates. `tests/test_release.js` checks it.

The top of the sidebar shows the window's context name. Click the pencil, or double-click the name, to edit it. Press Enter to save the tabs under that name and leave the window open, or Esc to cancel. Save a new name to rename the context. The command palette's **Name this window** or **Rename this context** command does the same. The box icon beside the name, **Save and close**, saves the name and tabs, then parks the window. Reopen it from the **Contexts** panel. If Firefox cannot reopen a page, Context Tree saves the other tabs and shows a warning. **Save and close** and **Save & replace** leave skipped tabs open in the source window. If every tab is unsupported, Context Tree keeps the previous saved copy.

Press **Command+Shift+.** on macOS or **Ctrl+Shift+.** elsewhere to open Contexts. Press **Command+Shift+P** on macOS or **Ctrl+Shift+,** elsewhere to open the command palette. You can also click the command palette icon beside the sidebar search, which opens the palette on **All**. Press **/** while the sidebar has focus to search its tabs. If Firefox still uses **Command+Shift+P** for a private window, assign another key in **Settings**.

The palette searches contexts, tabs, and commands in one place. The tabs along the top choose what it searches: **All**, **Contexts**, **Commands**, or **Tabs**. Type **@**, **>**, or **#** in an empty search field to jump to Contexts, Commands, or Tabs, press **Tab** or **Shift+Tab** to move between them, and press **Backspace** in an empty field to return to All. **All** shows a few results of each kind. Press **Tab** there to see every result of the highlighted kind. The pane on the right previews the highlighted result: a context's branches with their sizes, a tab's place in its tree and its note, or the tabs a command will affect.

Press **→** on a context or tab, with the cursor at the end of your query, to see everything you can do with it. Tabs offer **Go to tab**, **Move to…**, **Copy as Markdown**, notes, pinning, **Duplicate tab**, **Unload tab**, **Close branch**, and **Close tab**. Contexts offer switching or opening, **Save & replace**, moving the current tab or sidebar selection into them, **Rename**, **Copy all tabs as Markdown**, and **Save and close** or **Delete permanently…**. Press **←** or **Esc** to step back. Esc returns to the previous list with your query intact.

The palette's tab commands move tabs, close tabs, or copy their links as Markdown. They use the sidebar selection in the current window. With no selection, they use the active tab. Moving shows the destinations with a preview. Press **Alt+D** or check **Include descendants** to move whole branches. Closing a collapsed tab also closes its descendants. Tab search finds open tabs across windows by title, URL, context name, or note. Open results appear in order of recent use. Commands you choose most often rise to the top. Contexts list the current window first, followed by open and then saved contexts by recent use. Click **×** beside an open context, or press **Shift+Delete** (**Shift+Backspace** on a Mac keyboard), and confirm **Save and close** to keep its tabs for later. Firefox leaves unsupported pages open. To permanently remove a saved context, press **Shift+Delete** on it or choose **Delete permanently…** from its actions. The confirmation shows how many saved tabs will be removed.

Click the close button beside a tab result to close that tab while keeping the search open. For saved contexts, this removes the saved tab without opening the context. Closing a parent keeps its children and attaches them to the nearest remaining ancestor. Removing a saved tab has no undo.

Use the toggles at the bottom of the palette, in **All** and **Tabs**, to include **Bookmarks**, **Closed contexts**, or **Recently closed tabs**. Each toggle starts off and remembers your choice. You can turn on any combination without clearing your query. Selecting a saved tab reopens its context and focuses the tab. Selecting a recently closed result restores the tab and its navigation history. Firefox supplies up to 50 recently closed tabs.

The default toggle shortcuts are **Ctrl+B** for bookmarks, **Ctrl+Shift+1** for closed contexts, and **Ctrl+Shift+2** for recently closed tabs. Use the Control key on macOS too. Change or clear any of them under **Settings → General → Search → Toggle shortcuts**. Firefox asks for permission when you first enable bookmarks. Bookmark search matches titles, URLs, and folders. Selecting a bookmark opens it in a new tab in the current window.

**Undo close branch** restores the latest branch with reopenable pages closed through Context Tree to its original context and position. It recreates tabs from their saved URLs and tree metadata. Firefox navigation history and drafts are outside that restore.

Right-click a tab and choose **Add note** or **Edit note**. For the active tab, use **Add note to the current tab** in the command palette. Click a tab's note icon to show or hide the note beneath its row. Save an empty note to clear it. Notes stay with tabs when you move them or park and reopen their context.

Open **Settings → General** to see both shortcuts. Use **Edit in Firefox** to change or remove them.

Links opened in new tabs appear under their opener when Firefox exposes that relationship. Use the branch arrow to fold the tree. Right-click a row to move the tab or its branch to another named context. Click the selection icon beside the search field, or choose **Select tabs in the sidebar** in the command palette, to move, close, or copy several tabs. Click a tab, then Shift-click another to select both and every visible tab between them. Shift-click again to adjust the range. Outside selection mode, Shift-click starts a range from the active tab. By default, Context Tree moves tabs in the background. Enable **Settings → General → Moving tabs → Switch to the destination after moving tabs** to follow them. If the active tab moves, Firefox shows it. Otherwise, Firefox shows the first selected tab. Drag a tab to the top or bottom edge of another row to place it before or after that branch. Drop in the middle to make it a child. Its children move with it. Closing a collapsed branch closes its parent and all descendants. Right-click any parent and choose **Close branch** to close the entire branch. The sidebar can also save, close and reopen a named context while Firefox is running.

Right-click and choose **Unload tab** to free page memory while keeping the tab in its branch. Select multiple rows to unload them together. Unloaded tabs have a crescent marker and load when you select them. Firefox keeps the active tab loaded.

Right-click a tab and choose **Pin tab**, **Unpin tab**, or **Duplicate tab**. A duplicate keeps the tab's history, label, and note. It appears as a sibling in the tree. Pinned shortcuts stay below the sidebar controls while you scroll.

Click **New tab** after the last row to open a Firefox new tab in this window. The command palette also offers **New tab**, **Duplicate tab**, **Pin tab**, and **Unpin tab**. The last three use the sidebar selection or the active tab if nothing is selected.

The sidebar shows a tab's age when Context Tree recorded its opening. Hover over the row for the exact date and time. Moving, unloading, and reopening a saved context preserve the recorded time. Older tabs without a recorded opening time have no age badge.

### Keyboard

The tab tree is a single stop in the Tab order. Press **Down** in the sidebar search field to move into the tree.

| Key | Action |
| --- | --- |
| **Up**, **Down**, **Home**, **End**, **Page Up**, **Page Down** | Move between visible tabs |
| **Right** | Expand a folded branch, or move to its first child |
| **Left** | Fold a branch, or move to the parent |
| **Enter** or **Space** | Show the tab. In selection mode, select or deselect it |
| **Shift** with **Up**, **Down**, **Home**, **End**, **Page Up**, **Page Down**, or **Space** | Select a range of tabs |
| **Delete** | Close the tab, or the whole branch when it is folded |
| **Alt+Shift+Up** or **Down** | Move the tab and its branch before or after its sibling |
| **Alt+Shift+Right** or **Left** | Make the tab a child of the sibling above, or move it out of its parent |
| **Menu** or **Shift+F10** | Open the tab menu. **Show note** and **Hide note** are also in this menu |
| **Escape** | Leave selection mode |
| Letters | Jump to the next tab whose title starts with them |

**Alt+Shift** moves follow the same rules as dragging: pinned tabs stay before unpinned tabs.

In the palette, use **Up**, **Down**, **Page Up**, and **Page Down** to move through results and **Enter** to choose one. Press **Shift+Delete**, or **Shift+Backspace**, to close the highlighted tab or open context, the same as its **×** button. Long result lists load more rows as you scroll or move down.

## Import one Sidebery window

Prepare a private import file from a `bw` archive directory or a copy of a Firefox session file.

```sh
uv run bridge/sidebery.py /path/to/context-archive --topic "Work and planning" --output /private/tmp/work-context.json
uv run bridge/sidebery.py /path/to/sessionstore.jsonlz4 --window 2 --name "Research" --output /private/tmp/research-context.json
```

The importer reads the selected window’s tabs, Sidebery parent links and folding, pin state, container assignment, and selected tab. Sidebery group pages become Context Tree group pages. The converter prepares an import payload. Installing it as a parked context requires the internal `context.import` method. The read-only review bridge does not accept imports.

A `bw` archive uses its accompanying `containers.json`. For a standalone session file, pass the source profile’s `containers.json` with `--containers` when the window uses containers. The importer matches container name, color, and icon in the destination. Pass `--create-containers` to create missing identities. It imports container assignments, so log in again where the destination profile needs a session.

Use `--output /path/to/import.json` to convert without opening or changing Firefox. The output contains private tab URLs and titles. The importer reads Firefox’s saved session data. Sidebery’s standalone snapshot JSON is a different format.

## Pair a read-only client on macOS

1. Run `uv run bridge/bridge.py install` to update the native messaging host.
2. Reload Context Tree in Firefox. If the host is disconnected, click **Connect local clients** in **Context Tree Settings → Security → Local connection**, or run **Connect local clients** from the command palette.
3. Run `uv run bridge/bridge.py pair-review`. Compare the displayed code in **Context Tree Settings → Security → Read-only access**.
4. Select the named contexts and click **Approve read-only access**. Optionally enable **Allow reading tab notes** to share complete note text.
5. Run `uv run bridge/bridge.py review` to read the open tabs in the approved contexts.

Use **Save access** to edit the scope or **Revoke access** to invalidate the credential. Pair again after revoking or when rotating the credential. The credential is an owner-only file at `~/.context-tree/review.token`. Keep it out of source control, logs, and prompts.

Select **Allow all contexts** to include all current and future named contexts. This hides the individual context choices. Clear it to choose specific contexts, using **Select all** or **Deselect all** as needed. **Select all** selects the current list only. Existing grants keep their selected contexts until you save a different scope. Both modes read open tabs only.

Read-only access returns context names, stable IDs, tab titles, sanitized HTTP and HTTPS URLs, and parent relationships for open web tabs in approved named contexts. It omits URL credentials, query strings, and fragments. Saved contexts and private windows are excluded. Page contents, cookies, passwords, and browsing history are not exposed. The same credential can bring one of those tabs to the front with `{"v":2,"method":"review.focus","token":"…","contextId":"…","tabId":"…"}`. This changes only which tab and window are active. The credential cannot approve or execute changes. The socket rejects unrestricted API calls, even if a caller bypasses the CLI. The host requires the matching Firefox protocol before it starts listening.

Full tab notes are excluded unless the user enables **Allow reading tab notes** in Firefox. With that permission, included tabs have a `note` field containing their complete note text. Notes may contain sensitive information. Clients cannot expand this permission through a request parameter. If an export is too large for native messaging, select fewer contexts or disable note access.

Older grants may permit only issue-number tags extracted from notes. These grants continue returning `workIssues` without exposing full notes. The settings page identifies this older permission and leaves full-note access unchecked. Saving the new settings replaces the tag-only permission with the user's explicit note choice. Full-note exports also retain derived `workIssues` for compatibility with existing clients. The CLI command names `pair-review` and `review` remain unchanged for compatibility and can serve any read-only client.

## Approve a one-time action

Update the host with `uv run bridge/bridge.py install`, then reload the extension in Firefox. Existing read-only grants remain read-only.

Write a JSON array containing the requested operations. This example moves every tab and branch from one named context to another:

```json
[
  {
    "type": "move",
    "source": "Hosting and previews",
    "destination": "Documentation",
    "all": true
  }
]
```

1. Run `uv run bridge/bridge.py propose /path/to/plan.json`.
2. Open **Context Tree Settings → Security → Write access**.
3. Compare the code with the CLI output. Inspect each operation and its tab list.
4. Click **Approve this batch once**.
5. Run `uv run bridge/bridge.py execute REQUEST_ID`, using the ID from the proposal.
6. Use `uv run bridge/bridge.py action-status REQUEST_ID` to check the receipt after a timeout or interruption.

The command palette's **Approve action** command opens the write access section directly. Inspect the batch there before clicking its approval button.

The approval panel shows only requests awaiting approval. Requests disappear after approval, rejection, or expiry. Their execution state and CLI receipts remain available.

For bulk changes, choose **Approve any actions for 5 minutes** under **Write access → Automatic approvals**. It works directly from Settings, even before any CLI request. The window authorizes any local client with socket access to perform supported actions in all named contexts. The five-minute deadline starts immediately and never extends automatically. Settings shows the scope, deadline, and a **Stop automatic approval** button. The start button is disabled while a window or persistent automatic approval is already active.

No window credential is required. During the window, each client's `propose` returns `state: "approved"` and `approvalMode: "window"`. Each batch still has a fresh request credential and requires `execute`. The existing snapshot checks and single-execution rule still apply. The event log identifies batches approved during a window for all local clients.

Expiry or revocation stops remaining steps after the current operation finishes. Completed changes stay in place. A request approved during the window must execute within that same window. Stop automatic approval before switching to work that should require individual confirmation. This setting does not grant read-only clients additional access.

### Disable approval prompts

Settings also offers **Approve all automatically**. This option is off by default. Enabling it automatically authorizes supported action batches from any client that can access the local socket. It covers all current and future named contexts, including parked contexts. The setting has no expiry and persists across Firefox restarts until switched off.

The CLI can move tabs and branches, close any or all tabs, replace or clear notes, and change tree parents. No five-minute credential is required in this mode. `propose` returns `state: "approved"` and `approvalMode: "unrestricted"`. The client still uses `execute` with its request's credential. Individual requests retain a ten-minute execution deadline, snapshot checks, and one execution attempt. The event log identifies actions allowed while approval prompts were disabled.

Any local program running as your OS user with access to the socket can make these changes without another confirmation. Agent mistakes, compromised tools, or malicious instructions can therefore cause unwanted bulk changes. Closures may lose unsaved work, removing parked tabs may leave no restore path, and note replacements can discard previous text. Undo and batch rollback are not guaranteed. Moving between parked and live contexts can load saved pages using your existing Firefox sessions.

This mode does not expose page contents, cookies, or passwords, or allow arbitrary JavaScript or shell execution. It does not expose unrestricted internal Firefox API methods or grant additional read-only access. Only Firefox Settings can change the approval policy. Restoring approval prompts invalidates waiting requests authorized by this mode and stops subsequent steps of a running batch after its current operation finishes. Switching this mode on or off also clears five-minute approvals.

Open **Action event log** from the command palette or the link under **Security → Write access** in Settings. This separate page shows approved actions, newest first, with operation summaries, approval and execution times, completed step counts, and errors. It updates as execution progresses. Receipts cover the current request and the latest 50 previous requests. Older receipts may lack approval timestamps or operation summaries; the log shows the details that were retained.

Open **Action analytics** from Settings, the command palette, or the event log. View daily counts and the most used actions over the last 7 or 30 calendar days. Analytics count launches of **Search tabs**, successful context switches and other tab commands, and verified tool steps. Each command or step counts once, including those that affect multiple tabs. Firefox stores daily counts by action type in the local profile. Tracking starts when you install this feature.

Requests expire after ten minutes. Approval starts a fresh ten-minute execution window. Firefox checks the affected context names, open windows, tab order, URLs, parents, notes, folding, pins, labels, and containers before approval and execution. If these values differ, reject the request and propose a fresh batch. Switching the active tab or changing a page title does not invalidate approval.

Firefox permits one execution attempt for each approved batch. Repeating `execute` returns its receipt without running the batch again. Firefox saves the started state before making changes. If execution fails or Firefox restarts, the receipt identifies verified completed steps and warns that the current step may have partially completed. Inspect the contexts before proposing replacement operations. Batches do not provide automatic rollback.

| Operation | Required fields | Optional fields |
| --- | --- | --- |
| `move` | `source`, `destination`, and either `all: true` or `tabIds` | `includeDescendants` |
| `close` | `context` and either `all: true` or `tabIds` | `includeDescendants` |
| `note` | `context`, `tabId`, `note` | None |
| `reparent` | `context`, `tabId`, `parentId` | None |

Each operation also requires `type`. Context references accept exact names or stable IDs. Tab references require stable Context Tree IDs. Set `parentId` to `null` to make a tab a root. `note` replaces the complete note; an empty string clears it. Descendant selection defaults to false. Moving all tabs preserves their parent links. Closing a parent preserves unselected children and attaches them to the nearest surviving ancestor.

The Firefox approval panel shows exact selected tabs, replacement notes, and parent changes. It permits one outstanding request and at most 100 operations per batch. Large requests must be split into smaller batches. Changes between parked contexts update their saved trees. Moves involving an open context can temporarily open parked contexts, then park them again. Empty source contexts remain saved with no tabs; their windows close.

The CLI keeps each request's credential in an owner-only `~/.context-tree/action-REQUEST_ID.token` file. Firefox stores credential digests and retains the latest 50 previous receipts. Do not copy credentials into logs, prompts, or source control. Only Firefox Settings can start an approval window. New windows allow all local clients without a shared window credential. Older client-specific windows and their cached `~/.context-tree/action-window.token` credentials remain supported until their original deadline; an update does not broaden those grants automatically. Read-only access remains a separate permission.

## Action API flow

The local socket accepts one newline-terminated protocol v2 JSON request per connection. Replies use `{"ok":true,"result":...}` or `{"ok":false,"error":"..."}`. This is a local socket protocol, not an HTTP API. The examples below use placeholders for random tokens, SHA-256 digests, and request IDs. Real tokens and digests contain 64 hexadecimal characters.

```mermaid
sequenceDiagram
    participant C as CLI client
    participant B as Local socket bridge
    participant F as Firefox extension
    participant U as Firefox Settings
    C->>B: action.prepare(digest, operations)
    B->>F: Validate and forward protocol v2
    F-->>C: Request ID, comparison code, pending
    U->>F: approve this batch
    C->>B: action.execute(id, requestToken)
    B->>F: Authenticate and execute once
    F-->>C: Execution receipt
    U->>F: approve-window(scope=all-clients)
    Note over F: Can also start before the first CLI request
    C->>B: action.prepare(newDigest, operations)
    B->>F: Check active window and fixed deadline
    F-->>C: New request, approved automatically
    C->>B: action.execute(newId, newRequestToken)
    B->>F: Authenticate and execute once
    F-->>C: Separate execution receipt
```

The client generates a fresh random request token and submits its SHA-256 digest with the operations. Firefox resolves the targets and captures the exact starting state without changing tabs:

```json
{"v":2,"method":"action.prepare","digest":"<SHA-256 of request token>","operations":[{"type":"note","context":"Documentation","tabId":"<stable tab ID>","note":"Reference guide"}]}
```

Approval uses an internal Firefox message from the trusted settings page. These messages are not accepted through the socket:

```json
{"actionSettings":"approve","id":"<request ID>"}
{"actionSettings":"approve-window","scope":"all-clients"}
{"actionSettings":"revoke-window","windowId":"<approval window ID>"}
```

The client authenticates execution with the original request token. `action.status` takes the same `id` and `token` fields. Repeating execution returns the receipt without repeating mutations:

```json
{"v":2,"method":"action.execute","id":"<request ID>","token":"<request token>"}
```

Settings can start five-minute approval without a pending request. It reads the active window independently of action history. Status or execution responses for batches authorized by that window may include `approvalWindow: {"id":"...","expiresAt":...,"scope":"all-clients"}`. This is metadata, not a credential.

Any client can propose a batch using its own fresh request digest. Firefox approves it automatically only while the window remains active:

```json
{"v":2,"method":"action.prepare","digest":"<SHA-256 of new request token>","operations":[{"type":"close","context":"Documentation","tabIds":["<stable tab ID>"]}]}
```

The client executes each new request with its own token. Window approval changes the approval decision, not the prepare, execute, or receipt stages. Failures can leave partial changes, and the receipt reports only verified completed steps.

## Internal Firefox API

These methods are available to Context Tree's own Firefox pages.

| Method | Parameters |
| --- | --- |
| `window.list`, `context.list` | None |
| `context.get` | `contextId` |
| `context.import` | `name`, `tabs`, optional `containers` and `createContainers` |
| `context.bind` | `windowId`, `name` |
| `context.rename` | `contextId`, `name`. Renames an open or saved context without changing its tabs. |
| `context.save`, `tree.get` | `windowId` |
| `context.save-preview` | `windowId`. Returns a warning if the save would skip tabs. |
| `context.delete` | `contextId` and `expectedTabs` (saved tab count). The context must be closed. |
| `context.park` | `windowId`, optional `name` to name or rename the context |
| `context.open` | `contextId` |
| `context.switch` | Destination `contextId`, optional source `windowId`. Defaults to the last focused Firefox window. |
| `palette.tabs` | `windowId`, optional `all`, `recent`, `includeNotes`, and `includeUnnamed`. Each tab includes its `parentId` and `pinned` state. |
| `tab.closed.list` | None |
| `tab.closed.restore` | `sessionId` from `tab.closed.list` |
| `branch.undo` | None |
| `tab.note.get` | `tabId` and `windowId` or `contextId` |
| `tab.note.set` | `tabId`, `note` (empty string clears it), and `windowId` or `contextId` |
| `tab.open` | `windowId`, `url`, optional `parentId` and `active` |
| `tab.duplicate` | `windowId`, `tabIds` |
| `tab.move` | Source `windowId`, destination `contextId`, `tabIds`, optional `includeDescendants` |
| `tab.unload` | `windowId`, `tabIds` |
| `tab.close` | `windowId` or `contextId`, `tabIds`, optional `includeFoldedBranches` or `includeDescendants`. A saved context stays closed. |
| `tab.focus` | `windowId`, `tabId` |
| `tab.pin` | `windowId`, `tabId` or `tabIds`, `pinned` |
| `tab.fold` | `windowId`, `tabId`, `folded` |
| `tab.place` | `windowId`, `tabId`, `targetId`, `position` (`before`, `after`, or `inside`) |
| `tab.reparent` | `windowId`, `tabId`, `parentId` or `null` |

For an agent workflow, see the [manage-context-tree skill](.agents/skills/manage-context-tree/SKILL.md).

## Alfred

The workflow in `alfred/` searches approved contexts and switches to their tabs using the read-only pairing. It never changes tabs.

1. Install the host and pair it, as in [Pair a read-only client on macOS](#pair-a-read-only-client-on-macos): `uv run bridge/bridge.py pair-review`, then approve the code in **Context Tree Settings → Security → Read-only access**. Alfred uses the same `~/.context-tree/review.token` as other read-only clients, so it sees the same contexts, and notes only if that pairing allows them.
2. Run `scripts/alfred.sh --open`. It builds `dist/Firefox-Contexts.alfredworkflow` and opens it, and Alfred offers to import it. The scripts need [uv](https://docs.astral.sh/uv/) in `~/.local/bin`, `/opt/homebrew/bin`, or `/usr/local/bin`. To update, rerun the script and choose to replace the existing workflow.

| Keyword | Action |
| --- | --- |
| `bw` | List approved open contexts. Return or Tab lists a context's tabs. |
| `bwt` | Search tab titles, URLs, context names, and allowed notes across approved contexts. |

On a tab, Return switches to it in Firefox. If the tab has closed, Return opens its URL in a new tab instead; read-only URLs have no query string or fragment, so that page can differ from the original. Cmd+Return copies the URL. Saved (closed) contexts, unnamed windows, and non-web tabs don't appear. Switching or opening contexts isn't supported; use the sidebar or command palette.

## What a saved window contains

The extension saves URLs, parent links, order, folding, pins, container IDs, and the selected tab. Opening a parked context recreates its tabs. It does not preserve back/forward history, scroll position, unsaved forms, native tab groups, or split views. The starter accepts HTTP and HTTPS pages, blank pages, the normal new-tab page, and top-level extension pages such as OneTab. Reopen extension pages in the same Firefox profile with the owning extension installed. Save in-page drafts before parking a window.

Switching opens the destination before closing the source. If Firefox cannot recreate the target window, the source stays open. The extension saves the source tree and checks for visible tab changes before closing it.

## Design references

Sidebery stores tree metadata in Firefox’s session values and maps those stable parent links back to live tabs. Its snapshots recreate tabs from portable records. Session Flow keeps a separate tree of open and parked windows. These implementations informed the design. The source here is new. [Sidebery tree restore](https://github.com/mbnuqw/sidebery/blob/v5.6.1/src/services/tabs.fg.ts#L597-L629) · [Session Flow window actions](https://github.com/PaxIgnis/SessionFlow/blob/v0.2.0/src/services/background-tree-window-actions.ts#L472-L655) · [Firefox native messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)

## Development and tests

### Test in a temporary Firefox profile

With Firefox and Node.js 22 or later installed, run this command from the repository root.

```sh
npx --yes web-ext@10.8.0 run --source-dir extension
```

`web-ext` opens a separate Firefox window and loads the local extension into a fresh profile. Keep your signed installation open in your usual profile. Leave the terminal command running during testing. Saving a source file under `extension/` reloads the add-on. Press **R** in that terminal to reload it manually. Press **Ctrl+C** to end the test session.

If you already have a separate test profile, you can load the extension from Firefox. Open `about:debugging#/runtime/this-firefox` in that profile, click **Load Temporary Add-on**, and select `extension/manifest.json`.

In the test window, open **Context Tree** from Firefox's sidebar menu if it is closed. Use these checks for changes to the sidebar and palette.

1. Click the pencil at the top of the sidebar and save a context name. Check that the sidebar and Firefox's sidebar header show it. Rename it, then press Esc while editing to confirm the old name stays. Click a tab row and press **/** to check that search gets focus.
2. Open enough tabs to make the list scroll. Right-click a tab and choose **Pin tab**. Scroll down and check that its shortcut stays below the header. Right-click the shortcut and choose **Unpin tab**.
3. Visit two pages in the same tab. Right-click its sidebar row and choose **Duplicate tab**. Use **Back** in the copy to verify its history.
4. Click **+ New tab** after the last row. Check that it opens and selects a new tab in the test window.
5. Open the palette with **Command+Shift+P**. Try **New tab**, **Duplicate tab**, **Pin tab**, **Unpin tab**, **Rename this context**, and **Select tabs in the sidebar**. Test the tab commands with a sidebar selection and again with the active tab alone.
6. In the palette, type **#** and a query, press **→** on a tab, then try **Move to…** and step back with **Esc**. Type **@**, press **→** on another context, and rename it.

### Automated checks

Run every check with one command:

```sh
scripts/test.sh
```

It runs four checks in order. Run any of them alone by naming it, for example `scripts/test.sh js python`.

| Check | What it runs | Needs |
| --- | --- | --- |
| `js` | `node --test tests/*.js` | Node.js 22 or later |
| `python` | `PYTHONPATH=bridge uv run python -m unittest discover -s tests` | [uv](https://docs.astral.sh/uv/) |
| `pylint` | `uv run ruff check`, `uv run ruff format --check`, `uv run mypy` | uv |
| `lint` | `npx web-ext lint --source-dir extension` (pinned version) | Node.js and network access on first run |

GitHub Actions runs the same checks on every push to `main` and on every pull request (`.github/workflows/ci.yml`).

`uv run` installs the `dev` dependency group from `pyproject.toml` (lz4, ruff, mypy) into `.venv`. The runtime scripts keep their dependencies in PEP 723 headers, so `uv run bridge/bridge.py` and `uv run bridge/sidebery.py` run in isolated environments without the dev tools. `bridge.py` must stay a single standard-library file because `install` copies it to `~/.context-tree`.

The CLI exits with 0 on success, 1 when a request fails or Firefox rejects it, 2 for invalid usage, and 3 when Firefox or the Context Tree host is not connected.

The tests use synthetic Firefox session records and a simulated WebExtensions browser. They cover approval boundaries, stale requests, replay, partial failures, moves between open and parked contexts, tree repair and opener links, branch undo, imports, and read-only pairing. They do not launch Firefox. Keep real browser archives and converted files outside the repository.

JavaScript tests load the extension's plain scripts into a Node `vm` context. `tests/helpers/firefox.js` provides the shared simulated browser (`createFirefox`) and loads the background scripts listed in `manifest.json` (`loadBackground`). Test behaviour through the public entry points: `request()` for the internal API, `reviewRequest()` for the local socket, and the captured browser events. Page scripts load with `loadScript` and only the globals they need.
