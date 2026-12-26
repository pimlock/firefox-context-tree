# Security review: Context Tree

Scope: `extension/`, `bridge/bridge.py`, `alfred/contexts.py`, and `scripts/sign.sh` at commit `21f55f7` (release 0.3.0). This review compares the code with the security model described in `README.md`. Fixes are on branch `t3/06c749c5`.

## Update: protocol 3 and the Rust host

The Python bridge (`bridge/bridge.py`) and the Alfred client it served are gone. One Rust binary, `context-tree` (`native-rs/`), is the native messaging host, the command line, an MCP server and the Alfred backend. The socket speaks protocol 3 (`api/v3.schema.json`, `api/README.md`). The extension still accepts protocol 2 for one release. The threat model below replaces the original one; the findings and decisions after it are the 0.3.0 review, kept as a record.

### Assets (protocol 3)

| Asset | Where it lives | Who should reach it |
| --- | --- | --- |
| Tab titles, URLs, tree, and notes | Firefox session values and `storage.local` (`contexts.v1`) | The extension's pages. A paired client sees open web tabs in the contexts its scopes allow, with URLs stripped of credentials, query strings and fragments. Parked contexts need the `parked` scope, notes the `notes` scope. |
| Client records and scopes | `storage.local` (`apiClients.v1`): name, token digest, scopes, pairing expiry | Only `options.html` can approve, edit or revoke a client. The tool picks its name, so direction marks and control characters are taken out of it before it is stored or shown. |
| Client tokens | `~/.context-tree/clients/NAME.token` (0600, in a 0700 directory). Firefox stores the SHA-256 digest. | The client of that name. |
| Batches and results | `storage.local` (`apiActions.v1`, at most 100 kept) | The submitting client (its own batches only), `options.html` to approve or reject, `events.html` to read. |
| Approval policy and five-minute window | `storage.local` (`actionPolicy.v1`, `actionWindow.v1`) | Only `options.html` can change them. |
| Release signing secrets | `release` environment: AMO keys, `HOMEBREW_TAP_TOKEN`, `MACOS_*` | The release workflow. |

### Trust boundaries (protocol 3)

1. **Web content → extension.** Unchanged. Titles, URLs, favicons, bookmark names and notes are untrusted.
2. **Local process → socket → host.** The socket is `~/.context-tree/api.sock` in a 0700 directory. The host checks the peer's user id (`LOCAL_PEERCRED` on macOS, `SO_PEERCRED` on Linux) and drops connections from other users, so the directory mode is no longer the only guard. Clients check the directory, the socket's owner and the peer's uid before they send a token, so a socket planted by another user never sees one. The host checks the envelope (strict JSON, one line of at most 1 MB, known method, token shape) and passes params through; it holds no secrets and makes no access decisions.
3. **Host → extension.** Firefox starts the host only for this extension's ID. The extension checks params against the schema, finds the client by its token's digest, and enforces pairing, scopes, approval, expiry, snapshots and single execution. `client.pair` and `system.describe` are the only methods without a token, and they reveal no tab data.
4. **Per-client access.** Any same-user process can ask to pair, but a pairing does nothing until the user compares its code and approves it in `options.html`, choosing its scopes. At most five pairings wait at once, each for 10 minutes. Each client reads only its scopes and can submit batches only with the `write` scope, and only against contexts it may read. Revoking a client deletes its record, so its token stops working at once, and rejects its pending batch. A protocol 2 read-only grant is served as a read-only client with its old scopes. In Firefox, a client also gets nothing without the user's data permission (`browsingActivity` and `websiteContent`), which `extension/data-consent.js` checks before each request runs and again before its answer leaves.
5. **Approval.** A batch runs only after the user approves it in `options.html` (the approval screen), or when the user's policy covers every operation type in it, or a five-minute window is open. Approval is never available over the socket. Approving runs the batch at once, so there is no separate execute credential. Each client has at most one open batch, which removes the global single-slot denial of service (D5). Idempotency keys make retries return the same batch.
6. **MCP.** `context-tree mcp` is a stdio server started by the agent, acting as one named client with that client's token. Its tools map one-to-one to protocol 3 methods, so it cannot do more than the client's scopes allow. Approval still happens only in Firefox; the server tells the agent so, and tells it that titles, URLs, notes and context names are untrusted. Every string it returns is cleaned of control and bidirectional formatting characters. Prompt injection through tab titles can at most make an agent propose a batch, which the user sees in full before it runs, unless the user turned on automatic approval for that kind of change.
7. **Release tooling.** AMO signing as before. The binary is built by GoReleaser, notarised on macOS when the `MACOS_*` secrets are set, and published with `checksums.txt`. `scripts/install.sh` downloads over HTTPS and refuses an archive whose SHA-256 differs from `checksums.txt`.

Status of the deferred items under protocol 3: D1 is fixed (one thread per connection with a total deadline per request), D2 is fixed (peer uid check), D4 is fixed (writes resolve contexts only within the client's scopes, so an unpaired client learns nothing), D5 is fixed (one open batch per client), D11 is superseded (Alfred uses its own `alfred` client), and D12 still applies per client (tokens do not expire; revoke in Settings).

## Threat model summary (0.3.0, protocol 2)

| Asset | Where it lives | Who should reach it |
| --- | --- | --- |
| Tab titles, URLs, tree, and notes | Firefox session values and `storage.local` (`contexts.v1`) | The Context Tree extension pages. A paired read-only client sees open web tabs in approved named contexts, with URLs stripped of credentials, query strings, and fragments. It sees approved contexts that are parked only with **Parked contexts too**. It sees notes only with **Tab notes**. While the user has **Approve everything automatically** on, every paired protocol 3 client reads and changes all contexts, parked ones and notes included; pairing still needs its code approved. |
| Approval policy, five-minute window, pending action, receipts | `storage.local` (`actionPolicy.v1`, `actionWindow.v1`, `actionAccess.v1`, `actionReceipts.v1`) | Only `options.html` can change these. `events.html` can read history. |
| Read-only credential | `~/.context-tree/review.token` (0600). Firefox stores its SHA-256 digest. | The paired CLI |
| Per-request action credentials | `~/.context-tree/action-<id>.token` (0600). Firefox stores digests. | The proposing CLI |
| AMO signing secrets | Environment of `scripts/sign.sh` | The release operator and the pinned `web-ext` |

Trust boundaries:

1. **Web content → extension.** Page titles, URLs, favicons, bookmark names, and notes are untrusted. The extension has no content scripts, no host permissions, and no web-accessible resources. Web pages therefore reach the extension only through tab metadata.
2. **Local socket client → bridge → Firefox.** The socket lives in an owner-only directory. Any process running as the user can connect. The bridge forwards `review.pair`, `review.tabs`, and `action.prepare|status|execute` only. Firefox enforces pairing, scope, approval, expiry, snapshots, and single execution. Without a read-only pairing, a client must not learn tab contents. Writes must not happen without a Firefox approval, an active five-minute window, or an opt-in approval policy: the kinds of changes one client may make without asking, or **Approve everything automatically**.
3. **Extension pages → background.** Only `options.html` (same extension ID, exact URL) can approve, open windows, change the policy, or change review grants. `events.html` is read-only.
4. **Release tooling → AMO.** Signing secrets are passed to `npx web-ext`.

Out of scope: an attacker who already runs code as the user and wants to deny service. That attacker can also kill the host or edit the Firefox profile. Same-user denial-of-service items are listed as deferred.

## Findings

| ID | Severity | Location | Finding | Status |
| --- | --- | --- | --- | --- |
| F1 | Medium | `extension/review-access.js` `reviewTabs` | Read-only results stripped query strings and fragments from `url` but not from `title`. Firefox titles untitled and loading pages with their URL, and `windowTree` falls back to `tab.url` when the title is empty. Tokens in query strings, such as `?token=…` or `#access_token=…`, reached read-only clients through `title`. | Fixed in `00dc0f7` |
| F2 | Low | `extension/action-access.js` `prepareAction` → `ensureReopenable` | Any socket client, paired or not, could send `action.prepare` for any context, including saved and unapproved ones. The error then listed the titles of unsupported tabs, such as `file:` documents. This bypassed the read-only pairing and context scope. | Fixed in `88b47cd` |
| F3 | Low | `scripts/sign.sh` | `npx --yes web-ext@8` downloaded and ran the newest 8.x at signing time with `WEB_EXT_API_SECRET` in its environment. A compromised 8.x release could take the AMO secret. The `lint` step also received the secrets without needing them. | Fixed in `474523b` |
| F4 | Low | `bridge/bridge.py` `json_bytes` | Python accepts `NaN` and `Infinity` and writes them back out. These values are not valid JSON. Firefox closes the native port when a host message fails to parse. A single request with `"operations":[NaN]` passed validation, so any local client could disconnect the bridge until the user clicked **Connect local clients**. | Fixed in `c326e62` |
| D1–D12 | Info/Low | Various | Defense-in-depth and same-user denial-of-service items | Deferred (see below) |

### Checks that found no issue

- **Socket file and location.** `private_directory` creates `~/.context-tree` (or the `CONTEXT_TREE_SOCKET` parent) with mode 0700 and checks it with `lstat`, so a symlink, a foreign owner, or group or other bits fail. The socket is chmodded to 0600. A lock file opened with `O_NOFOLLOW` and `flock` prevents a second host. An existing path is removed only if it is a socket.
- **Token files.** `mkstemp` creates the file with mode 0600 in the private directory, writes the secret, and `os.replace` moves it into place atomically. Reads use `O_NOFOLLOW | O_NONBLOCK` (no symlinks or FIFOs), `fstat` checks owner, mode, and file type, and the content must be 64 hexadecimal characters. Secrets are never printed. Tests cover this.
- **Constant-time comparison.** Python never compares secrets. Firefox compares the SHA-256 of a presented 256-bit token with a stored digest using `===`. Timing can reveal at most a matching prefix of the hash of the attacker's own input. That gives no help toward a preimage, so constant-time comparison is unnecessary.
- **Framing and size.** Socket requests are one line of at most 1 MB. Native frames are bounded at 1 MB in both directions. `send_native` refuses oversized payloads and the handler returns an error. Read-only results are capped at 900 kB before sending.
- **Protocol version.** A `hello`/`review-ready`/`ready` handshake runs before the socket exists. Every request needs `v: 2` and an exact field set, checked in both Python and Firefox.
- **Scope enforcement.** The socket cannot reach the internal v1 `dispatch` API. A review token cannot execute actions, because each action needs its own request credential and digest. Read-only results exclude parked contexts unless the grant has `includeSaved`, which only `options.html` can set and which grants stored before the option lack. They always exclude private windows, unnamed windows, non-HTTP(S) URLs, and URLs with credentials. Notes require `includeNotes`, and legacy grants get only `workIssues`.
- **Replay and stale requests.** Pairings expire after 10 minutes. Actions expire after 10 minutes, or at the window deadline when a window approved them. Execution runs once: a second request returns the receipt. History receipts cannot execute, because they carry the `expired` state and no steps. Snapshots are checked at approval, before execution, and before and after every step. Revoking a window or the policy stops remaining steps.
- **Sender validation.** Firefox delivers `runtime.onMessage` only from the extension's own pages, and the extension has no content scripts. Approval and review-grant messages also require `sender.id` and the exact `options.html` URL. `events.html` can read history only.
- **DOM XSS.** The extension contains no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, or inline scripts. Titles, URLs, notes, context names, and receipt errors are rendered with `textContent` or `append(string)`. `group.html` decodes its fragment inside `try` and writes it with `textContent`. Favicons are limited to `http(s):`, `data:image/`, and `moz-extension:` and load with `referrerPolicy = "no-referrer"`. Markdown links escape the title and wrap the URL in `<…>`. Firefox refuses `javascript:` bookmarks in `tabs.create`.
- **Manifest and CSP.** The manifest declares no host permissions, content scripts, or `web_accessible_resources`. It sets `incognito: not_allowed` and makes `bookmarks` optional. `cookies` is required for `cookieStoreId` in `tabs.create`, `contextualIdentities` for import and for showing and choosing a tab's container, `tabGroups` for tab groups, and `clipboardWrite` for copying links. The Manifest V2 default CSP (`script-src 'self'; object-src 'self'`) applies, and every page loads only local scripts.
- **Alfred client.** It loads the host copy from the private `~/.context-tree` directory, or from a path in the user's own environment. Its only API call, `request_api`, always returns the read-only error, so the workflow is currently inert. Alfred passes arguments through argv, not a shell.
- **`sign.sh` secret handling, apart from F3.** The script does not use `set -x` or echo secrets, and `.amo-upload-uuid` and `dist/` are gitignored.

## Fixes

### F1: URL-derived titles in read-only results

`reviewTitle(title, url, link)` runs for each read-only tab. If the raw URL has a query string or fragment and the title contains one of them (raw or `decodeURI`-decoded), the title is replaced with the sanitized URL. The same happens if the title, without its scheme, starts with the sanitized URL followed by `?` or `#`, which catches Firefox's truncated titles. Other titles are unchanged.

Regression test: `tests/test_actions.js`, "read-only titles never repeat the stripped query string or fragment". It covers echoed, decoded, empty (URL fallback), truncated, fragment-only, and normal titles, and checks that no secret text appears anywhere in the reply.

### F2: titles in `action.prepare` errors

Superseded: **Unsupported pages** now reopen as **Placeholder pages**, so `action.prepare` no longer rejects contexts that contain them and no error mentions them. Read-only results still list only web tabs (`reviewUrl`), so unpaired and paired clients never see `about:` or `file://` tabs.

Regression test: `tests/test_actions.js`, "an unrelated local file tab no longer blocks a move, and unpaired clients never see it".

### F3: signing supply chain

`WEB_EXT_VERSION=8.10.0`, the latest 8.x release, is pinned and used by both `npx` calls. `lint` runs under `env -u WEB_EXT_API_KEY -u WEB_EXT_API_SECRET`.

Regression test: `tests/test_security.js` checks for an exact version, that both runs use it, that lint strips the secrets, and that the script has no `set -x` or secret echo.

### F4: non-JSON numbers on the native port

`json_bytes` uses `allow_nan=False`. An affected request now fails with `ValueError` in the handler, and the client gets `{"ok":false,...}`. Nothing is written to Firefox.

Regression test: `tests/test_review_bridge.py`, `test_non_json_numbers_never_reach_native_port`, covering `NaN`, `Infinity`, and `-Infinity`.

## Decisions

### 1. Replace URL-derived titles with the sanitized URL

- **Decision:** When a title repeats a stripped query string or fragment, return the sanitized URL as the title.
- **Rationale:** This keeps the README promise that query strings and fragments are omitted, and still gives clients a readable label. Titles that only happen to contain matching text are rare, and in those cases the client still gets the URL.
- **Alternatives:** Remove only the matching substring. This is fragile with encodings and truncation. Drop the title entirely. This loses information for normal pages. Expose raw titles behind a grant option. This adds UI and complexity.
- **Status:** Proposed – awaiting user review

### 2. Keep `action.prepare` open to unpaired clients, but make its errors generic

- **Decision:** Keep the documented rule that any local client can propose. Remove tab titles from proposal errors.
- **Rationale:** The README states that each client proposes with its own fresh credential, and five-minute windows cover all clients. Requiring pairing would break that contract. Generic errors close the disclosure with a two-line change.
- **Alternatives:** Require a read-only pairing for `action.prepare`. Return tab IDs instead of titles. This is also a disclosure, though less severe.
- **Status:** Proposed – awaiting user review

### 3. Pin `web-ext` in `sign.sh` instead of adding `package.json` and a lockfile

- **Decision:** Pin 8.10.0 in the script and strip secrets from the lint step.
- **Rationale:** This is the smallest change that removes the floating version from a step that handles the AMO secret. It stays on major version 8, so signing behaviour does not change. A lockfile would overlap with the parallel testing and CI work.
- **Alternatives:** Add `package.json` and `package-lock.json` with integrity hashes, and run `npx --no-install`. Upgrade to web-ext 10.x.
- **Status:** Proposed – awaiting user review

### 4. Reject non-standard numbers when serializing, not when parsing

- **Decision:** Use `allow_nan=False` in `json_bytes`.
- **Rationale:** One choke point protects every message sent to Firefox and to clients, and the existing `ValueError` handling already returns an error reply.
- **Alternatives:** Use `parse_constant` in `read_line`. This covers only socket input, not other paths.
- **Status:** Proposed – awaiting user review

### 5. Defer same-user denial-of-service and defense-in-depth items

- **Decision:** List D1–D12 without changing code.
- **Rationale:** By design, every process running as the user and able to reach the socket is trusted to propose actions. That process can already end the host or edit the profile. These changes would add code in files that other agents are refactoring, for little security gain.
- **Alternatives:** Use a threaded server with per-connection deadlines, `LOCAL_PEERCRED` checks, and an explicit CSP now.
- **Status:** Proposed – awaiting user review

### 6. Keep the changes merge-friendly

- **Decision:** Make one targeted edit per finding with no reformatting. Append tests to the ends of existing test files. Put the script check in the new file `tests/test_security.js`.
- **Rationale:** Parallel refactors touch `background.js`, `action-access.js`, `sidebar.js`, and `contexts.js`.
- **Alternatives:** Extract a shared sanitizer module now.
- **Status:** Proposed – awaiting user review

## Deferred items

| ID | Severity | Location | Item | Suggested follow-up |
| --- | --- | --- | --- | --- |
| D1 | Low | `bridge.py` `UnixServer` | The server handles one connection at a time, and the 30-second timeout applies to each receive. A slow or idle local client can block other clients. | Add a total per-connection deadline, or use `ThreadingMixIn` with a lock around `send_native`. Threads would otherwise interleave frames on stdout. |
| D2 | Info | `bridge.py` `serve` | Peers are not verified with `LOCAL_PEERCRED` or `SO_PEERCRED`. Access relies on the 0700 directory and 0600 socket. | Check the peer UID in `RequestHandler.setup`. |
| D3 | Info | `bridge.py` `receive_native` | An oversized or malformed message from Firefox ends the host instead of being skipped. Socket clients cannot currently trigger this, because Firefox caps its replies. | **Fixed by the Python tooling work:** `receive_native` drains the oversized frame, and the host loop continues. |
| D4 | Info | `action-access.js` `resolve` | An unpaired client can learn whether a context name exists from the error text. Names must be guessed. | Use one error for "not found" and "unsupported" before approval. |
| D5 | Info | `action-access.js` `prepareAction` | Only one pending request is allowed, so any local client can hold the slot for 10 minutes. This is by design. | Per-client queues, or a Settings button to clear the request. Reject already exists. |
| D6 | Info | `review-access.js` `reviewUrl` | Path segments can hold secrets, such as magic links or share IDs. Only credentials, query strings, and fragments are stripped, as documented. | Optionally strip paths for selected hosts, or return origin only. |
| D7 | Low | `action-settings.js` | If a request expires and another arrives at the moment the user clicks, the panel may re-render with the new request just before approval. The comparison code still differs. | Disable **Approve** for about one second after the request details change. |
| D8 | Info | `manifest.json` | The manifest does not declare a CSP, so the Manifest V2 default applies. | Add `"content_security_policy": "script-src 'self'; object-src 'none'; base-uri 'none'"`. |
| D9 | Info | `sidebar.js` `siteIcon` | HTTP(S) favicons load from the extension page. This is a privacy matter only, with no referrer sent. | Fixed (#450): only `data:` icons and extensions' own are shown (`site-icons.js`). The experimental Chrome build still loads them, as Chrome gives no others. |
| D10 | Low | `README.md` install step 1 | The README shows secrets on the command line, which saves them in shell history. | Document `read -rs WEB_EXT_API_SECRET` or a keychain lookup. The README was left unchanged to avoid conflicts. |
| D11 | Info | `alfred/contexts.py` | The client depended on the removed unrestricted API and was inert. It runs `bridge.py` from a path that `CONTEXT_TREE_BRIDGE` can override (same user). | Ported to `review.tabs` and `review.focus`: search, plus switching to an included tab. `review.focus` only activates a tab that `review.tabs` would return. The workflow shares the read-only pairing with other clients. |
| D12 | Info | `review-access.js` | The read-only credential is a long-lived bearer token without expiry, by design. Revoking it in Settings invalidates it. | Optional expiry and rotation reminder. |

## Test results

```
node --test tests/*.js                                                    → 86 passed, 0 failed
PYTHONPATH=bridge uv run --with lz4==4.4.5 python -m unittest discover -s tests → 12 tests OK
```

These counts were taken on the security branch. After integration, `scripts/test.sh` runs 190+ JS tests and 45 Python tests.

Each regression test failed before its fix and passes with it.
