---
name: measure-performance
description: Measures Context Tree's speed and memory in a real headless Firefox with the benchmark in tests/perf, compares a PR with main, and reads the results, also those of the nightly run, which compares main with a pinned reference commit. Use when a change touches background listeners, the tree, storage, sidebar or palette rendering, or bulk tab handling, when reviewing such a PR, or when the nightly perf issue reports a regression.
---

# Measure performance

`tests/perf/bench.mjs` runs fixed, synthetic workloads in a fresh headless Firefox through the e2e harness
(`tests/e2e/firefox.mjs`: same isolated profile and native host as a scenario). It writes one JSON result. Locally it runs
in the Linux VM, through `node tests/e2e/vm.mjs bench`; `bench.mjs run` itself refuses to start Firefox on macOS. The
nightly workflow `.github/workflows/perf.yml` runs it on main, next to a pinned reference commit, and keeps every result on the `perf-data` branch.

## When to run it

Run it before and after a change (or have the reviewer run it) when the PR touches:

- background listeners (`tabs.on*`, `windows.on*`, `sessions`), or the background queue (`serialize`);
- the tree: `windowTree`, tab nodes, closed parents, reparenting, Close branch and Undo;
- `storage.local` or `sessions` values: what is stored, how often, how big;
- sidebar or palette rendering;
- bulk tab handling: opening, closing, restoring or moving many tabs.

Not needed for copy, CSS-only tweaks, docs, or settings pages.

## Run it

```sh
# bench checks --sizes (positive multiples of 20) and --repeats (whole number >= 1) before starting Firefox
node tests/e2e/vm.mjs baseline --out <dir>/main             # origin/main's extension/
node tests/e2e/vm.mjs bench --reference <dir>/main/extension --out <dir>/pr.json   # this checkout next to main
node tests/perf/bench.mjs compare <dir>/pr.json             # main is in the "reference" column
```

To review a PR from the main checkout, add `--extension ../ct-review-<PR>/extension`. Keep `<dir>` in your own
folder in the scratchpad.

- `--reference` measures the second folder in the same run. Per size, each side gets two sessions of Firefox around each
  other (reference, PR, PR, reference; the next size the other way round) and shares `--repeats` between them, so a
  machine that gets slower during the run moves both sides alike, best with an even number. `context.open` and the
  memory metrics, one sample per session, get two. Without it, `bench` measures one folder, and
  `compare BASE.json HEAD.json` compares two results.
- A full run (`--sizes 100,400,1000 --repeats 5`) takes about 7 minutes in the VM on an M3 Pro, and a bit more than
  twice that with `--reference`, because each session sets up and warms up on its own. For a quick look use
  `--sizes 400 --repeats 3`; compare only runs made with the same sizes.
- `vm.mjs bench` takes both places for a browser, so it waits for scenario runs and they wait for it. Desktop sessions
  and builds still run next to it and show up as noise; it names the other containers. Run it again if a
  difference is near its threshold.
- Results from different machines are not comparable, and the VM is a machine of its own: never compare its numbers with
  ones measured on the Mac itself, also not with the noise table below. Measure both sides again in the VM. The same
  holds for the nights in the history: GitHub hands out many CPU models (5 in the first 8 nights, some 1.5 times as fast
  as others), so compare a night only with the reference in the same line.

## What it measures

Metric names are `<workload>@<tabs>`. Times are in ms, measured in the extension page that made the request, and
lower is better for every metric. Each workload runs once to warm up, then `--repeats` times; the result keeps the
samples, median, MAD (median absolute deviation), min and max.

| Metric | What it is |
| --- | --- |
| `open.tabs.create` / `open.tabs.queue` | `tabs.create` of N tabs at once into a 22-tab window that remembers 20 closed parents (PR #143's case): time to create them, then how long the next `tree.get` waited behind the background queue. |
| `open.window.create` / `open.window.queue` | The same with `windows.create` of an N-tab window. |
| `context.open` | Opening a saved N-tab context (synthetic, 20-tab branches, discarded tabs). One sample per run. |
| `tree.get` | An idle `tree.get` of that N-tab window. |
| `sidebar.render` | `sidebar.html` loaded in an iframe of that window, until it shows every row. |
| `palette.open` / `palette.search` | `contexts.html#tabs` until it lists tabs; then typing `page 0` key by key, with layout after each key. |
| `branch.close` / `branch.undo` | Close branch on a 20-tab branch (`tab.close` with `includeDescendants`), then Undo close branch until `tree.get` shows the whole tree again. |
| `branch.group` / `branch.ungroup` | A branch of up to 300 tabs, in a window of N tabs, moved into a tab group at the window's end, and back to the front. Pinning such a parent moves its branch in the same way, but the reference is from before pinning moved it, so there is no metric for it. |
| `reopen.closedTabs` | Ten leaf tabs closed, then Firefox's Reopen Closed Tab (`History:UndoCloseTab`) ten times, until each is back under its parent. |
| `memory.background` / `memory.sidebar` | Explicit memory of the background page / the sidebar showing the N-tab tree, from Firefox's memory reporters (`nsIMemoryReporterManager`, the data behind about:memory) after a full GC, once the open context is saved. |
| `memory.background.startup` | The background page right after startup (one sample per size). |
| `memory.extensionProcess` | Memory of the whole extension process (`ChromeUtils.requestProcInfo`), which also hosts Firefox's built-in add-ons. Coarse. |
| `storage.local` | JSON size of everything in `storage.local` once an auto-save has stored the open N-tab context. |

The env block records Firefox, commit (and whether `extension/` had uncommitted changes), OS, CPU, runner and
`workload`, the `WORKLOAD_VERSION` from `tests/perf/analysis.mjs`.

**Changing a workload** (its steps, sizes, synthetic data, or what a metric times): bump `WORKLOAD_VERSION` in the
same PR. Both sides of a night run today's workloads, so the next night is compared as usual; the version tells readers of
the history where its numbers change their meaning, and an open `perf` issue from before it no longer closes itself. If
the reference can't run the new steps, move it in the same PR (see "The reference").

**Changing Firefox**: the nightly installs the Firefox Developer Edition build pinned, with its SHA-256, in
`tests/desktop/image/firefox.sha256`, shared with the agent desktop. Bump it as CONTRIBUTING ("Updating Firefox")
describes. A new Firefox shifts every metric, but on both sides of a night, so it raises no alarm by itself.

## Read and compare results

`compare` prints, per metric: base, head, head's MAD, the change, the threshold and a status. A metric is
**REGRESSED** only when it is worse by more than its relative threshold *and* by more than its absolute floor
(`THRESHOLDS` in `tests/perf/analysis.mjs`). `--fail-on-regression` makes it exit 1; nothing else does.

- Comparing two files prints a WARNING listing what differs in their setups: platform, arch, CPU count or model,
  Firefox, workload version, sizes or repeats. Treat such a comparison as a rough guide only.
- The spread is `-` for a metric with one sample (without `--reference`: `context.open`, the per-size memory metrics and `storage.local`): its noise
  only shows across runs. A metric marked `*` is coarse, as the footnote says: `memory.extensionProcess` includes
  Firefox's built-in add-ons.

- Look at MAD next to the change: a change inside a few MADs is noise, whatever the status says.
- `*.queue`, `tree.get`, `branch.*` and `reopen.*` show background cost; `sidebar.render` and `palette.*` show
  page cost; `*.create` mostly shows Firefox itself.
- A regression at 1000 tabs but not at 100 points at something that grows with the tree (an O(n²) loop, a
  `tree.get` per tab).
- Before claiming a regression in a PR or review, rerun both sides and quote both runs.

## The nightly run

`.github/workflows/perf.yml` measures main and the reference in turns in one job, so on one machine, and compares them. A
night therefore needs no earlier nights: one on a CPU model that never ran before is compared like any other. The
benchmark takes about 2.3 times as long as one side alone: 20 minutes on a fast CPU, about 35 on the slowest seen. It is report-only: a regression never fails the run.

### The reference

`tests/perf/reference.json` names the commit whose level is accepted, and why. A person moves it in a PR, to a commit that
is on main already; nothing moves it by itself, so a regression can't become the new normal unnoticed, and many small ones
add up until they are flagged. Move it when:

- a regression is accepted: to a commit that has it, with the reason, and `Closes #N` for the `perf` issue;
- an improvement should be kept: otherwise a later change can lose it again without being flagged;
- the reference no longer runs with today's benchmark or its native host.

Before moving it, look at the last nights: what else the new reference has is accepted with it. To try a new one, run the
workflow on the PR's branch, which records nothing and touches no issue.

When only the reference fails, or its commit can't be fetched, the night has no comparison: the run gets an annotation
and a step summary that start with "No comparison:", with the error. It isn't a regression, so no issue is opened,
commented on or closed. Main's numbers are still recorded. Once is a hiccup, so the run stays green. From the third such
night in a row (`MISSING_NIGHTS` in the workflow), the nightly fails as its last step and says to move the reference;
`bench.mjs missing` decides this from the history. A run with a comparison or a moved reference starts the count again. A
night that failed for another reason isn't in the history and changes nothing. A run started by hand never fails for this
and isn't counted.

### The history

Every nightly run on main appends one JSON line to `history.jsonl` on the orphan branch `perf-data`: env, each metric's
median, MAD, min, max and n (no raw samples), the same for the `reference` with its commit (or its `error`), `compared`
(whether the reference was measured), `regressed` (the metrics that were worse than it), and `event` (what started
the run: `schedule` or `workflow_dispatch`). Lines from before the reference
have none and `compared: false`. Only runs with the nightly sizes and repeats (100,400,1000 × 4) are recorded; a manual
run with other inputs only writes the step summary. The workflow creates the branch on its first run. Fetch it without
checking it out:

```sh
git fetch origin +refs/heads/perf-data:refs/remotes/origin/perf-data
git show origin/perf-data:history.jsonl > <dir>/history.jsonl
# A metric over time, as a ratio to the reference. Milliseconds of different nights are not comparable.
jq -r 'select(.compared) | "open.tabs.queue@400" as $m
  | [.date, .commit[0:7], .reference.commit[0:7], .metrics[$m].median / .reference.metrics[$m].median] | @tsv' <dir>/history.jsonl
```

The commits between the last night without a regression and the first one with it are the ones to look at.

### The perf issue

When a metric is worse than the reference by more than its threshold, the workflow opens one issue labelled `perf`. Its
description stays the table of that night. The reference doesn't move, so a regression that persists is flagged every
night; the workflow comments with a night's run link and table only when it has news: a metric that hasn't regressed
since the issue opened (or not in the last 3 compared nights), or one that got worse by more than its thresholds since
it was last posted. On other nights the step summary says that the issue already has it. `bench.mjs news` decides this.

The issue closes itself when the regression is gone. On each recorded night that regressed nothing, the workflow runs
`bench.mjs streak` with the issue's creation time, and closes the issue, with a comment, when both hold for the last 3
compared nights (`CLEAN_NIGHTS` in the workflow):

- each of them regressed nothing;
- in each of them, every metric that regressed since the issue opened is worse than the reference by no more than its
  relative threshold. The absolute floor doesn't count here: on a faster CPU, the same regression can be too few
  milliseconds to be flagged.

Nights on any CPU model count. A night without a comparison, or one that failed, neither counts nor breaks the streak. The
step summary gets an `Auto-close:` line on each night it checks. A person closes the issue when:

- the reference or the workload version changed after it opened: the nights since then don't show whether the regression
  is gone;
- it was opened by hand (the last history entry before its creation time isn't a regression) or reopened by hand (its
  `stateReason` is `REOPENED`).

**Closing it by hand doesn't accept the regression**: the next night that regresses opens a new issue. Move the reference to
accept it. Each run's full result, with samples, is also a workflow artifact for 30 days.

To run it by hand: Actions → Performance → Run workflow (sizes and repeats are inputs). Only runs on main with the
nightly inputs write to `perf-data` or touch the issue.

## Run-to-run noise behind the thresholds

Measured on macOS before the benchmark moved to the VM, on an M3 Pro (12 CPUs) with Firefox Developer Edition 163.0b2,
December 2026. The noise of a quiet VM has not been measured yet. The runs: two full runs of the final benchmark
back to back, plus two earlier runs of the same workloads, one of them while other agents' Firefox runs
pushed the load average to about 20. "Pair" is the largest gap between the two final runs at any size; "with load" is
the largest gap across all four.

| Metrics | Pair | With load | Threshold (worse by more than both) |
| --- | --- | --- | --- |
| `storage.local` | 0% | 0% | 5% and 1 KB |
| `memory.background`, `memory.sidebar` | ≤6% | 22%* | 20% and 512 KB |
| `memory.extensionProcess` | ≤12% (12.6 MB) | 19% (21 MB) | 30% and 32 MB |
| `tree.get` | ≤1 ms | 33% (1 ms) | 50% and 5 ms |
| `sidebar.render`, `palette.open` | ≤8% (5 ms) | 20% (12 ms) | 30% and 15 ms |
| `palette.search` | ≤8% (5 ms) | 33% (20 ms) | 40% and 20 ms |
| `open.*.queue`, `branch.*`, `reopen.closedTabs` | ≤24% (87 ms) | 97% (73 ms), 39% (1.1 s) | 50% and 75 ms |
| `open.*.create` | ≤12% (242 ms) | 43% (3.7 s) | 50% and 300 ms |
| `context.open` (one sample) | ≤7% (176 ms) | 142% (3.6 s) | 75% and 1000 ms |

\* Between the earlier and the final version of the harness, not run-to-run noise.

The thresholds sit above the quiet pair's noise and mostly above the loaded runs'. With them, none of the four runs
flags another, except one loaded `context.open@1000`. As a check, a copy of the extension that spends 2 ms more per
created tab (800 ms over 400 tabs) showed `open.tabs.queue@400` +725 ms and `open.window.queue@400` +665 ms, both
REGRESSED, and nothing else. The nightly compares two sides of the
same run. Two CI runs that measured the same extension on both sides (an EPYC 7763 with 5 repeats and an EPYC 9V45 with 4)
flagged nothing: timings differed by up to 20% (`open.window.queue@1000`), most by less than 10%, and memory by up to 3%.
Tighten a threshold once more nights in `perf-data` show the same.
