#!/usr/bin/env node
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {arch, cpus, platform, release, totalmem, type} from "node:os";
import {dirname, join, resolve} from "node:path";
import {parseArgs} from "node:util";
import {refuseOnMac} from "../e2e/guard.mjs";
import {
  CLEAN_RUNS,
  SCHEMA,
  WORKLOAD_VERSION,
  appendHistory,
  closeCheck,
  compareMetrics,
  detectRegressions,
  envDifferences,
  formatMarkdown,
  formatSummary,
  formatTable,
  parseHistory,
  regressionIssueBody,
  summarize,
} from "./analysis.mjs";

const USAGE = `Usage:
  node tests/perf/bench.mjs run [--sizes 100,400,1000] [--repeats 5] [--extension DIR] [--out FILE]
  node tests/perf/bench.mjs compare BASE.json HEAD.json [--fail-on-regression] [--markdown FILE]
  node tests/perf/bench.mjs compare HEAD.json --history history.jsonl [--window 7] [--min-runs 3]
                                    [--fail-on-regression] [--markdown FILE] [--issue FILE]
  node tests/perf/bench.mjs append history.jsonl RESULT.json [--window 7] [--min-runs 3]
  node tests/perf/bench.mjs streak history.jsonl --since TIME [--state-reason REASON] [--clean-runs 3]
                                   [--markdown FILE]

run       only on Linux, as in CI; elsewhere use node tests/e2e/vm.mjs bench, which takes the same options.
          Launches a fresh headless Firefox per size (tests/e2e harness), runs every workload, writes one JSON result
          (default tests/e2e/artifacts/perf/result-<time>.json) and prints its path.
compare   prints a per-metric table with thresholds. Exits 1 on a regression only with --fail-on-regression.
          Against --history, the baseline is the median of the last --window comparable runs; a metric needs
          --min-runs of them before it can regress. --issue writes the text of a new issue, or of a
          comment on the open one, when something regressed.
append    appends RESULT.json to a JSON Lines history file as one line, with whether it could be compared with
          the runs before it and which metrics regressed.
streak    prints clean=true when the perf issue opened at --since (ISO time) can close: on each kind of machine
          that recorded a regression since the issue opened, the last --clean-runs runs in the history were each
          compared and regressed nothing, and each metric that regressed there is within thresholds of its
          baseline from before it first regressed, in each of them; else clean=false. A reason= line says why.
          An issue the nightly didn't open (no regression recorded just before --since) or one with a
          --state-reason (a reopened issue) is never clean. --markdown writes those metrics' comparison for the
          latest run.`;

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {
    sizes: {type: "string", default: "100,400,1000"},
    repeats: {type: "string", default: "5"},
    extension: {type: "string"},
    out: {type: "string"},
    history: {type: "string"},
    window: {type: "string", default: "7"},
    "min-runs": {type: "string", default: "3"},
    "clean-runs": {type: "string", default: String(CLEAN_RUNS)},
    since: {type: "string"},
    "state-reason": {type: "string"},
    "fail-on-regression": {type: "boolean", default: false},
    markdown: {type: "string"},
    issue: {type: "string"},
    "run-url": {type: "string"},
    help: {type: "boolean", short: "h", default: false},
  },
});

const readJson = path => JSON.parse(readFileSync(path, "utf8"));

function git(cwd, ...args) {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]}).trim();
  } catch {
    return null;
  }
}

function environment(extensionDir, firefox) {
  const repo = git(extensionDir, "rev-parse", "--show-toplevel");
  const dirty = repo ? git(repo, "status", "--porcelain", "--", "extension") !== "" : null;
  const ci = process.env.GITHUB_ACTIONS === "true";
  return {
    date: new Date().toISOString(),
    commit: (ci && process.env.GITHUB_SHA) || (repo ? git(repo, "rev-parse", "HEAD") : null),
    dirty,
    extension: extensionDir,
    firefox,
    workload: WORKLOAD_VERSION,
    node: process.version,
    os: `${type()} ${release()}`,
    platform: platform(),
    arch: arch(),
    cpus: cpus().length,
    cpuModel: cpus()[0]?.model ?? null,
    memoryBytes: totalmem(),
    runner: ci
      ? `github-actions ${process.env.RUNNER_OS ?? ""} ${process.env.ImageOS ?? ""} ${process.env.ImageVersion ?? ""}`.trim()
      : "local",
  };
}

function plain(option, text) {
  if (!/^\d+$/.test(text.trim())) throw new Error(`--${option} takes plain digits, got "${text}"`);
  return Number(text);
}

async function run() {
  refuseOnMac("node tests/e2e/vm.mjs bench [--sizes …] [--repeats …] [--extension …] [--out …]");
  const sizes = values.sizes.split(",").map(size => plain("sizes", size));
  const repeats = plain("repeats", values.repeats);
  const {checkRunOptions, runWorkloads} = await import("./workloads.mjs");
  checkRunOptions(sizes, repeats);
  if (values.extension) process.env.CT_EXTENSION_DIR = resolve(values.extension);
  const {EXTENSION_DIR, REPO_ROOT, firefoxVersion, launch} = await import("../e2e/firefox.mjs");
  const samples = {};
  const record = (name, unit, value) => {
    samples[name] ??= {unit, values: []};
    samples[name].values.push(value);
  };
  const started = Date.now();
  let firefox;
  for (const size of sizes) {
    const session = await launch({recordErrors: false});
    firefox ??= firefoxVersion(session.executablePath);
    try {
      await runWorkloads(session, {size, repeats, record, log: line => console.error(line)});
    } finally {
      await session.close();
    }
    console.error(`size ${size} done after ${Math.round((Date.now() - started) / 1000)} s`);
  }
  const result = {
    schema: SCHEMA,
    env: environment(EXTENSION_DIR, firefox),
    config: {sizes, repeats, seconds: Math.round((Date.now() - started) / 1000)},
    metrics: Object.fromEntries(
      Object.entries(samples).map(([name, {unit, values: list}]) => [name, summarize(list, unit)]),
    ),
  };
  const out = resolve(
    values.out ?? join(REPO_ROOT, "tests/e2e/artifacts/perf", `result-${result.env.date.replace(/[:.]/g, "-")}.json`),
  );
  mkdirSync(dirname(out), {recursive: true});
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(formatSummary(result.metrics));
  console.log(out);
  return 0;
}

function compare() {
  const [first, second] = positionals.slice(1);
  if (!first) throw new Error("compare needs a result file");
  let rows;
  let baseLabel;
  let issue = null;
  if (values.history) {
    const head = readJson(first);
    const text = existsSync(values.history) ? readFileSync(values.history, "utf8") : "";
    const {entries, skipped} = parseHistory(text);
    const detection = detectRegressions(entries, head, {
      window: Number(values.window),
      minRuns: Number(values["min-runs"]),
    });
    rows = detection.rows;
    baseLabel = "recent median";
    console.log(
      `Compared with ${detection.runs} comparable runs from ${values.history}${skipped ? ` (${skipped} unreadable lines skipped)` : ""}.`,
    );
    if (detection.firefoxChanged) console.log("Firefox changed within that history.");
    if (detection.regressions.length) {
      issue = regressionIssueBody({result: head, detection, runUrl: values["run-url"]});
    }
  } else {
    if (!second) throw new Error("compare needs two result files, or one and --history");
    const [base, head] = [readJson(first), readJson(second)];
    const differences = envDifferences(base, head);
    if (differences.length) {
      console.log("WARNING: these results come from different setups, so their numbers may not be comparable:");
      for (const line of differences) console.log(`  ${line}`);
    }
    rows = compareMetrics(base.metrics, head.metrics);
    baseLabel = "base";
  }
  console.log(formatTable(rows, {baseLabel}));
  if (values.markdown) writeFileSync(values.markdown, `${formatMarkdown(rows, {baseLabel})}\n`);
  if (values.issue && issue) writeFileSync(values.issue, `${issue}\n`);
  if (values.issue && !issue) rmSync(values.issue, {force: true});
  const regressed = rows.filter(row => row.status === "regressed");
  console.log(regressed.length ? `${regressed.length} metric(s) regressed.` : "No metric regressed.");
  return regressed.length && values["fail-on-regression"] ? 1 : 0;
}

function append() {
  const [historyPath, resultPath] = positionals.slice(1);
  if (!historyPath || !resultPath) throw new Error("append needs a history file and a result file");
  const text = existsSync(historyPath) ? readFileSync(historyPath, "utf8") : "";
  const options = {window: Number(values.window), minRuns: Number(values["min-runs"])};
  writeFileSync(historyPath, appendHistory(text, readJson(resultPath), options));
  return 0;
}

function streak() {
  const [historyPath] = positionals.slice(1);
  if (!historyPath) throw new Error("streak needs a history file");
  const {entries} = parseHistory(existsSync(historyPath) ? readFileSync(historyPath, "utf8") : "");
  const check = closeCheck(entries, {
    since: values.since,
    stateReason: values["state-reason"],
    runs: plain("clean-runs", values["clean-runs"]),
    window: plain("window", values.window),
    minRuns: plain("min-runs", values["min-runs"]),
  });
  if (values.markdown && check.rows) {
    writeFileSync(values.markdown, `${formatMarkdown(check.rows, {baseLabel: "before it regressed"})}\n`);
  }
  console.log(`clean=${check.close}`);
  console.log(`reason=${check.reason}`);
  return 0;
}

async function main() {
  const [command] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return command ? 0 : 2;
  }
  if (command === "run") return run();
  if (command === "compare") return compare();
  if (command === "append") return append();
  if (command === "streak") return streak();
  console.log(USAGE);
  return 2;
}

process.exitCode = await main().catch(error => {
  console.error(error.stack ?? error.message);
  return 1;
});
