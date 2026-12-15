# Python tooling and code quality

> **Superseded for the bridge.** The Python bridge (`bridge/bridge.py`) and the Python Alfred client were replaced by one Rust binary, `context-tree` (`native-rs/`), which is the native host, the CLI, an MCP server and the Alfred backend. See [`contribute/architecture/native-bridge.html`](../architecture/native-bridge.html). The decisions below still apply to the Sidebery importer (`bridge/sidebery.py`) and the Python tests; the parts about `bridge.py` are kept as a record.

Decisions made while modernising the Python side (`bridge/bridge.py`, `bridge/sidebery.py`, `alfred/contexts.py`, `tests/`). The user was away, so each decision awaits review.

## 1. pyproject.toml for tools, PEP 723 for runtime scripts

**Decision:** Add a non-packaged `pyproject.toml` (`[tool.uv] package = false`) containing tool configuration (ruff, mypy) and a `dev` dependency group (`lz4==4.4.5`, `ruff`, `mypy`), with `uv.lock` committed. The runtime scripts keep PEP 723 inline metadata: `sidebery.py` declares `lz4==4.4.5`, and `bridge.py` now declares `dependencies = []` and `requires-python = ">=3.10"`.

**Rationale:** The scripts are run directly with `uv run path/to/script.py`, and `install` copies `bridge.py` as a single file to `~/.context-tree`. PEP 723 keeps that workflow self-contained. Ruff and mypy need a shared configuration file, and the tests need lz4 plus the tools. A `pyproject.toml` is the standard place for both. Without a PEP 723 block in `bridge.py`, `uv run bridge/bridge.py` would sync the project's dev environment (mypy, ruff) just to run the CLI. With the block, it runs in an isolated, dependency-free script environment. `install` still records `Path(sys.executable).resolve()`, which resolves to the base interpreter.

**Alternatives:** PEP 723 only, with tools run through `uvx` and configured in `ruff.toml`/`mypy.ini`. This was rejected because tool versions would be unpinned and the configuration split across files. A packaged `pyproject.toml` with console scripts was rejected because it would change how the host is installed and copied, which is out of scope and touches the security model.

**Status:** Proposed – awaiting user review

## 2. Ruff for linting and formatting

**Decision:** Use ruff with `line-length = 120`, `target-version = "py310"`, and the rule sets `E, W, F, I, B, UP, C4, SIM, RUF`. `›` is allowed as a confusable because the Alfred workflow renders it deliberately.

**Rationale:** At 120 columns the reformat touched about 260 lines. At 100 columns it touched about 430. The code base already uses long lines. The selected rules catch real bugs (bugbear, pyflakes) and keep imports and syntax modern without stylistic noise. `ANN` is left out because mypy enforces annotations. `S` (bandit) is left out because the concurrent security review covers that area.

**Alternatives:** Black + isort + flake8, which means three tools for the same result. Line length 88 or 100, which means more churn. A broader rule set such as `PL` or `S`, which would be noisier for little gain at this size.

**Status:** Proposed – awaiting user review

## 3. `bridge/bridge.py` excluded from `ruff format` for now (resolved during integration: exclusions removed and file formatted after the security merge)

**Decision:** Format every other Python file, in a separate `style:` commit. Exclude `bridge/bridge.py` from `ruff format`, and ignore `E501` for that file only. Lint rules other than line length still apply to it.

**Rationale:** Another agent is making targeted security changes to `bridge.py`. A whole-file reformat would conflict with every hunk. The functional changes here were kept local, without rewriting the file. Once the security work merges, remove the `[tool.ruff.format] exclude` entry and the `per-file-ignores` entry, then run `uv run ruff format` in its own commit. That reformat changes about 77 lines.

**Alternatives:** Reformat now, which risks painful merges. Leave all files unformatted, which leaves inconsistent style everywhere else.

**Status:** Proposed – awaiting user review

## 4. mypy in strict mode

**Decision:** Use mypy (`strict = true`, `warn_unreachable`, `python_version = "3.10"`) over `bridge/`, `alfred/` and `tests/`. Tests are type-checked but may contain unannotated functions. `lz4` has no stubs and is ignored. JSON values are typed as `dict[str, Any]` (`JSONObject`). Stream parameters use small `Protocol`s (`ByteReader`, `LineReader`).

**Rationale:** The code base is small, so full annotation was cheap, and strict mode keeps new code annotated. mypy installs as a pure Python dev dependency through uv. Pyright would need Node or a wrapper package. Strict mode caught real gaps: an unchecked `spec.loader` in the Alfred loader, and untyped socket replies returned as `Any`.

**Alternatives:** Pyright with `typeCheckingMode = "standard"`. It is a good checker, but adds a Node runtime dependency to the Python tooling. A non-strict mypy configuration would let unannotated code creep back in.

**Status:** Proposed – awaiting user review

## 5. Minimum Python version 3.10

**Decision:** Declare `requires-python = ">=3.10"` in `pyproject.toml` and both PEP 723 headers.

**Rationale:** The code already depended on 3.10 because of `zip(strict=True)`, and it also uses `X | None` annotations. The suite passes on 3.10, 3.13 and 3.14.

**Alternatives:** Python 3.9, the macOS system Python. That would need `from __future__ import annotations`, and `zip(strict=...)` would have to be replaced. 3.11+ would add nothing the code needs.

**Status:** Proposed – awaiting user review

## 6. Native messaging framing robustness

**Decision:** In `bridge.py`:
- `receive_native` reads through `read_exact`, which loops on short reads.
- A truncated header (1–3 bytes) raises `ValueError`. Previously it raised `struct.error` and crashed with a traceback.
- Zero-length frames are still rejected.
- An oversized frame (more than 1 MB) is drained in 64 KB chunks and raises `OversizedMessageError`. The host loop logs it to stderr and continues. The waiting socket client gets the usual 30-second timeout.
- `send_native` keeps the 1 MB host→extension limit and serializes writes with a lock.
- The 4-byte length prefix stays in native byte order (`=I`), as the WebExtensions protocol requires.

**Rationale:** Firefox→host messages may legally exceed 1 MB. Before this change, one oversized reply (for example, a large note export) raised out of `serve()` and killed the host, so every client was disconnected until the user clicked Connect local clients again. Draining the frame keeps the stream aligned. The 1 MB cap on socket clients and on outgoing messages is unchanged, so no larger payloads reach a client. The extension already bounds its own replies, so this is defence in depth.

**Alternatives:** Raise the inbound limit and forward large replies. This was rejected because it changes the client protocol and its limits. A second option was to parse oversized frames to find the ticket ID and send an error immediately. That would mean buffering untrusted data of up to 4 GB.

**Status:** Proposed – awaiting user review

## 7. Socket lifecycle and cleanup

**Decision:**
- The request handler ignores `OSError` when writing a reply to a client that has already disconnected. Previously this caused a traceback on stderr.
- A second host that cannot take the lock now reports "Another Context Tree host is already running" instead of `[Errno 35] Resource temporarily unavailable`.
- The `host` command installs a SIGTERM handler that raises `SystemExit`. The existing `finally` in `serve()` then removes the socket file.
- Socket permissions, the lock, the handshake and the request validation are unchanged.

**Rationale:** Firefox may terminate the host with SIGTERM. The default handler skips `finally`, which left a stale socket behind. The next host removes it, but clients saw "connection refused" in the meantime. The other changes improve error messages without changing behaviour. The security model is deliberately left as it is, because a concurrent review owns it.

**Alternatives:** Call `server.shutdown()` on exit. This was rejected because it blocks for up to 30 seconds while a handler waits for Firefox. The serving thread is a daemon, so the process exits promptly without it.

**Status:** Proposed – awaiting user review

## 8. CLI UX and exit codes

**Decision:**
- Both CLIs expose `build_parser()`, `main(argv)` and `run(argv)`.
- Errors are printed to stderr as `error: …`.
- `bridge.py` exits with 0 on success, 1 on failure or rejection, 2 on usage errors (argparse), 3 when Firefox or the host is not connected (`HostUnavailableError`, a `ValueError` subclass), and 130 on Ctrl-C.
- The help text lists exit codes and examples. Hidden commands (`host`, `call`) no longer appear as `==SUPPRESS==`.
- The client tells apart a missing socket, a stale socket, a timeout, and a host that closed without replying. Each message says how to connect: Firefox running, **Connect local clients**, or `install` plus reload.
- Replies are shape-checked. Plan files are validated before any credential file is created.

**Rationale:** Scripts and agents (see the manage-context-tree skill) need to distinguish "not connected" from "request rejected". Before this change, malformed replies or plans surfaced as `KeyError` tracebacks.

**Alternatives:** The full `sysexits.h` set (for example, 69 for unavailable). This was rejected because it is unfamiliar to most users, and a small documented set is enough.

**Status:** Proposed – awaiting user review

## 9. Sidebery importer validation

**Decision:**
- Malformed input raises `ValueError` with the tab or file named. This covers a non-dict or invalid JSON Sidebery metadata, non-list history entries, a non-integer `index`, a non-integer `userContextId`, identities without color or icon, a missing `containers.json`, a corrupt lz4 block, a session without `windows`, and an archive index that points past the session's windows.
- Parent cycles, including self-parenting, are rejected.
- An existing `--output` path gives a clear message and is not overwritten.
- Direct import without `--output` still calls `request_api` (always rejected by the read-only socket). It now prints a hint to use `--output`.

**Rationale:** The importer's policy is all-or-nothing ("No tabs were imported"), so rejecting unusual input with a precise message is consistent. A cyclic tree would otherwise reach the extension. Built-in containers without a stored name still fall back to their default names.

**Alternatives:** Repair malformed input instead, for example by turning cyclic or missing parents into roots or skipping bad tabs. This was rejected because it silently changes the imported tree, and the existing code already rejects missing parents.

**Status:** Proposed – awaiting user review

## 10. Alfred workflow

**Decision:** Add type hints. Print a usage message and exit with 2 for a missing or unknown mode. Treat malformed replies (`KeyError`/`TypeError`) like other errors, so Alfred shows "Context Tree unavailable". Keep exit 0 for `restore`/`switch` errors so Alfred still shows the message.

**Rationale:** The README notes that the read-only socket rejects the workflow's requests. The workflow should fail gracefully rather than with a traceback. A larger rework is out of scope.

**Alternatives:** Remove the workflow. That decision belongs to the user.

**Status:** Proposed – awaiting user review

## 11. Tests and test command

**Decision:** Add `tests/test_native_host.py`, covering:
- framing: round trip, short reads, EOF, truncation, oversized drain, and the 1 MB send boundary;
- socket client errors;
- an end-to-end host lifecycle over pipes and a real Unix socket: handshake, relay, oversized reply survival, socket removal, an outdated extension, and lock contention;
- CLI exit codes.

Extend `tests/test_sidebery.py` with session, archive, malformed-input, container, cycle and `--output` cases. Coverage grows from 11 to 44 tests. The recommended command is now `PYTHONPATH=bridge uv run python -m unittest discover -s tests`, which uses the dev group. The old `--with lz4==4.4.5` command still works. The README no longer mentions it, because the merged README points to `scripts/test.sh`.

**Rationale:** Staying with stdlib `unittest` avoids churning the existing tests. `PYTHONPATH=bridge` is kept because the modules are scripts, not a package.

**Alternatives:** Migrate to pytest, with `pythonpath` configured in `pyproject.toml`. That would give nicer output, but adds a dependency and changes the command. It is easy to adopt later because unittest tests run under pytest unchanged.

**Status:** Proposed – awaiting user review

## 12. Committed artefacts

**Decision:** No `__pycache__`, `.pyc` or `.DS_Store` files were tracked, so nothing was removed. `.gitignore` now also ignores `.venv/`, `.mypy_cache/` and `.ruff_cache/`.

**Rationale:** These ignores keep the new tooling's local state out of commits.

**Alternatives:** None.

**Status:** Proposed – awaiting user review
