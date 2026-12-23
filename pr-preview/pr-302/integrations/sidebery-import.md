# Import from Sidebery

> Convert a Sidebery window from a Firefox session file or bw archive into a Context Tree import payload.

`bridge/sidebery.py` converts a window from a `bw` archive directory or a Firefox `sessionstore.jsonlz4` file into a Context Tree import payload. It is a Python script in the repository, separate from the `context-tree` command. Run it from a checkout with [uv](https://docs.astral.sh/uv/), which installs its one dependency (`lz4`):

```sh
uv run bridge/sidebery.py /path/to/context-archive --topic "Work and planning" --output /private/tmp/work-context.json
uv run bridge/sidebery.py /path/to/sessionstore.jsonlz4 --window 2 --name "Research" --output /private/tmp/research-context.json
```

## What is imported

- Tabs, Sidebery parent links, and folding state
- Pinned state, container assignment, and selected tab
- Sidebery group pages (converted to Context Tree group pages)

## Containers

- A `bw` archive uses its accompanying `containers.json`.
- For a standalone session file, pass the source profile's `containers.json` with `--containers` when the window uses containers.
- The importer matches container name, color, and icon in the destination. Pass `--create-containers` to create missing container identities (you will still need to sign in again in the destination profile).

## Notes and limitations

> **Caution**
>
> The generated JSON file contains private tab URLs and titles. Keep output files outside the repository.

- A tab's custom Sidebery title becomes its [tab name](https://pimlock.github.io/firefox-context-tree/pr-preview/pr-302/guides/sidebar-and-contexts.md#tab-names-notes-and-age). The page's own title is kept next to it, so Firefox's tab strip shows that title before the tab loads. If the session file has no title for the page, or the import file was made by an older version of the script, the tab strip shows the URL until the tab loads.
- `--output /path/to/import.json` is required. The script only converts; it never opens or changes Firefox.
- Installing the payload as a parked context needs the internal `context.import` method. The local API and the `context-tree` command do not accept imports.
- The importer reads Firefox's saved session data (`sessionstore.jsonlz4`), not Sidebery's standalone snapshot JSON format.
