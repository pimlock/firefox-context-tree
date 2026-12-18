"use strict";

const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const {mkdtempSync, rmSync, writeFileSync} = require("node:fs");
const {tmpdir} = require("node:os");
const {join} = require("node:path");
const {test} = require("node:test");

const load = () => import("./perf/analysis.mjs");
const loadWorkloads = () => import("./perf/workloads.mjs");

const ENV = {
  platform: "linux",
  arch: "x64",
  cpus: 4,
  cpuModel: "AMD EPYC 7763 64-Core Processor",
  workload: 1,
  firefox: "Mozilla Firefox 163.0b2",
  os: "Linux 6",
  commit: "abc",
};

function result(medians, env = ENV) {
  return {
    schema: 1,
    env: {date: "2026-12-13T03:00:00.000Z", ...env},
    metrics: Object.fromEntries(
      Object.entries(medians).map(([name, median]) => [
        name,
        {
          unit: name.startsWith("memory") ? "bytes" : "ms",
          n: 5,
          median,
          min: median,
          max: median,
          mad: 1,
          samples: [median],
        },
      ]),
    ),
  };
}

test("a summary reports the median and spread of the samples", async () => {
  const {summarize} = await load();
  assert.deepEqual(summarize([30, 10, 20, 100], "ms"), {
    unit: "ms",
    n: 4,
    median: 25,
    min: 10,
    max: 100,
    mad: 10,
    samples: [30, 10, 20, 100],
  });
  assert.equal(summarize([5, 1, 3], "ms").median, 3);
});

test("a metric regresses only past both its relative and its absolute threshold", async () => {
  const {judge, thresholdFor} = await load();
  const {pct, abs} = thresholdFor("open.tabs.queue@400");
  assert.ok(pct > 0 && abs > 0);
  assert.equal(judge("open.tabs.queue@400", 1000, 1000 * (1 + pct) + abs + 1).status, "regressed");
  assert.equal(judge("open.tabs.queue@400", 1000, 1000 * (1 + pct) - 1).status, "ok", "under the relative threshold");
  assert.equal(
    judge("open.tabs.queue@400", 1, 1 + abs - 0.5).status,
    "ok",
    "a big relative change under the absolute floor",
  );
  assert.equal(judge("open.tabs.queue@400", 1000, 1000 / (2 + pct) - abs).status, "improved");
});

test("each metric family has its own threshold, with a default for the rest", async () => {
  const {thresholdFor} = await load();
  assert.notDeepEqual(thresholdFor("memory.background@400"), thresholdFor("sidebar.render@400"));
  assert.notDeepEqual(thresholdFor("storage.local@400"), thresholdFor("memory.background@400"));
  assert.deepEqual(thresholdFor("some.future.metric@1"), thresholdFor("branch.undo@100"));
});

test("comparing two results lists every metric, new and missing ones too", async () => {
  const {compareMetrics} = await load();
  const rows = compareMetrics(
    result({"tree.get@1000": 10, "sidebar.render@100": 100, "gone@100": 5}).metrics,
    result({"tree.get@1000": 100, "sidebar.render@100": 101, "sidebar.render@1000": 900}).metrics,
  );
  assert.deepEqual(
    rows.map(row => [row.name, row.status]),
    [
      ["gone@100", "missing"],
      ["sidebar.render@100", "ok"],
      ["sidebar.render@1000", "new"],
      ["tree.get@1000", "regressed"],
    ],
  );
});

test("the compare table shows values, change, threshold and status", async () => {
  const {compareMetrics, formatTable, formatMarkdown} = await load();
  const rows = compareMetrics(
    result({"tree.get@1000": 10, "memory.background@1000": 4 * 1024 * 1024}).metrics,
    result({"tree.get@1000": 100, "memory.background@1000": 4 * 1024 * 1024}).metrics,
  );
  const table = formatTable(rows);
  assert.match(table, /^metric\s+base\s+head/);
  assert.match(
    table,
    /tree\.get@1000\s+10\.0 ms\s+100 ms\s+±1\.0 ms\s+\+900% \(\+90\.0 ms\)\s+>50% and >5\.0 ms\s+REGRESSED/,
  );
  assert.match(table, /memory\.background@1000\s+4\.0 MB\s+4\.0 MB/);
  assert.match(formatMarkdown(rows), /^\| metric \| base \| head \|/);
});

test("history keeps one compact JSON line per run, without raw samples", async () => {
  const {appendHistory, parseHistory} = await load();
  let text = appendHistory("", result({"tree.get@100": 3}));
  text = appendHistory(text.trimEnd(), result({"tree.get@100": 4}));
  const lines = text.split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[2], "");
  const {entries, skipped} = parseHistory(`${text}not json\n\n`);
  assert.equal(skipped, 1);
  assert.deepEqual(
    entries.map(entry => entry.metrics["tree.get@100"].median),
    [3, 4],
  );
  assert.equal(entries[0].commit, "abc");
  assert.equal(entries[0].metrics["tree.get@100"].samples, undefined);
});

test("the history baseline is the median of the last runs on the same kind of machine", async () => {
  const {appendHistory, historyBaseline, parseHistory} = await load();
  let text = "";
  for (const value of [1000, 10, 20, 30, 40, 50, 60, 70]) text = appendHistory(text, result({"tree.get@100": value}));
  text = appendHistory(text, result({"tree.get@100": 9999}, {...ENV, platform: "darwin"}));
  const {entries} = parseHistory(text);
  const baseline = historyBaseline(entries, ENV, {window: 7});
  assert.equal(baseline.runs.length, 7);
  assert.deepEqual(baseline.metrics["tree.get@100"], {unit: "ms", median: 40, n: 7});
});

test("a night on a faster CPU model with the same CPU count is not part of the baseline", async () => {
  const {appendHistory, detectRegressions, parseHistory} = await load();
  const fast = {...ENV, cpuModel: "Intel(R) Xeon(R) 6975P-C"};
  let text = "";
  for (const value of [400, 410, 420]) text = appendHistory(text, result({"open.tabs.queue@400": value}));
  for (const value of [200, 205, 210]) text = appendHistory(text, result({"open.tabs.queue@400": value}, fast));
  const detection = detectRegressions(parseHistory(text).entries, result({"open.tabs.queue@400": 430}), {minRuns: 3});
  assert.equal(detection.runs, 3);
  assert.deepEqual(
    detection.rows.map(row => [row.name, row.base, row.status]),
    [["open.tabs.queue@400", 410, "ok"]],
  );
});

test("a regression against history needs enough earlier runs", async () => {
  const {appendHistory, detectRegressions, parseHistory} = await load();
  let text = "";
  const history = () => parseHistory(text).entries;
  text = appendHistory(text, result({"open.tabs.queue@400": 400}));
  text = appendHistory(text, result({"open.tabs.queue@400": 420}));
  let detection = detectRegressions(history(), result({"open.tabs.queue@400": 2000}), {minRuns: 3});
  assert.equal(detection.regressions.length, 0);
  assert.equal(detection.rows[0].status, "too-few-runs");

  text = appendHistory(text, result({"open.tabs.queue@400": 410}));
  detection = detectRegressions(history(), result({"open.tabs.queue@400": 2000}), {minRuns: 3});
  assert.deepEqual(
    detection.regressions.map(row => [row.name, row.base, row.head, row.runs]),
    [["open.tabs.queue@400", 410, 2000, 3]],
  );
  assert.equal(detection.firefoxChanged, false);

  detection = detectRegressions(history(), result({"open.tabs.queue@400": 430}), {minRuns: 3});
  assert.deepEqual(detection.regressions, []);
});

test("a regression notes when Firefox changed within the history", async () => {
  const {appendHistory, detectRegressions, parseHistory, regressionIssueBody} = await load();
  let text = "";
  for (const value of [400, 410, 420]) text = appendHistory(text, result({"open.tabs.queue@400": value}));
  const head = result({"open.tabs.queue@400": 2000}, {...ENV, firefox: "Mozilla Firefox 164.0b1"});
  const detection = detectRegressions(parseHistory(text).entries, head);
  assert.equal(detection.firefoxChanged, true);
  const body = regressionIssueBody({result: head, detection, runUrl: "https://example.invalid/run/1"});
  assert.match(body, /Firefox changed/);
  assert.match(body, /4 CPUs \(AMD EPYC 7763 64-Core Processor\)/);
  assert.match(body, /\| open\.tabs\.queue@400 \| 410 ms \| 2000 ms \|/);
  assert.match(body, /https:\/\/example\.invalid\/run\/1/);
});

function historyOf(values, env = ENV) {
  return import("./perf/analysis.mjs").then(({appendHistory}) => {
    let text = "";
    for (const value of values) text = appendHistory(text, result({"open.tabs.queue@400": value}, env));
    return text;
  });
}

test("each history line says whether the run was compared and what regressed", async () => {
  const {parseHistory} = await load();
  const {entries} = parseHistory(await historyOf([400, 410, 420, 2000, 415]));
  assert.deepEqual(
    entries.map(entry => [entry.compared, entry.regressed]),
    [
      [false, []],
      [false, []],
      [false, []],
      [true, ["open.tabs.queue@400"]],
      [true, []],
    ],
  );
});

test("a new workload version starts a fresh baseline", async () => {
  const {detectRegressions, parseHistory} = await load();
  const {entries} = parseHistory(await historyOf([400, 410, 420, 415, 405]));
  const changed = result({"open.tabs.queue@400": 2000}, {...ENV, workload: 2});
  const detection = detectRegressions(entries, changed);
  assert.equal(detection.runs, 0);
  assert.deepEqual(detection.regressions, []);
});

test("comparing two results names what differs in their setups", async () => {
  const {envDifferences} = await load();
  const a = {...result({}), config: {sizes: [100, 400], repeats: 5}};
  const b = {
    ...result({}, {...ENV, cpus: 8, firefox: "Mozilla Firefox 164.0b1"}),
    config: {sizes: [400], repeats: 5},
  };
  assert.deepEqual(envDifferences(a, a), []);
  assert.deepEqual(envDifferences(a, b), [
    "CPU count: 4 vs 8",
    "Firefox: Mozilla Firefox 163.0b2 vs Mozilla Firefox 164.0b1",
    "sizes: 100,400 vs 400",
  ]);
});

test("a single sample shows no spread, and coarse metrics are marked", async () => {
  const {compareMetrics, formatMarkdown, formatSummary, formatTable, summarize} = await load();
  const head = {
    "context.open@400": summarize([700], "ms"),
    "memory.extensionProcess@400": summarize([160 * 1024 * 1024], "bytes"),
    "tree.get@400": summarize([10, 12, 14], "ms"),
  };
  const rows = compareMetrics(head, head);
  assert.deepEqual(
    rows.map(row => row.spread),
    [null, null, 2],
  );
  const table = formatTable(rows);
  assert.match(table, /context\.open@400\s+700 ms\s+700 ms\s+-\s/);
  assert.match(table, /memory\.extensionProcess@400 \*/);
  assert.match(table, /\n\* coarse: the whole extension process/);
  assert.match(formatMarkdown(rows), /\| memory\.extensionProcess@400 \* \|[\s\S]*\n\n\* coarse:/);
  assert.match(formatSummary(head), /context\.open@400\s+700 ms\s+-\s+700 ms/);
});

test("run options are checked before Firefox starts", async () => {
  const {checkRunOptions} = await loadWorkloads();
  checkRunOptions([100, 400, 1000], 5);
  assert.throws(() => checkRunOptions([30], 5), /multiples of 20, got 30/);
  assert.throws(() => checkRunOptions([100, Number.NaN], 5), /multiples of 20/);
  assert.throws(() => checkRunOptions([], 5), /got none/);
  assert.throws(() => checkRunOptions([100], 0.5), /whole number of at least 1, got 0.5/);
  assert.throws(() => checkRunOptions([100], 0), /at least 1/);
});

test("three compared runs without a regression make a clean streak", async () => {
  const {cleanStreak, parseHistory} = await load();
  const streak = async values => cleanStreak(parseHistory(await historyOf(values)).entries, ENV, 3);
  assert.deepEqual(await streak([400, 410, 420, 415, 405, 410]), {clean: true, runs: 3, cleanRuns: 3});
  assert.equal((await streak([400, 410, 420, 2000, 405, 410])).clean, false, "a regression mid-streak");
  assert.equal((await streak([400, 410, 420, 405, 410])).clean, false, "only two compared runs");
  assert.equal((await streak([400, 410, 420])).clean, false, "no run had enough history to be compared");
  assert.equal(cleanStreak([], ENV, 3).clean, false);
});

test("runs on other machines neither count towards nor break a clean streak", async () => {
  const {appendHistory, cleanStreak, parseHistory} = await load();
  let text = await historyOf([400, 410, 420, 415, 405]);
  text = appendHistory(text, result({"open.tabs.queue@400": 9000}, {...ENV, platform: "darwin"}));
  let {entries} = parseHistory(text);
  assert.deepEqual(cleanStreak(entries, ENV, 3), {clean: false, runs: 3, cleanRuns: 2});
  text = appendHistory(text, result({"open.tabs.queue@400": 410}));
  ({entries} = parseHistory(text));
  assert.equal(entries.at(-1).regressed.length, 0, "the darwin run is not part of the baseline");
  assert.deepEqual(cleanStreak(entries, ENV, 3), {clean: true, runs: 3, cleanRuns: 3});
  assert.equal(cleanStreak(entries, {...ENV, platform: "darwin"}, 3).clean, false);
});

test("history lines written before the streak fields never count as clean", async () => {
  const {cleanStreak} = await load();
  const legacy = {env: ENV, metrics: {}};
  assert.equal(cleanStreak([legacy, legacy, legacy], ENV, 3).clean, false);
});

const X = "sidebar.render@400";
const Y = "palette.search@400";
const SMALL = {...ENV, cpus: 2};
const INTEL = {...ENV, cpuModel: "Intel(R) Xeon(R) 6975P-C"};

/**
 * The nightly workflow's issue handling, night by night: append the run, open an issue when it regressed and none is
 * open, otherwise check whether the open issue can close, anchored to when it was opened. A person can also close,
 * open or reopen the issue between nights.
 */
async function nightly() {
  const {appendHistory, closeCheck, parseHistory} = await load();
  let text = "";
  let day = 0;
  let issue = null;
  let closed = null;
  const at = (hour, minute) => new Date(Date.UTC(2027, 0, day, hour, minute)).toISOString().replace(".000Z", "Z");
  const close = () => {
    closed = issue;
    issue = null;
  };
  return {
    night(medians, env = ENV) {
      day += 1;
      const run = result(medians, {...env, date: at(3, 41)});
      text = appendHistory(text, run);
      const {entries} = parseHistory(text);
      const entry = entries.at(-1);
      let check = null;
      if (entry.regressed.length) {
        issue ??= {createdAt: at(4, 30), stateReason: ""};
      } else if (issue) {
        check = closeCheck(entries, {since: issue.createdAt, stateReason: issue.stateReason, runs: 3});
        if (check.close) close();
      }
      return {day, regressed: entry.regressed, check, open: issue !== null};
    },
    nights(count, medians, env = ENV) {
      return Array.from({length: count}, () => this.night(medians, env));
    },
    closeByHand() {
      close();
    },
    openByHand() {
      issue = {createdAt: at(12, 0), stateReason: ""};
    },
    reopen() {
      issue = {...closed, stateReason: "REOPENED"};
    },
  };
}

const closedOn = nights => nights.find(night => night.check?.close)?.day ?? null;

test("a regression that persists keeps its issue open, and its fix closes it after three clean nights", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100});
  const slow = sim.nights(14, {[X]: 150});
  assert.deepEqual(slow[0].regressed, [X]);
  assert.ok(
    slow.every(night => night.open),
    "the slow level becomes the rolling baseline, but the issue stays open",
  );
  assert.match(
    slow.at(-1).check.reason,
    /^Not back within thresholds of the baseline from before each one regressed, in each of the last 3 runs: sidebar\.render@400\.$/,
  );
  const fixed = sim.nights(3, {[X]: 100});
  assert.equal(closedOn(fixed), 24);
  assert.match(
    fixed[2].check.reason,
    /^Back within thresholds of the baseline from before each one regressed, in each of the last 3 runs: sidebar\.render@400\.$/,
  );
  assert.deepEqual(
    fixed[2].check.rows.map(row => [row.name, row.base, row.head, row.status]),
    [[X, 100, 100, "ok"]],
  );
});

test("a later regression in another metric does not move the first one's baseline (shape F)", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100, [Y]: 100});
  const nights = [
    ...sim.nights(7, {[X]: 150, [Y]: 100}),
    sim.night({[X]: 150, [Y]: 170}),
    ...sim.nights(15, {[X]: 150, [Y]: 100}),
  ];
  assert.deepEqual(nights[7].regressed, [Y]);
  assert.equal(closedOn(nights), null);
  assert.ok(nights.at(-1).open);
  assert.match(nights.at(-1).check.reason, /^Not back .*: sidebar\.render@400\.$/);
  const fixed = sim.nights(3, {[X]: 100, [Y]: 100});
  assert.equal(closedOn(fixed), 33);
  assert.deepEqual(
    fixed[2].check.rows.map(row => [row.name, row.base]),
    [
      [Y, 100],
      [X, 100],
    ],
  );
});

test("a worse step of the same metric, then a partial fix, keeps the issue open (shape G)", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100});
  const nights = [...sim.nights(7, {[X]: 150}), sim.night({[X]: 200}), ...sim.nights(15, {[X]: 150})];
  assert.deepEqual(nights[7].regressed, [X]);
  assert.equal(closedOn(nights), null);
  assert.equal(closedOn(sim.nights(3, {[X]: 100})), 33);
});

test("an improvement below the old baseline closes the issue", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100});
  sim.night({[X]: 150});
  assert.equal(closedOn(sim.nights(3, {[X]: 60})), 11);
});

test("a metric exactly at its threshold counts as back; just past it does not", async () => {
  for (const [value, closes] of [
    [130, true],
    [130.01, false],
  ]) {
    const sim = await nightly();
    sim.nights(7, {[X]: 100});
    sim.nights(7, {[X]: 200});
    const nights = sim.nights(3, {[X]: value});
    assert.equal(nights[2].check.close, closes, String(value));
  }
});

test("one noisy night among the fixed ones delays the close", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100});
  sim.nights(7, {[X]: 150});
  const nights = [
    sim.night({[X]: 100}),
    sim.night({[X]: 135}),
    sim.night({[X]: 100}),
    sim.night({[X]: 100}),
    sim.night({[X]: 100}),
  ];
  assert.deepEqual(nights[1].regressed, [], "135 is within thresholds of the rolling baseline, but not of 100");
  assert.equal(closedOn(nights), 19);
});

test("an issue never closes itself across a workload version change right after the regression", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100});
  sim.night({[X]: 300});
  const bumped = sim.nights(14, {[X]: 100}, {...ENV, workload: 2});
  assert.equal(closedOn(bumped), null);
  assert.ok(bumped.at(-1).open);
  assert.match(
    bumped.at(-1).check.reason,
    /^Not yet 3 clean runs in a row on: .*, workload 1\. .*close the issue by hand/,
  );
});

test("an issue never closes itself from a runner other than the one that regressed", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100});
  sim.night({[X]: 300});
  const other = sim.nights(14, {[X]: 100}, SMALL);
  assert.equal(closedOn(other), null);
  assert.match(other.at(-1).check.reason, /^Not yet 3 clean runs in a row on: AMD EPYC 7763 64-Core Processor, 4 CPUs/);
  assert.equal(closedOn(sim.nights(3, {[X]: 100})), 25, "three fixed nights on the runner that regressed close it");
});

test("a regression on another runner while the issue is open waits for that runner's own fixed nights", async () => {
  const sim = await nightly();
  for (let i = 0; i < 7; i++) {
    sim.night({[X]: 100, [Y]: 100});
    sim.night({[X]: 100, [Y]: 100}, SMALL);
  }
  sim.night({[X]: 300, [Y]: 100});
  assert.deepEqual(sim.night({[X]: 100, [Y]: 300}, SMALL).regressed, [Y]);
  const nights = sim.nights(10, {[X]: 100, [Y]: 100});
  assert.equal(closedOn(nights), null);
  assert.match(
    nights.at(-1).check.reason,
    /^Not yet 3 clean runs in a row on: AMD EPYC 7763 64-Core Processor, 2 CPUs/,
  );
  assert.equal(closedOn(sim.nights(3, {[X]: 100, [Y]: 100}, SMALL)), 29);
});

test("a regression seen on two CPU models closes once each is back on its own runner", async () => {
  const sim = await nightly();
  const alternate = (count, amd) =>
    Array.from({length: count}, (_, i) => (i % 2 ? sim.night({[X]: amd / 2}, INTEL) : sim.night({[X]: amd})));
  alternate(14, 200);
  const slow = alternate(6, 300);
  assert.deepEqual(slow[0].regressed, [X]);
  assert.deepEqual(slow[1].regressed, [X]);
  const fixed = alternate(20, 200);
  assert.match(fixed[4].check.reason, /^Not yet 3 clean runs in a row on: Intel\(R\) Xeon\(R\) 6975P-C, 4 CPUs/);
  assert.equal(closedOn(fixed), 26, "the third fixed night on the second CPU model closes it");
  assert.match(
    fixed[5].check.reason,
    /: sidebar\.render@400 on AMD EPYC 7763 64-Core Processor, 4 CPUs, linux x64, workload 1; sidebar\.render@400 on Intel/,
  );
});

function alternating(sim) {
  return (count, amd, intel) =>
    Array.from({length: count}, (_, i) => (i % 2 ? sim.night({[X]: intel}, INTEL) : sim.night({[X]: amd})));
}

test("a CPU model whose clean nights are still above its level from before it regressed keeps the issue open", async () => {
  const sim = await nightly();
  const alternate = alternating(sim);
  alternate(14, 200, 100);
  alternate(2, 300, 150);
  const stuck = alternate(20, 200, 150);
  assert.deepEqual(stuck.at(-1).regressed, [], "Intel's rolling baseline has absorbed the slower level");
  assert.equal(closedOn(stuck), null);
  assert.match(
    stuck.at(-1).check.reason,
    /^Not back .*: sidebar\.render@400 on Intel\(R\) Xeon\(R\) 6975P-C, [^;]*\.$/,
  );
  assert.equal(closedOn(alternate(6, 200, 100)), 42, "the third fixed Intel night closes it");
});

test("each CPU model's baseline is from before its own first regression of a metric", async () => {
  const sim = await nightly();
  const alternate = alternating(sim);
  alternate(14, 200, 100);
  assert.deepEqual(
    alternate(2, 300, 125).map(night => night.regressed),
    [[X], []],
  );
  const drift = [...alternate(14, 300, 125), ...alternate(2, 300, 175)];
  assert.deepEqual(drift.at(-1).regressed, [X], "Intel regresses from 125, long after AMD did");
  assert.ok(
    drift.every(night => night.open),
    "AMD stays slow, so both regressions belong to the same issue",
  );
  const fixed = alternate(6, 200, 140);
  assert.equal(
    closedOn(fixed),
    38,
    "140 is back within thresholds of 125, though not of Intel's 100 before AMD regressed",
  );
});

test("after an issue is closed by hand to accept a new level, an unrelated regression closes on its own fix", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100, [Y]: 100});
  assert.ok(sim.nights(10, {[X]: 150, [Y]: 100}).every(night => night.open));
  sim.closeByHand();
  assert.deepEqual(sim.night({[X]: 150, [Y]: 170}).regressed, [Y]);
  const fixed = sim.nights(3, {[X]: 150, [Y]: 100});
  assert.equal(closedOn(fixed), 21);
  assert.deepEqual(
    fixed[2].check.rows.map(row => row.name),
    [Y],
  );
});

test("a regressed metric missing from a recent run is not back", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100, [Y]: 100});
  sim.night({[X]: 150, [Y]: 100});
  const nights = [...sim.nights(2, {[X]: 100, [Y]: 100}), sim.night({[Y]: 100})];
  assert.deepEqual(nights[2].regressed, []);
  assert.equal(nights[2].check.close, false);
  assert.match(nights[2].check.reason, /: sidebar\.render@400\.$/);
  assert.equal(closedOn(sim.nights(3, {[X]: 100, [Y]: 100})), 14);
});

test("an issue opened by hand never closes itself", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100});
  sim.openByHand();
  const nights = sim.nights(7, {[X]: 100});
  assert.equal(closedOn(nights), null);
  assert.ok(nights.at(-1).open);
  assert.match(nights.at(-1).check.reason, /wasn't opened by a recorded regression/);
});

test("an issue opened by hand after an earlier regression was fixed never closes itself", async () => {
  const sim = await nightly();
  sim.nights(6, {[X]: 100});
  sim.night({[X]: 200});
  assert.equal(closedOn(sim.nights(3, {[X]: 100})), 10);
  sim.nights(5, {[X]: 100});
  sim.openByHand();
  const nights = sim.nights(7, {[X]: 100});
  assert.equal(closedOn(nights), null);
  assert.match(nights.at(-1).check.reason, /wasn't opened by a recorded regression/);
});

test("an issue opened by hand after one closed by hand, and a later fix, never closes itself", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 100});
  sim.nights(7, {[X]: 150});
  sim.closeByHand();
  sim.nights(3, {[X]: 100});
  sim.openByHand();
  assert.equal(closedOn(sim.nights(7, {[X]: 100})), null);
});

test("a reopened issue never closes itself", async () => {
  const sim = await nightly();
  sim.nights(6, {[X]: 100});
  sim.night({[X]: 200});
  assert.equal(closedOn(sim.nights(3, {[X]: 100})), 10);
  sim.nights(5, {[X]: 100});
  sim.reopen();
  const nights = sim.nights(7, {[X]: 100});
  assert.equal(closedOn(nights), null);
  assert.match(nights.at(-1).check.reason, /reopened/);
});

test("the streak command passes the issue's state reason and checks its numeric options", async t => {
  const {appendHistory} = await load();
  const dir = mkdtempSync(join(tmpdir(), "ct-perf-streak-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  let text = "";
  [100, 100, 100, 100, 300, 100, 100, 100].forEach((value, day) => {
    const run = result({[X]: value}, {...ENV, date: new Date(Date.UTC(2027, 0, day + 1, 3, 41)).toISOString()});
    text = appendHistory(text, run);
  });
  const history = join(dir, "history.jsonl");
  writeFileSync(history, text);
  const streak = (...args) =>
    spawnSync(
      process.execPath,
      [join(__dirname, "perf/bench.mjs"), "streak", history, "--since", "2027-01-05T04:30:00Z", ...args],
      {encoding: "utf8"},
    );

  for (const args of [[], ["--state-reason", ""]]) {
    const run = streak(...args);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^clean=true$/m, JSON.stringify(args));
  }
  const reopened = streak("--state-reason", "REOPENED");
  assert.equal(reopened.status, 0, reopened.stderr);
  assert.match(reopened.stdout, /^clean=false$/m);
  assert.match(reopened.stdout, /^reason=The issue was reopened \(REOPENED\)/m);
  for (const option of ["--clean-runs", "--window", "--min-runs"]) {
    const run = streak(option, "abc");
    assert.notEqual(run.status, 0, option);
    assert.match(run.stderr, new RegExp(`${option} takes plain digits`));
  }
});

test("closing needs the time the issue opened", async () => {
  const {closeCheck, parseHistory} = await load();
  const {entries} = parseHistory(await historyOf([100, 100, 100, 300, 100, 100, 100]));
  assert.throws(() => closeCheck(entries, {}), /since/);
  assert.throws(() => closeCheck(entries, {since: "yesterday"}), /since/);
});

test("the synthetic context is a tree of 20-tab branches with one active tab", async () => {
  const {syntheticContext, leafIndexes} = await loadWorkloads();
  const tabs = syntheticContext(40, (title, path) => `http://127.0.0.1/${path}?title=${title}`);
  assert.equal(tabs.length, 40);
  assert.equal(tabs.filter(tab => tab.active).length, 1);
  assert.deepEqual(
    tabs.filter(tab => tab.parentId === null).map(tab => tab.id),
    ["t0", "t20"],
  );
  assert.equal(tabs[5].parentId, "t1");
  assert.equal(tabs[8].parentId, "t4");
  assert.equal(tabs[39].parentId, "t23");
  assert.throws(() => syntheticContext(30, String), /multiple of 20/);
  const leaves = leafIndexes(100, 2);
  assert.equal(leaves.length, 10);
  assert.ok(leaves.every(index => index % 20 >= 5 && Math.floor(index / 20) !== 2));
});
