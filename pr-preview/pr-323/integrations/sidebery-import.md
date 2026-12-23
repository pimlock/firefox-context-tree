# Import from Sidebery

> Convert a Sidebery window from a Firefox session file or bw archive into a Context Tree import payload.

`bridge/sidebery.py` converts a Sidebery window from a `bw` archive directory or a Firefox `sessionstore.jsonlz4` file into a Context Tree import payload. It is a standalone Python script in the repository (separate from the `context-tree` command) that runs with [uv](https://docs.astral.sh/uv/), which installs its single dependency (`lz4`) automatically.

## Convert a window

1. Run `bridge/sidebery.py` from a repository checkout, pointing `--output` at a file outside the repository:
   ```sh
   # From a bw archive directory
   uv run bridge/sidebery.py /path/to/context-archive --topic "Work and planning" --output /private/tmp/work-context.json

   # From a Firefox sessionstore.jsonlz4 file
   uv run bridge/sidebery.py /path/to/sessionstore.jsonlz4 --window 2 --name "Research" --output /private/tmp/research-context.json
   ```
2. Install the generated JSON payload as a parked context via Context Tree's internal `context.import` method. The script only converts; it never opens or modifies Firefox.

> **Caution**
>
> The generated JSON file contains private tab URLs and titles. Keep output files outside the repository.

## What is imported

- Tabs, Sidebery parent links, and folding state
- Pinned state, container assignment, and selected tab
- Sidebery group pages (converted to Context Tree group pages)

## Containers

- A `bw` archive uses its accompanying `containers.json` automatically.
- For a standalone `sessionstore.jsonlz4`, pass the source profile's `containers.json` with `--containers` when the window uses containers.
- The importer matches containers by name, color, and icon in the destination. Pass `--create-containers` to create missing container identities (you will still need to sign in again in the destination profile).

**Custom Sidebery titles & older import files**

A tab's custom Sidebery title becomes its [tab name](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-323/guides/sidebar-and-contexts.md#tab-names-notes-and-age). The page's own title is kept alongside it so Firefox's tab strip shows that title before the tab loads. If the session file has no page title — or the import file was created by an older version of the script — the tab strip shows the URL until the tab loads.

**Input format & import limitations**

- `--output /path/to/import.json` is required.
- The local socket API and the `context-tree` command do not accept imports; installing a payload requires the internal `context.import` method.
- The script reads Firefox's saved session data (`sessionstore.jsonlz4`), not Sidebery's standalone snapshot JSON format.
