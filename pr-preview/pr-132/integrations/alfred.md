# Alfred Workflow

> Search approved Firefox contexts and switch to open tabs directly from Alfred on macOS.

The Alfred workflow in `alfred/` searches approved contexts and switches to their tabs using the read-only pairing. It never modifies tabs.

## Setup

1. Install the native messaging host and pair read-only access (see [Local CLI & Read-Only Pairing](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-132/integrations/cli-and-read-only.md)):
   ```sh
   uv run bridge/bridge.py pair-review
   ```
   Approve the code in **Context Tree Settings → Security → Read-only access**. Alfred shares `~/.context-tree/review.token`, so it sees the same approved contexts (and notes only if enabled).
2. Build and import the workflow:
   ```sh
   scripts/alfred.sh --open
   ```
   This builds `dist/Firefox-Contexts.alfredworkflow` and opens it in Alfred. The scripts require [uv](https://docs.astral.sh/uv/) in `~/.local/bin`, `/opt/homebrew/bin`, or `/usr/local/bin`. To update later, rerun the script and replace the existing workflow.

## Keywords

| Keyword | Action |
| --- | --- |
| `bw` | List approved open contexts. Press **Return** or **Tab** to list a context's tabs. |
| `bwt` | Search tab titles, URLs, context names, and allowed notes across approved contexts. |

## Behavior and limitations

- On a tab result, **Return** switches to it in Firefox. If the tab has since closed, **Return** opens its sanitized URL in a new tab (read-only URLs omit query strings and fragments).
- **Cmd+Return** copies the URL.
- Saved (closed) contexts do not appear, even if the pairing allows reading them. Workflows built before that option existed do list them, so rerun `scripts/alfred.sh --open` after you enable it. Unnamed windows and non-web tabs do not appear either.
- Opening or switching whole contexts is not supported in Alfred; use the Firefox sidebar or command palette instead.
