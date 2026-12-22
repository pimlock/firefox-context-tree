---
name: measure-performance
description: Measures Context Tree's speed and memory in a real headless Firefox with the benchmark in tests/perf, compares a PR with main or with the nightly history on the perf-data branch, and reads the results. Use when a change touches background listeners, the tree, storage, sidebar or palette rendering, or bulk tab handling, when reviewing such a PR, or when the nightly perf issue reports a regression.
---

# Measure performance

`tests/perf/bench.mjs` runs fixed, synthetic workloads in a fresh headless Firefox through the e2e harness
(`tests/e2e/firefox.mjs`: same isolated profile and native host as a scenario). It writes one JSON result. Locally it runs
in the Linux VM, through `node tests/e2e/vm.mjs bench`; `bench.mjs run` itself refuses to start Firefox on macOS. The
nightly workflow `.github/workflows/perf.yml` runs it on main and keeps every result on the `perf-data` branch.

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
node tests/e2e/vm.mjs bench --out <dir>/pr.json             # this checkout's extension/
node tests/e2e/vm.mjs baseline --out <dir>/main             # origin/main's extension/
node tests/e2e/vm.mjs bench --extension <dir>/main/extension --out <dir>/main.json
node tests/perf/bench.mjs compare <dir>/main.json <dir>/pr.json
```

To review a PR from the main checkout, pass `--extension ../ct-review-<PR>/extension`. Keep `<dir>` in your own
folder in the scratchpad.

- A full run (`--sizes 100,400,1000 --repeats 5`) takes about 7 minutes in the VM on an M3 Pro. For a quick look use
  `--sizes 400 --repeats 3`; compare only runs made with the same sizes.
- `vm.mjs bench` takes both places for a Firefox, so it waits for scenario runs and they wait for it. Desktop sessions
  and builds still run next to it and show up as noise; it names the other containers. Run each side twice if a
  difference is near its threshold; alternate main and PR.
- Results from different machines are not comparable, and the VM is a machine of its own: never compare its numbers with
  ones measured on the Mac itself, also not with the noise table below. Measure both sides again in the VM. The
  history only compares runs with the same OS, CPU architecture, CPU count, CPU model and workload version. GitHub's
  4-CPU Linux runners are sometimes an AMD EPYC and sometimes a much faster Intel Xeon, so each builds its own
  baseline. With nights split between them, each needs about 6 nights before it can flag a regression, and its 7-run
  window spans about two weeks.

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
| `reopen.closedTabs` | Ten leaf tabs closed, then Firefox's Reopen Closed Tab (`History:UndoCloseTab`) ten times, until each is back under its parent. |
| `memory.background` / `memory.sidebar` | Explicit memory of the background page / the sidebar showing the N-tab tree, from Firefox's memory reporters (`nsIMemoryReporterManager`, the data behind about:memory) after a full GC. |
| `memory.background.startup` | The background page right after startup (one sample per size). |
| `memory.extensionProcess` | Memory of the whole extension process (`ChromeUtils.requestProcInfo`), which also hosts Firefox's built-in add-ons. Coarse. |
| `storage.local` | JSON size of everything in `storage.local` after the workloads (includes the saved N-tab context). |

The env block records Firefox, commit (and whether `extension/` had uncommitted changes), OS, CPU, runner and
`workload`, the `WORKLOAD_VERSION` from `tests/perf/analysis.mjs`.

**Changing a workload** (its steps, sizes, synthetic data, or what a metric times): bump `WORKLOAD_VERSION` in the
same PR. The history only compares runs with the same version, so the nightly starts a fresh baseline instead of
opening a `perf` issue for the change. It needs 3 new nights before it can flag regressions again.

**Changing Firefox**: the nightly installs the Firefox Developer Edition build pinned, with its SHA-256, in
`tests/desktop/image/firefox.sha256`, shared with the agent desktop. Bump it as CONTRIBUTING ("Updating Firefox")
describes. A new Firefox shifts every metric; the nightly issue says so when Firefox changed within its history.

## Read and compare results

`compare` prints, per metric: base, head, head's MAD, the change, the threshold and a status. A metric is
**REGRESSED** only when it is worse by more than its relative threshold *and* by more than its absolute floor
(`THRESHOLDS` in `tests/perf/analysis.mjs`). `--fail-on-regression` makes it exit 1; nothing else does.

- Comparing two files prints a WARNING listing what differs in their setups: platform, arch, CPU count or model,
  Firefox, workload version, sizes or repeats. Treat such a comparison as a rough guide only.
- The spread is `-` for a metric with one sample (`context.open`, the per-size memory metrics and `storage.local`): its noise
  only shows across runs. A metric marked `*` is coarse, as the footnote says: `memory.extensionProcess` includes
  Firefox's built-in add-ons.

- Look at MAD next to the change: a change inside a few MADs is noise, whatever the status says.
- `*.queue`, `tree.get`, `branch.*` and `reopen.*` show background cost; `sidebar.render` and `palette.*` show
  page cost; `*.create` mostly shows Firefox itself.
- A regression at 1000 tabs but not at 100 points at something that grows with the tree (an O(n²) loop, a
  `tree.get` per tab).
- Before claiming a regression in a PR or review, rerun both sides and quote both runs.

## History and the nightly issue

Every nightly run on main appends one JSON line to `history.jsonl` on the orphan branch `perf-data`: env, each
metric's median, MAD, min, max and n (no raw samples), `compared` (whether it had at least 3 comparable runs before
it) and `regressed` (the metrics it flagged). Only runs with the nightly sizes and repeats (100,400,1000 × 5) are
recorded; a manual run with other inputs only writes the step summary. The workflow creates the branch on its first run. Fetch it
without checking it out:

```sh
git fetch origin +refs/heads/perf-data:refs/remotes/origin/perf-data
git show origin/perf-data:history.jsonl > <dir>/history.jsonl
node tests/perf/bench.mjs compare <dir>/pr.json --history <dir>/history.jsonl    # only meaningful on a similar machine
jq -r '[.date, .commit[0:7], .metrics["open.tabs.queue@400"].median] | @tsv' <dir>/history.jsonl
```

The nightly compares its result with the median of the last 7 comparable runs (a metric needs at least 3) before
appending it. When a metric regresses past its threshold it opens one issue labelled `perf`, or, if one is open,
comments on it with that night's run link and table. The description stays the table of the night that opened the
issue. It never fails the run because of a regression.

A regression that persists is flagged for only a few nights: the rolling 7-run median then absorbs the slower level,
and later runs compare clean against it. The issue stays open anyway until the regression is gone or someone closes
it.

The issue closes itself only when the regression is gone. On each recorded night that regressed nothing, while a
`perf` issue is open, the workflow runs `bench.mjs streak` with the issue's creation time. Each kind of runner (CPU
model, CPU count, workload version) that recorded a regression since the issue opened is judged on its own runs, and
for each of them both of these must hold:

- its last 3 recorded runs (`CLEAN_NIGHTS` in the workflow) were each `compared` with an empty `regressed`;
- every metric that regressed on it since the issue opened is, in each of those runs, within thresholds of its own
  baseline from before it *first* regressed there. The regressions since the issue opened start at the run that
  opened it. The workflow creates the issue right after recording that run, so it is the last history entry dated at
  or before the issue's creation time. A later regression, a worse step of the same metric, or one noisy night
  therefore adds a metric to check, but never moves an earlier metric's baseline.

The workflow then comments with the run link and, for those metrics, the comparison of the latest run with their
baselines, and closes the issue. The step summary gets an `Auto-close:` line on each night it checks. Apart from the
issue's creation time and whether it was reopened, the decision comes from the history alone:

- A run that failed or was skipped never reaches the history, so it neither counts as clean nor breaks the streak.
- Runs on kinds of machines that recorded no regression since the issue opened are ignored. A regression seen on both
  CPU models closes only after 3 fixed nights on each, so it can take about a week when they alternate.
- A kind of runner that stops running (an old workload version, a runner type GitHub stops handing out) never gets
  its clean nights, so the issue stays open; the step summary names it, and a person closes it.
- A `perf` issue opened by hand (the last history entry before its creation time isn't a regression) or reopened by
  hand (its `stateReason` is `REOPENED`) never closes itself either: a person opened it, so a person closes it.

**Close it by hand** to accept a regression (the new level becomes the baseline for later issues), ideally with a
comment linking the reason, or when the summary says a person must decide. The next recorded regression opens a new
issue. Each run's full result, with samples, is also a workflow artifact for 30 days.

`bench.mjs streak history.jsonl --since TIME [--state-reason REASON] [--clean-runs 3] [--markdown FILE]` prints
`clean=true` or `clean=false` and a `reason=` line, judging each kind of runner that regressed since `--since` on its
own runs in the history.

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
REGRESSED, and nothing else. The nightly compares with a median of up to 7 runs, which is steadier than one run;
tighten a threshold once `perf-data` shows how noisy the CI runner is.
