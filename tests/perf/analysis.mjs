export const SCHEMA = 1;

// Bump when a workload changes what it measures (sizes, steps, synthetic data), so the history starts a new baseline
// instead of reporting the change as a regression. 2: the extension also connects to its native host on Linux.
export const WORKLOAD_VERSION = 2;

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
 * One history line. `compared` says whether the run had at least `minRuns` comparable runs before it, and `regressed`
 * lists the metrics that regressed against them, so later runs can tell a clean streak from the history alone.
 */
export function historyEntry(result, detection) {
  const metrics = Object.fromEntries(
    Object.entries(result.metrics).map(([name, {unit, n, median: center, min, max, mad}]) => [
      name,
      {unit, n, median: center, min, max, mad},
    ]),
  );
  return {
    schema: result.schema,
    date: result.env.date,
    commit: result.env.commit,
    env: result.env,
    compared: detection.compared,
    regressed: detection.regressions.map(row => row.name),
    metrics,
  };
}

/** Appends `result`, judged against the runs already in `text`, as one line. */
export function appendHistory(text, result, options = {}) {
  const prefix = text && !text.endsWith("\n") ? `${text}\n` : (text ?? "");
  const detection = detectRegressions(parseHistory(text).entries, result, options);
  return `${prefix}${JSON.stringify(historyEntry(result, detection))}\n`;
}

/**
 * Whether the last `runs` runs comparable with `env` were each compared with enough history and regressed nothing.
 * Runs on other machines are ignored. A run that failed or was skipped never reached the history, so it neither
 * counts nor breaks the streak.
 */
export function cleanStreak(entries, env, runs = CLEAN_RUNS) {
  const recent = entries.filter(entry => comparable(entry, env)).slice(-runs);
  const clean = recent.filter(
    entry => entry.compared === true && Array.isArray(entry.regressed) && !entry.regressed.length,
  );
  return {clean: recent.length === runs && clean.length === runs, runs: recent.length, cleanRuns: clean.length};
}

/**
 * Whether the perf issue opened at `since` can close. Each kind of runner (and workload version) that recorded a
 * regression since the issue opened is judged on its own runs: its last `runs` runs must be a clean streak, and every
 * metric that regressed on it since then must be within thresholds, in each of those runs, of its baseline from before
 * its first regression there. The rolling baseline absorbs a regression that persists, so neither a streak nor a later
 * regression's baseline can show it is gone. A kind that no longer runs never shows it, so a person closes the issue.
 *
 * The workflow opens the issue in the run that records the regression, after recording it, so the last entry dated at
 * or before `since` is that regression. When it isn't, the issue was opened by hand (or its run wasn't recorded), and
 * a person decides. So do they for a reopened issue (any `stateReason`, such as REOPENED), whose `since` still points
 * at the regression it was closed for.
 */
export function closeCheck(
  entries,
  {since, stateReason, runs = CLEAN_RUNS, window = 7, minRuns = 3, thresholds = THRESHOLDS} = {},
) {
  const opened = Date.parse(since);
  if (Number.isNaN(opened)) throw new Error(`closeCheck needs since, the time the issue opened, got ${since}`);
  if (stateReason) {
    return {close: false, reason: `The issue was reopened (${stateReason}), so a person closes it.`};
  }
  const regressions = entries.flatMap((entry, index) =>
    Array.isArray(entry.regressed) && entry.regressed.length ? [{entry, index}] : [],
  );
  const opener = entries.findLastIndex(entry => Date.parse(entry.date) <= opened);
  const first = regressions.findIndex(({index}) => index === opener);
  if (first < 0) {
    return {
      close: false,
      reason:
        "The issue wasn't opened by a recorded regression (it was opened by hand, or that run wasn't recorded), so a person closes it.",
    };
  }
  const involved = regressions.slice(first);
  const kinds = [];
  for (const {entry} of involved) if (!kinds.some(env => comparable(entry, env))) kinds.push(entry.env);
  const waiting = kinds.filter(env => !cleanStreak(entries, env, runs).clean);
  if (waiting.length) {
    return {
      close: false,
      reason: `Not yet ${runs} clean runs in a row on: ${waiting.map(runnerLabel).join("; ")}. A kind of runner that no longer runs (an old workload version, a runner type GitHub stopped handing out) never gets them, so then close the issue by hand.`,
    };
  }
  const options = {window, minRuns, thresholds};
  const named = (row, env) => (kinds.length > 1 ? {...row, name: `${row.name} on ${runnerLabel(env)}`} : row);
  const still = [];
  const rows = [];
  for (const env of kinds) {
    const firstRegression = new Map();
    for (const {entry, index} of involved) {
      if (!comparable(entry, env)) continue;
      for (const name of entry.regressed) if (!firstRegression.has(name)) firstRegression.set(name, index);
    }
    const recent = entries.filter(entry => comparable(entry, env)).slice(-runs);
    for (const name of [...firstRegression.keys()].sort(byMetric)) {
      const before = entries.slice(0, firstRegression.get(name));
      const checked = recent.map(run => detectRegressions(before, run, options).rows.find(row => row.name === name));
      if (checked.some(row => row?.status !== "ok" && row?.status !== "improved")) {
        still.push(named({name}, env).name);
      }
      if (checked.at(-1)) rows.push(named(checked.at(-1), env));
    }
  }
  if (still.length) {
    return {
      close: false,
      reason: `Not back within thresholds of the baseline from before each one regressed, in each of the last ${runs} runs: ${still.join("; ")}.`,
      rows,
    };
  }
  return {
    close: true,
    reason: `Back within thresholds of the baseline from before each one regressed, in each of the last ${runs} runs: ${rows.map(row => row.name).join("; ")}.`,
    rows,
  };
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

function runnerLabel(env) {
  return `${env.cpuModel ?? "unknown CPU"}, ${env.cpus} CPUs, ${env.platform} ${env.arch}, workload ${env.workload}`;
}

/** Runs comparable with this environment: same OS, CPU architecture, CPU count, CPU model and workload version. */
export function comparable(entry, env) {
  return ["platform", "arch", "cpus", "cpuModel", "workload"].every(key => entry.env?.[key] === env?.[key]);
}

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

/** Per metric, the median of the last `window` comparable runs' medians. */
export function historyBaseline(entries, env, {window = 7} = {}) {
  const recent = entries.filter(entry => comparable(entry, env)).slice(-window);
  const values = {};
  for (const entry of recent) {
    for (const [name, metric] of Object.entries(entry.metrics)) {
      values[name] ??= {unit: metric.unit, medians: []};
      values[name].medians.push(metric.median);
    }
  }
  const metrics = Object.fromEntries(
    Object.entries(values).map(([name, {unit, medians}]) => [name, {unit, median: median(medians), n: medians.length}]),
  );
  return {runs: recent, metrics};
}

/**
 * Compares a result with the recent history. A metric can only regress once it has at least `minRuns` comparable runs
 * behind it, so a fresh history or a new metric reports instead of alarming.
 */
export function detectRegressions(entries, result, {window = 7, minRuns = 3, thresholds = THRESHOLDS} = {}) {
  const baseline = historyBaseline(entries, result.env, {window});
  const rows = compareMetrics(baseline.metrics, result.metrics, thresholds).map(row => {
    const runs = baseline.metrics[row.name]?.n ?? 0;
    if (row.status === "regressed" || row.status === "improved") {
      return runs >= minRuns ? {...row, runs} : {...row, runs, status: "too-few-runs"};
    }
    return {...row, runs};
  });
  const firefoxChanged = baseline.runs.some(entry => entry.env.firefox !== result.env.firefox);
  return {
    rows,
    regressions: rows.filter(row => row.status === "regressed"),
    runs: baseline.runs.length,
    compared: baseline.runs.length >= minRuns,
    firefoxChanged,
  };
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
  "too-few-runs": "too few runs",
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

export function regressionIssueBody({result, detection, runUrl}) {
  const {env} = result;
  const lines = [
    "The nightly benchmark found metrics that are worse than the median of the recent nightly runs by more than their thresholds.",
    "",
    `- Commit: ${env.commit ?? "unknown"}`,
    `- Run: ${runUrl ?? "local"}`,
    `- ${env.firefox}, ${env.os}, ${env.cpus} CPUs (${env.cpuModel ?? "unknown CPU"})`,
    `- Compared with ${detection.runs} earlier comparable runs`,
  ];
  if (detection.firefoxChanged) {
    lines.push("- Firefox changed within that history, so a shift in every metric may come from Firefox.");
  }
  lines.push(
    "",
    "## Regressed",
    "",
    formatMarkdown(detection.regressions, {baseLabel: "recent median"}),
    "",
    "<details><summary>Every metric</summary>",
    "",
    formatMarkdown(detection.rows, {baseLabel: "recent median"}),
    "",
    "</details>",
    "",
    "While this issue is open, `.github/workflows/perf.yml` adds the table of each later night that regresses as a comment, and closes the issue after a few clean recorded nights once every metric that regressed since it opened is back near its earlier level. Close it by hand if the regression is accepted. See `.agents/skills/measure-performance/SKILL.md` to reproduce.",
  );
  return lines.join("\n");
}
