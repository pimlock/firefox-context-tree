#!/usr/bin/env node
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {arch, cpus, platform, release, totalmem, type} from "node:os";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import {baseline} from "../e2e/baseline.mjs";
import {refuseOnMac} from "../e2e/guard.mjs";
import {
  CLEAN_RUNS,
  MISSING_NIGHTS,
  SCHEMA,
  WORKLOAD_VERSION,
  appendHistory,
  closeCheck,
  compareMetrics,
  compareWithReference,
  envDifferences,
  formatMarkdown,
  formatSummary,
  formatTable,
  missingNights,
  missingReferenceText,
  noComparisonText,
  parseHistory,
  regressionIssueBody,
  regressionNews,
  summarize,
} from "./analysis.mjs";

const USAGE = `Usage:
  node tests/perf/bench.mjs run [--sizes 100,400,1000] [--repeats 5] [--extension DIR] [--out FILE]
                                [--reference DIR [--reference-commit SHA]]
  node tests/perf/bench.mjs reference --out DIR
  node tests/perf/bench.mjs compare RESULT.json [--fail-on-regression] [--markdown FILE] [--issue FILE] [--run-url URL]
  node tests/perf/bench.mjs compare BASE.json HEAD.json [--fail-on-regression] [--markdown FILE]
  node tests/perf/bench.mjs append history.jsonl RESULT.json
  node tests/perf/bench.mjs news history.jsonl --since TIME [--clean-runs 3]
  node tests/perf/bench.mjs streak history.jsonl --since TIME [--state-reason REASON] [--clean-runs 3]
                                   [--markdown FILE]
  node tests/perf/bench.mjs missing history.jsonl [--missing-nights 3]

run       only on Linux, as in CI; elsewhere use node tests/e2e/vm.mjs bench, which takes the same options.
          Launches a fresh headless Firefox per size (tests/e2e harness), runs every workload, writes one JSON result
          (default tests/e2e/artifacts/perf/result-<time>.json) and prints its path. --reference measures a second
          extension/ folder in the same run, in turns with the first, so it takes a bit more than twice as long. When
          the reference fails or is missing, the result has its error in place of its metrics.
reference extracts extension/ of the commit in tests/perf/reference.json into DIR, fetching the commit if needed.
compare   prints a per-metric table with thresholds, of a result with the reference in it, or of two results. Exits 1
          on a regression only with --fail-on-regression. Without a measured reference it prints a line that starts
          with "No comparison:". --issue writes the text of a new issue, or of a comment on the open one, when
          something regressed.
append    appends RESULT.json to a JSON Lines history file as one line, with whether it was compared with its reference
          and which metrics regressed, and the event that started the run on GitHub.
news      prints the metrics of the last run in the history that regressed and that the perf issue opened at --since
          (ISO time) doesn't show yet, one per line. A regression that just persists isn't news.
streak    prints clean=true when the perf issue opened at --since can close: the last --clean-runs compared runs in the
          history regressed nothing, and each metric that regressed since the issue opened is back near the reference in
          each of them; else clean=false. A reason= line says why. An issue the nightly didn't open (no regression
          recorded just before --since), one with a --state-reason (a reopened issue), and one from before the reference
          or the workload changed is never clean. --markdown writes those metrics' comparison for the latest run.
missing   prints what to do when the last --missing-nights nights in the history couldn't measure the reference; else
          nothing.`;

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {
    sizes: {type: "string", default: "100,400,1000"},
    repeats: {type: "string", default: "5"},
    extension: {type: "string"},
    out: {type: "string"},
    reference: {type: "string"},
    "reference-commit": {type: "string"},
    "clean-runs": {type: "string", default: String(CLEAN_RUNS)},
    "missing-nights": {type: "string", default: String(MISSING_NIGHTS)},
    since: {type: "string"},
    "state-reason": {type: "string"},
    "fail-on-regression": {type: "boolean", default: false},
    markdown: {type: "string"},
    issue: {type: "string"},
    "run-url": {type: "string"},
    help: {type: "boolean", short: "h", default: false},
  },
});

const REFERENCE_FILE = join(dirname(fileURLToPath(import.meta.url)), "reference.json");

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
  const {checkRunOptions, planSessions, runSessions, runWorkloads} = await import("./workloads.mjs");
  checkRunOptions(sizes, repeats);
  if (values.extension) process.env.CT_EXTENSION_DIR = resolve(values.extension);
  const {EXTENSION_DIR, REPO_ROOT, firefoxVersion, launch} = await import("../e2e/firefox.mjs");
  const reference = values.reference && {
    commit: values["reference-commit"] ?? null,
    extension: resolve(values.reference),
  };
  const samples = {head: {}, reference: {}};
  const started = Date.now();
  let firefox;
  const measure = async ({size, side, repeats: rounds}) => {
    const record = (name, unit, value) => {
      samples[side][name] ??= {unit, values: []};
      samples[side][name].values.push(value);
    };
    if (reference) console.error(`${side}, size ${size}, ${rounds} repeats`);
    const session = await launch({
      recordErrors: false,
      extension: side === "reference" ? reference.extension : EXTENSION_DIR,
    });
    firefox ??= firefoxVersion(session.executablePath);
    try {
      await runWorkloads(session, {size, repeats: rounds, record, log: line => console.error(line)});
    } finally {
      await session.close();
    }
    console.error(`size ${size} done after ${Math.round((Date.now() - started) / 1000)} s`);
  };
  const missing = reference && !existsSync(join(reference.extension, "manifest.json"));
  const referenceError = await runSessions(planSessions(sizes, repeats, Boolean(reference)), measure, {
    error: missing ? `no extension in ${values.reference}; its commit could not be fetched` : null,
  });
  const summaries = side =>
    Object.fromEntries(
      Object.entries(samples[side]).map(([name, {unit, values: list}]) => [name, summarize(list, unit)]),
    );
  const result = {
    schema: SCHEMA,
    env: environment(EXTENSION_DIR, firefox),
    config: {sizes, repeats, seconds: Math.round((Date.now() - started) / 1000)},
    metrics: summaries("head"),
    ...(reference && {
      reference: {
        commit: reference.commit,
        ...(referenceError ? {error: referenceError} : {metrics: summaries("reference")}),
      },
    }),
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

/** The pinned reference's extension/, in `<out>/extension`. */
function reference() {
  const {commit} = readJson(REFERENCE_FILE);
  const root = dirname(dirname(dirname(REFERENCE_FILE)));
  if (git(root, "cat-file", "-e", `${commit}^{commit}`) === null) {
    execFileSync("git", ["-C", root, "fetch", "--quiet", "--depth", "1", "origin", commit], {stdio: "inherit"});
  }
  baseline(root, commit, values.out);
  return 0;
}

function compare() {
  const [first, second] = positionals.slice(1);
  if (!first) throw new Error("compare needs a result file");
  let rows;
  let baseLabel = "base";
  let issue = null;
  if (second) {
    const [base, head] = [readJson(first), readJson(second)];
    const differences = envDifferences(base, head);
    if (differences.length) {
      console.log("WARNING: these results come from different setups, so their numbers may not be comparable:");
      for (const line of differences) console.log(`  ${line}`);
    }
    rows = compareMetrics(base.metrics, head.metrics);
  } else {
    const result = readJson(first);
    if (!result.reference) throw new Error("compare needs a second result file, or one measured with --reference");
    const comparison = compareWithReference(result);
    if (!comparison.compared) {
      const text = noComparisonText(result);
      console.log(text);
      if (values.markdown) writeFileSync(values.markdown, `${text}\n`);
      if (values.issue) rmSync(values.issue, {force: true});
      return 0;
    }
    rows = comparison.rows;
    baseLabel = "reference";
    if (comparison.regressions.length) issue = regressionIssueBody({result, comparison, runUrl: values["run-url"]});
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
  writeFileSync(historyPath, appendHistory(text, readJson(resultPath), process.env.GITHUB_EVENT_NAME));
  return 0;
}

function readHistory(command) {
  const [historyPath] = positionals.slice(1);
  if (!historyPath) throw new Error(`${command} needs a history file`);
  return parseHistory(existsSync(historyPath) ? readFileSync(historyPath, "utf8") : "").entries;
}

function news() {
  const options = {since: values.since, runs: plain("clean-runs", values["clean-runs"])};
  for (const name of regressionNews(readHistory("news"), options)) console.log(name);
  return 0;
}

function missing() {
  const entries = readHistory("missing");
  const nights = missingNights(entries);
  if (nights && nights >= plain("missing-nights", values["missing-nights"])) {
    console.log(missingReferenceText(entries.at(-1), nights));
  }
  return 0;
}

function streak() {
  const check = closeCheck(readHistory("streak"), {
    since: values.since,
    stateReason: values["state-reason"],
    runs: plain("clean-runs", values["clean-runs"]),
  });
  if (values.markdown && check.rows) {
    writeFileSync(values.markdown, `${formatMarkdown(check.rows, {baseLabel: "reference"})}\n`);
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
  if (command === "reference") return reference();
  if (command === "compare") return compare();
  if (command === "append") return append();
  if (command === "news") return news();
  if (command === "streak") return streak();
  if (command === "missing") return missing();
  console.log(USAGE);
  return 2;
}

process.exitCode = await main().catch(error => {
  console.error(error.stack ?? error.message);
  return 1;
});
