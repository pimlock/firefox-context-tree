# Local API schema

`v3.schema.json` defines protocol 3 of the local socket API: the request and reply envelope, each method's params and result, and the error codes. It is the single source for the extension's validation, the MCP tool schemas and the API docs.

## Files

- `v3.schema.json`: JSON Schema 2020-12, limited to the keywords `extension/schema-check.js` supports (the test fails on any other). `methods` maps each method to its params, result and possible error codes.
- `examples/v3/<Definition>.json`: `valid` values, and `invalid` values with the reason and the exact `{path, keyword}` failures expected. Once protocol 3 ships, only add examples: a released example is a promise to clients, and the future breaking-change check relies on it.
- `extension/api-schema.js`: generated from the schema, because extension scripts cannot import JSON.

## After editing the schema

```bash
node scripts/api-schema.js
```

```bash
scripts/test.sh js python
```

`tests/test_api_schema.js` runs the examples through the extension's validator and checks that the generated file is current. `tests/test_api_schema.py` runs them through the `jsonschema` package as an independent reference.

## Transport

### Local socket (clients ⇄ host)

- `~/.context-tree/api.sock`, owner-only. The host accepts only peers with the same user id.
- One connection per request. The client writes one request line (`Request`, at most 1 MB) and reads reply lines (`Response`) until it gets a final one (`ok` true or false). Methods that wait (`action.submit` with `wait: "approval"`, `action.wait`) may send `progress` lines first.
- The host gives a request 30 s, or `params.waitMs` + 30 s when the request carries a numeric `waitMs`. Then it replies `unavailable` and drops the ticket.
- Envelope failures the host catches itself (bad JSON, unknown method, bad `auth` shape) get a final error line with `id` null if the id is unreadable.
- `auth` is the client's 64-hex token. The extension stores only its SHA-256 digest. `client.pair` and `system.describe` need no `auth`. A paired client that sends its `auth` with `client.pair` asks for different access: approving updates that client, and its old token keeps working until then.

### Native messaging (host ⇄ extension)

Firefox frames: a 4-byte native-endian length, then UTF-8 JSON (1 MB cap each way).

1. host → extension: `{"type":"hello","protocols":[3],"hostVersion":"1.0.0","program":"~/.local/bin/context-tree"}`. `program` starts this host from a terminal, quoted as one word for a shell; Settings shows it in its commands. Hosts up to 0.28.0 don't send it. For hosts 0.25.0 to 0.28.0, the extension reads the path from the doctor command in their "already running" sentence.
2. extension → host: `{"type":"accept","protocol":3,"extensionVersion":"1.4.0"}`, or `{"type":"incompatible","protocols":[2,3]}`. An extension that only knows protocol 2 ignores the array form, so a host that hears nothing in 5 s reports that the extension does not answer or is too old.
3. host → extension, once it holds the lock and listens on the socket: `{"type":"ready","protocol":3}`, or `{"type":"error","error":"…","code":"…","details":{…}}` when it cannot run. `error` is an English sentence. The extension translates `code` with its `details`, and shows the sentence when it doesn't know the code or there is none, as with hosts up to 0.28.0. Keep "already running" and the PID in the first sentence, as older extensions look for them:

   | `code` | `details` |
   | --- | --- |
   | `alreadyRunning` | `pid`: the running host's process, or null |
   | `folderNotPrivate` | `path`: the socket's folder, which others can open or which is not a folder of this user |
   | `notASocket` | `path`: something else is where the socket goes |
   | `fileError` | `path`, and `errno`: the system's error number |

4. Each client request: host → extension `{"type":"request","ticket":"<32 hex>","request":{…}}`.
5. Replies: extension → host `{"type":"progress","ticket":"…","progress":{…}}` (any number), then `{"type":"response","ticket":"…","response":{…}}`. The host writes `{"id":<request id>,"progress":…}` lines and the final `response` to the client unchanged.
6. If the client disconnects first (closing only its sending side does not count), or the host times out: host → extension `{"type":"cancel","ticket":"…"}`. A request still queued in the extension then never starts. A batch already submitted is cancelled only if it was submitted with `onDisconnect: "cancel"`.

The extension keeps protocol 2 (`hello` with `"protocol":2`, then `review-ready`) for one release so older Python bridges still connect.
