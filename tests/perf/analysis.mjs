export const SCHEMA = 1;

// Bump when a workload changes what it measures (sizes, steps, synthetic data), so the history shows where its numbers
// stop being comparable, and a perf issue opened before the change doesn't close itself after it.
// 2: the extension also connects to its native host on Linux.
// 3: storage and memory are measured once the open context is saved.
export const WORKLOAD_VERSION = 3;

const COARSE = [
  {pattern: /^memory\.extensionProcess@/, note: "the whole extension process, shared with Firefox's built-in add-ons"},
];

export function coarseNote(name) {
  return COARSE.find(({pattern}) => pattern.test(name))?.note ?? null;
}

const KB = 1024;
const MB = 1024 * KB;

// A metric regresses when it is worse than the baseline by more than `pct` (relative) AND by more than `abs` (in the
// metric's unit). The first entry whose pattern matches the metric name applies. See the measure-performance skill
// for the run-to-run noise these were set from.
export const THRESHOLDS = [
  {pattern: /^storage\.local@/, pct: 0.05, abs: 1 * KB},
  {pattern: /^memory\.extensionProcess@/, pct: 0.3, abs: 32 * MB},
  {pattern: /^memory\./, pct: 0.2, abs: 512 * KB},
  {pattern: /^tree\.get@/, pct: 0.5, abs: 5},
  {pattern: /^palette\.search@/, pct: 0.4, abs: 20},
  {pattern: /^(sidebar|palette)\./, pct: 0.3, abs: 15},
  {pattern: /^context\.open@/, pct: 0.75, abs: 1000},
  {pattern: /\.create@/, pct: 0.5, abs: 300},
  {pattern: /./, pct: 0.5, abs: 75},
];

export function thresholdFor(name, thresholds = THRESHOLDS) {
  const {pct, abs} = thresholds.find(({pattern}) => pattern.test(name));
  return {pct, abs};
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarize(samples, unit) {
  const center = median(samples);
  return {
    unit,
    n: samples.length,
    median: center,
    min: Math.min(...samples),
    max: Math.max(...samples),
    mad: median(samples.map(value => Math.abs(value - center))),
    samples,
  };
}

export function judge(name, base, head, thresholds = THRESHOLDS) {
  const {pct, abs} = thresholdFor(name, thresholds);
  const delta = head - base;
  const relative = base === 0 ? (delta === 0 ? 0 : Infinity) : delta / base;
  const beyond = Math.abs(delta) > abs && Math.abs(relative) > pct;
  const status = !beyond ? "ok" : delta > 0 ? "regressed" : "improved";
  return {delta, relative, pct, abs, status};
}

/** Compares two metric maps ({name: {median, unit}}); lower is better for every metric. */
export function compareMetrics(base, head, thresholds = THRESHOLDS) {
  const names = [...new Set([...Object.keys(base), ...Object.keys(head)])].sort(byMetric);
  return names.map(name => {
    const unit = head[name]?.unit ?? base[name]?.unit;
    const spread = head[name]?.n >= 2 ? (head[name].mad ?? null) : null;
    if (!base[name]) return {name, unit, base: null, head: head[name].median, spread, status: "new"};
    if (!head[name]) return {name, unit, base: base[name].median, head: null, status: "missing"};
    return {
      name,
      unit,
      base: base[name].median,
      head: head[name].median,
      spread,
      ...judge(name, base[name].median, head[name].median, thresholds),
    };
  });
}

function byMetric(a, b) {
  const [nameA, sizeA = ""] = a.split("@");
  const [nameB, sizeB = ""] = b.split("@");
  return nameA.localeCompare(nameB) || Number(sizeA) - Number(sizeB) || sizeA.localeCompare(sizeB);
}

export const CLEAN_RUNS = 3;

/**
 * Compares a result with the reference measured in the same run. `compared` is false when the reference has no
 * measurements, because it failed or none was asked for; then nothing can regress.
 */
export function compareWithReference(result, thresholds = THRESHOLDS) {
  const compared = Boolean(result.reference?.metrics);
  const rows = compared ? compareMetrics(result.reference.metrics, result.metrics, thresholds) : [];
  return {compared, rows, regressions: rows.filter(row => row.status === "regressed")};
}

const withoutSamples = metrics =>
  Object.fromEntries(
    Object.entries(metrics).map(([name, {unit, n, median: center, min, max, mad}]) => [
      name,
      {unit, n, median: center, min, max, mad},
    ]),
  );

/**
 * One history line. `compared` says whether the reference was measured in the same run, and `regressed` lists the
 * metrics that were worse than it, so later runs can judge the perf issue from the history alone. `event` is what
 * started the run on GitHub, such as schedule for a night.
 */
export function historyEntry(result, event = null) {
  const {compared, regressions} = compareWithReference(result);
  const {reference} = result;
  return {
    schema: result.schema,
    date: result.env.date,
    commit: result.env.commit,
    event,
    env: result.env,
    compared,
    regressed: regressions.map(row => row.name),
    metrics: withoutSamples(result.metrics),
    ...(reference && {
      reference: {...reference, ...(compared && {metrics: withoutSamples(reference.metrics)})},
    }),
  };
}

/** Appends `result` to the history in `text` as one line. */
export function appendHistory(text, result, event) {
  const prefix = text && !text.endsWith("\n") ? `${text}\n` : (text ?? "");
  return `${prefix}${JSON.stringify(historyEntry(result, event))}\n`;
}

const wasCompared = entry => entry.compared === true && Boolean(entry.reference?.metrics);

const sameSetup = (a, b) => a.reference.commit === b.reference.commit && a.env.workload === b.env.workload;

/**
 * Where the nights that belong to the issue opened at `since` start in `entries`, and whether the nightly opened it.
 * The workflow opens the issue in the run that records the regression, after recording it, so the last entry dated at
 * or before `since` is that regression. When it isn't, a person opened the issue.
 */
function issueStart(entries, since) {
  const opened = Date.parse(since);
  if (Number.isNaN(opened)) throw new Error(`since must be the time the issue opened, got ${since}`);
  const last = entries.findLastIndex(entry => Date.parse(entry.date) <= opened);
  const byNightly = last >= 0 && wasCompared(entries[last]) && entries[last].regressed.length > 0;
  return {byNightly, nights: entries.slice(byNightly ? last : last + 1).filter(wasCompared)};
}

/**
 * Whether the perf issue opened at `since` can close: its last `runs` compared nights regressed nothing, and every
 * metric that regressed since it opened is back in each of them. Nights without a comparison are left out. The
 * reference doesn't move with the nights, so a regression that persists never looks fixed, whatever else regresses
 * meanwhile. Nights on any CPU count, since each is compared with the reference on its own machine. "Back" ignores
 * the absolute threshold: on a faster CPU, the same regression can be too few milliseconds to be flagged.
 *
 * After the reference or the workload changed, the nights no longer show whether the old regression is gone, so a
 * person decides. So do they for an issue opened by hand and a reopened one (any `stateReason`, such as REOPENED).
 */
export function closeCheck(entries, {since, stateReason, runs = CLEAN_RUNS, thresholds = THRESHOLDS} = {}) {
  const {byNightly, nights} = issueStart(entries, since);
  if (stateReason) {
    return {close: false, reason: `The issue was reopened (${stateReason}), so a person closes it.`};
  }
  if (!byNightly) {
    return {
      close: false,
      reason:
        "The issue wasn't opened by a recorded regression (it was opened by hand, or that run wasn't recorded), so a person closes it.",
    };
  }
  const changed = nights.find(entry => !sameSetup(entry, nights[0]));
  if (changed) {
    return {
      close: false,
      reason: `The reference or the workload changed after the issue opened (reference ${shortCommit(nights[0].reference.commit)}, workload ${nights[0].env.workload}, then ${shortCommit(changed.reference.commit)}, workload ${changed.env.workload}), so a person closes it.`,
    };
  }
  const recent = nights.slice(-runs);
  const clean = recent.filter(entry => !entry.regressed.length).length;
  if (recent.length < runs || clean < runs) {
    return {close: false, reason: `Not yet ${runs} clean compared runs in a row.`};
  }
  const names = [...new Set(nights.flatMap(entry => entry.regressed))].sort(byMetric);
  const tables = recent.map(entry => compareWithReference(entry, thresholds).rows);
  const isBack = row => row?.relative <= row?.pct;
  const still = names.filter(name => !tables.every(rows => isBack(rows.find(row => row.name === name))));
  const rows = tables.at(-1).filter(row => names.includes(row.name));
  return still.length
    ? {
        close: false,
        reason: `Not back near the reference in each of the last ${runs} compared runs: ${still.join("; ")}.`,
        rows,
      }
    : {
        close: true,
        reason: `Back near the reference in each of the last ${runs} compared runs: ${names.join("; ")}.`,
        rows,
      };
}

/**
 * The metrics of the last night that the perf issue opened at `since` doesn't show yet, so a regression that persists
 * isn't posted every night. A metric is news when it regresses for the first time since then, regresses again after
 * `runs` compared nights without it, or got worse by more than its thresholds since it was last news. A new reference
 * or workload makes everything news.
 */
export function regressionNews(entries, {since, runs = CLEAN_RUNS, thresholds = THRESHOLDS} = {}) {
  const {nights} = issueStart(entries, since);
  const known = new Map();
  let news = [];
  for (const [index, entry] of nights.entries()) {
    if (index && !sameSetup(entry, nights[index - 1])) known.clear();
    news = [];
    for (const {name, base, head} of compareWithReference(entry, thresholds).rows) {
      if (!entry.regressed.includes(name)) continue;
      const before = known.get(name);
      const isNews =
        !before ||
        index - before.index > runs ||
        judge(name, base * before.ratio, head, thresholds).status === "regressed";
      if (isNews) news.push(name);
      known.set(name, {index, ratio: isNews ? head / base : before.ratio});
    }
  }
  return entries.at(-1) === nights.at(-1) ? news : [];
}

export function parseHistory(text) {
  const entries = [];
  let skipped = 0;
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry?.metrics && entry.env) entries.push(entry);
      else skipped += 1;
    } catch {
      skipped += 1;
    }
  }
  return {entries, skipped};
}

export const shortCommit = commit => commit?.slice(0, 7) ?? "unknown";

/** What differs between two results' environments and configurations, as readable lines. */
export function envDifferences(a, b) {
  const fields = [
    ["platform", r => r.env?.platform],
    ["arch", r => r.env?.arch],
    ["CPU count", r => r.env?.cpus],
    ["CPU model", r => r.env?.cpuModel],
    ["Firefox", r => r.env?.firefox],
    ["workload version", r => r.env?.workload],
    ["sizes", r => r.config?.sizes?.join(",")],
    ["repeats", r => r.config?.repeats],
  ];
  return fields
    .filter(([, read]) => read(a) !== read(b))
    .map(([label, read]) => `${label}: ${read(a) ?? "unknown"} vs ${read(b) ?? "unknown"}`);
}

export function formatValue(value, unit) {
  if (value === null || value === undefined) return "-";
  if (unit === "bytes") {
    if (Math.abs(value) >= MB) return `${(value / MB).toFixed(1)} MB`;
    if (Math.abs(value) >= KB) return `${(value / KB).toFixed(1)} KB`;
    return `${Math.round(value)} B`;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ms`;
}

function formatDelta(row) {
  if (row.delta === undefined) return "-";
  const sign = row.delta > 0 ? "+" : row.delta < 0 ? "-" : "";
  const pct = Number.isFinite(row.relative) ? `${sign}${Math.abs(row.relative * 100).toFixed(0)}%` : "n/a";
  return `${pct} (${sign}${formatValue(Math.abs(row.delta), row.unit)})`;
}

function formatThreshold(row) {
  return row.pct === undefined ? "-" : `>${Math.round(row.pct * 100)}% and >${formatValue(row.abs, row.unit)}`;
}

const STATUS = {
  regressed: "REGRESSED",
  improved: "improved",
  ok: "ok",
  new: "new",
  missing: "missing",
};

function tableRows(rows, baseLabel) {
  return [
    ["metric", baseLabel, "head", "spread (MAD)", "change", "threshold", "status"],
    ...rows.map(row => [
      coarseNote(row.name) ? `${row.name} *` : row.name,
      formatValue(row.base, row.unit),
      formatValue(row.head, row.unit),
      row.spread === null || row.spread === undefined ? "-" : `±${formatValue(row.spread, row.unit)}`,
      formatDelta(row),
      formatThreshold(row),
      STATUS[row.status] ?? row.status,
    ]),
  ];
}

function aligned(table) {
  const widths = table[0].map((_, column) => Math.max(...table.map(row => row[column].length)));
  return table
    .map(row =>
      row
        .map((cell, column) => cell.padEnd(widths[column]))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

function footnotes(rows) {
  const notes = [...new Set(rows.map(row => coarseNote(row.name)).filter(Boolean))];
  return notes.map(note => `* coarse: ${note}.`);
}

export function formatTable(rows, {baseLabel = "base"} = {}) {
  return [aligned(tableRows(rows, baseLabel)), ...footnotes(rows)].join("\n");
}

export function formatSummary(metrics) {
  const table = aligned([
    ["metric", "median", "MAD", "min", "max", "n"],
    ...Object.keys(metrics)
      .sort(byMetric)
      .map(name => {
        const {unit, median: center, mad, min, max, n} = metrics[name];
        const label = coarseNote(name) ? `${name} *` : name;
        return [label, ...[center, n >= 2 ? mad : null, min, max].map(value => formatValue(value, unit)), String(n)];
      }),
  ]);
  return [table, ...footnotes(Object.keys(metrics).map(name => ({name})))].join("\n");
}

export function formatMarkdown(rows, {baseLabel = "base"} = {}) {
  const [header, ...body] = tableRows(rows, baseLabel);
  const line = cells => `| ${cells.join(" | ")} |`;
  const notes = footnotes(rows);
  return [line(header), line(header.map(() => "---")), ...body.map(line), ...(notes.length ? ["", ...notes] : [])].join(
    "\n",
  );
}

/** Why a run has no comparison, for the step summary. */
export function noComparisonText({env, reference}) {
  return [
    `No comparison: the reference (${shortCommit(reference?.commit)}) could not be measured, while ${shortCommit(env.commit)} could. This says nothing about the speed of ${shortCommit(env.commit)}.`,
    "",
    `Error: ${reference?.error ?? "no reference was given"}`,
    "",
    "If this happens every night, the reference no longer runs with today's benchmark, or its commit can't be fetched. Move it to a newer commit in `tests/perf/reference.json`; see `.agents/skills/measure-performance/SKILL.md`.",
  ].join("\n");
}

export const MISSING_NIGHTS = 3;

/**
 * How many nights in a row, up to the last entry, couldn't measure the reference that the last entry names. A run with
 * a comparison and one with another reference end the row. Runs started by hand don't count as nights, a night that was
 * run again counts once, and one that failed before it was recorded isn't in the history, so it changes nothing.
 */
export function missingNights(entries) {
  const commit = entries.at(-1)?.reference?.commit;
  const start = entries.findLastIndex(({reference}) => !reference?.error || reference.commit !== commit);
  const nights = entries.slice(start + 1).filter(entry => entry.event === "schedule");
  return new Set(nights.map(entry => entry.date.slice(0, 10))).size;
}

/** What to do about a reference that stayed unmeasured for `nights` nights, in one line. */
export function missingReferenceText({reference}, nights) {
  return `The reference ${shortCommit(reference.commit)} could not be measured for ${nights} nights in a row, so regressions go unnoticed. Last error: ${reference.error}. What to do: in a PR, set "commit" in tests/perf/reference.json to a newer commit on main that the benchmark can measure, and try it by running this workflow on the PR's branch. See "The reference" in .agents/skills/measure-performance/SKILL.md. This run fails every night until the reference is measured again.`;
}

export function regressionIssueBody({result, comparison, runUrl}) {
  const {env, reference} = result;
  return [
    "The nightly benchmark found metrics that are worse than the reference commit, measured in the same run on the same machine, by more than their thresholds.",
    "",
    `- Commit: ${env.commit ?? "unknown"}`,
    `- Reference: ${reference.commit ?? "unknown"}`,
    `- Run: ${runUrl ?? "local"}`,
    `- ${env.firefox}, ${env.os}, ${env.cpus} CPUs (${env.cpuModel ?? "unknown CPU"})`,
    "",
    "## Regressed",
    "",
    formatMarkdown(comparison.regressions, {baseLabel: "reference"}),
    "",
    "<details><summary>Every metric</summary>",
    "",
    formatMarkdown(comparison.rows, {baseLabel: "reference"}),
    "",
    "</details>",
    "",
    "While this issue is open, `.github/workflows/perf.yml` adds the table of a later night as a comment when another metric regresses or one gets clearly worse, and closes the issue after a few clean nights in a row once every metric that regressed is back near the reference.",
    "",
    "To accept the regression instead, move the reference in `tests/perf/reference.json` to a commit that has it, and close this issue in that PR. Closing it alone doesn't accept anything: the next night that regresses opens a new one. See `.agents/skills/measure-performance/SKILL.md` to reproduce.",
  ].join("\n");
}
