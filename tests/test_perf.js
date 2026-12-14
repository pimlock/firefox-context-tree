"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");

const load = () => import("./perf/analysis.mjs");
const loadWorkloads = () => import("./perf/workloads.mjs");

const ENV = {
  platform: "linux",
  arch: "x64",
  cpus: 4,
  workload: 1,
  firefox: "Mozilla Firefox 163.0b2",
  os: "Linux 6",
  commit: "abc",
};

function result(medians, env = ENV) {
  return {
    schema: 1,
    env: {...env, date: "2026-12-13T03:00:00.000Z"},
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

test("a new workload version starts a fresh baseline", async () => {
  const {cleanStreak, detectRegressions, parseHistory} = await load();
  const {entries} = parseHistory(await historyOf([400, 410, 420, 415, 405]));
  const changed = result({"open.tabs.queue@400": 2000}, {...ENV, workload: 2});
  const detection = detectRegressions(entries, changed);
  assert.equal(detection.runs, 0);
  assert.deepEqual(detection.regressions, []);
  assert.equal(cleanStreak(entries, changed.env, 3).clean, false);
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

test("a regression that persists never closes its issue, and closes once it is fixed", async () => {
  const {appendHistory, closeCheck, parseHistory} = await load();
  let text = "";
  const night = value => {
    text = appendHistory(text, result({"sidebar.render@400": value}));
    const {entries} = parseHistory(text);
    return closeCheck(entries, result({"sidebar.render@400": value}), {runs: 3});
  };
  for (let i = 0; i < 7; i++) night(100);
  const slow = [];
  for (let i = 0; i < 7; i++) slow.push(night(150));
  assert.ok(
    slow.every(check => !check.close),
    "the slow level becomes the rolling baseline, but stays worse than before",
  );
  assert.match(
    slow.at(-1).reason,
    /sidebar\.render@400 not back within thresholds of the baseline before the regression/,
  );
  assert.equal(night(100).close, false, "one fixed night is not enough");
  assert.equal(night(100).close, false, "nor two");
  const fixed = night(100);
  assert.equal(fixed.close, true);
  assert.match(fixed.reason, /back within thresholds of the baseline before the regression/);
  assert.equal(fixed.rows[0].status, "ok");
});

test("an issue never closes itself across a workload version change", async () => {
  const {appendHistory, closeCheck, parseHistory} = await load();
  let text = "";
  for (const value of [100, 100, 100, 300]) text = appendHistory(text, result({"open.tabs.queue@400": value}));
  const bumped = {...ENV, workload: 2};
  for (let i = 0; i < 6; i++) text = appendHistory(text, result({"open.tabs.queue@400": 100}, bumped));
  const check = closeCheck(parseHistory(text).entries, result({"open.tabs.queue@400": 100}, bumped), {runs: 3});
  assert.equal(check.close, false);
  assert.match(check.reason, /another kind of runner or workload version/);
});

test("an issue never closes itself from a runner other than the one that regressed", async () => {
  const {appendHistory, closeCheck, parseHistory} = await load();
  const small = {...ENV, cpus: 2};
  let text = "";
  for (let i = 0; i < 4; i++) {
    text = appendHistory(text, result({"open.tabs.queue@400": 100}));
    text = appendHistory(text, result({"open.tabs.queue@400": 100}, small));
  }
  text = appendHistory(text, result({"open.tabs.queue@400": 300}, small));
  for (let i = 0; i < 3; i++) text = appendHistory(text, result({"open.tabs.queue@400": 100}));
  const {entries} = parseHistory(text);
  const fromOther = closeCheck(entries, result({"open.tabs.queue@400": 100}), {runs: 3});
  assert.equal(fromOther.close, false);
  assert.match(fromOther.reason, /another kind of runner/);
  for (let i = 0; i < 3; i++) text = appendHistory(text, result({"open.tabs.queue@400": 100}, small));
  const fromSame = closeCheck(parseHistory(text).entries, result({"open.tabs.queue@400": 100}, small), {runs: 3});
  assert.equal(fromSame.close, true);
});

test("without a recorded regression there is nothing to close", async () => {
  const {closeCheck, parseHistory} = await load();
  const check = closeCheck(
    parseHistory(await historyOf([100, 100, 100, 100, 100, 100])).entries,
    result({"open.tabs.queue@400": 100}),
  );
  assert.equal(check.close, false);
  assert.match(check.reason, /no regression/);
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
