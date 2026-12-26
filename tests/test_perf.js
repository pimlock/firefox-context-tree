"use strict";

const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const {mkdtempSync, readFileSync, rmSync, writeFileSync} = require("node:fs");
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

function metrics(medians) {
  return Object.fromEntries(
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
  );
}

/** A result, with the reference's medians when given: a map like `medians`, or `{error}`. */
function result(medians, env = ENV, reference = null, commit = "ref-1") {
  return {
    schema: 1,
    env: {date: "2026-12-13T03:00:00.000Z", ...env},
    metrics: metrics(medians),
    ...(reference && {
      reference: {commit, ...(reference.error ? reference : {metrics: metrics(reference)})},
    }),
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

const QUEUE = "open.tabs.queue@400";

test("a result is compared with the reference measured in the same run, without any history", async () => {
  const {appendHistory, compareWithReference, parseHistory, regressionIssueBody} = await load();
  const newCpu = {...ENV, cpuModel: "A CPU model no earlier night ran on"};
  const slow = result({[QUEUE]: 1000}, newCpu, {[QUEUE]: 400});
  const comparison = compareWithReference(slow);
  assert.equal(comparison.compared, true);
  assert.deepEqual(
    comparison.regressions.map(row => [row.name, row.base, row.head]),
    [[QUEUE, 400, 1000]],
  );
  assert.deepEqual(compareWithReference(result({[QUEUE]: 420}, newCpu, {[QUEUE]: 400})).regressions, []);

  const [entry] = parseHistory(appendHistory("", slow)).entries;
  assert.equal(entry.compared, true);
  assert.deepEqual(entry.regressed, [QUEUE]);
  assert.equal(entry.reference.commit, "ref-1");
  assert.equal(entry.reference.metrics[QUEUE].median, 400, "the history keeps both sides");
  assert.equal(entry.reference.metrics[QUEUE].samples, undefined);

  const body = regressionIssueBody({result: slow, comparison, runUrl: "https://example.invalid/run/1"});
  assert.match(body, /- Commit: abc\n- Reference: ref-1\n- Run: https:\/\/example\.invalid\/run\/1/);
  assert.match(body, /4 CPUs \(A CPU model no earlier night ran on\)/);
  assert.match(body, /\| open\.tabs\.queue@400 \| 400 ms \| 1000 ms \|/);
  assert.match(body, /tests\/perf\/reference\.json/);
});

test("a reference that can't be measured gives a message and no regression", async () => {
  const {appendHistory, compareWithReference, noComparisonText, parseHistory} = await load();
  const night = result({[QUEUE]: 9000}, ENV, {error: "context.import: Unknown method"});
  assert.deepEqual(compareWithReference(night), {compared: false, rows: [], regressions: []});
  const text = noComparisonText(night);
  assert.match(text, /^No comparison: the reference \(ref-1\) could not be measured, while abc could\./);
  assert.match(text, /Error: context\.import: Unknown method/);
  assert.match(text, /tests\/perf\/reference\.json/);
  const [entry] = parseHistory(appendHistory("", night)).entries;
  assert.equal(entry.compared, false);
  assert.deepEqual(entry.regressed, []);
  assert.deepEqual(entry.reference, {commit: "ref-1", error: "context.import: Unknown method"});
  assert.equal(entry.metrics[QUEUE].median, 9000, "the night's own numbers are kept");
});

test("a run with a reference takes turns, with both sides around each other", async () => {
  const {planSessions} = await loadWorkloads();
  const plan = (...args) => planSessions(...args).map(({size, side, repeats}) => `${side} ${size}x${repeats}`);
  assert.deepEqual(plan([100, 400], 5), ["head 100x5", "head 400x5"]);
  assert.deepEqual(plan([100, 400], 5, true), [
    "reference 100x3",
    "head 100x3",
    "head 100x2",
    "reference 100x2",
    "head 400x3",
    "reference 400x3",
    "reference 400x2",
    "head 400x2",
  ]);
  assert.deepEqual(plan([100], 1, true), ["reference 100x1", "head 100x1"]);
});

test("a reference that fails ends only its own part of the run", async () => {
  const {planSessions, runSessions} = await loadWorkloads();
  const run = async (failing, options, detail = "broke\nat some line") => {
    const measured = [];
    const error = await runSessions(
      planSessions([100, 400], 4, true),
      async ({size, side}) => {
        measured.push(`${side} ${size}`);
        if (side === failing) throw new Error(detail === "" ? "" : `${side} ${detail}`);
      },
      {log() {}, ...options},
    );
    return {measured, error};
  };
  const head = ["head 100", "head 100", "head 400", "head 400"];
  assert.deepEqual(await run("reference"), {measured: ["reference 100", ...head], error: "reference broke"});
  assert.equal((await run("reference", {}, "broke\r::error::no")).error, "reference broke");
  assert.equal((await run("reference", {}, "")).error, "unknown error", "a failure without a message still counts");
  assert.deepEqual(await run(null, {error: "missing"}), {measured: head, error: "missing"});
  assert.equal((await run(null)).error, null);
  await assert.rejects(run("head"), /head broke/, "a failure of main fails the run");
});

test("the pinned reference is a full commit with a reason", () => {
  const pinned = JSON.parse(readFileSync(join(__dirname, "perf/reference.json"), "utf8"));
  assert.match(pinned.commit, /^[0-9a-f]{40}$/);
  assert.ok(pinned.reason);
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

const X = "sidebar.render@400";
const Y = "palette.search@400";
const LEVEL = {[X]: 100, [Y]: 100};
const FAST = {...ENV, cpuModel: "Intel(R) Xeon(R) 6975P-C"};

/**
 * The nightly workflow's issue handling, night by night: append the run, open an issue when it regressed and none is
 * open, comment on the open one when there is news, otherwise check whether it can close. A person can also close,
 * open or reopen the issue between nights.
 */
async function nightly() {
  const {appendHistory, closeCheck, parseHistory, regressionNews} = await load();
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
    night(medians, {env = ENV, reference = LEVEL, commit = "ref-1"} = {}) {
      day += 1;
      text = appendHistory(text, result(medians, {...env, date: at(3, 41)}, reference, commit));
      const {entries} = parseHistory(text);
      const {regressed} = entries.at(-1);
      let check = null;
      let news = null;
      if (regressed.length && !issue) {
        issue = {createdAt: at(4, 30), stateReason: ""};
      } else if (regressed.length) {
        news = regressionNews(entries, {since: issue.createdAt, runs: 3});
      } else if (issue) {
        check = closeCheck(entries, {since: issue.createdAt, stateReason: issue.stateReason, runs: 3});
        if (check.close) close();
      }
      return {day, regressed, news, check, open: issue !== null};
    },
    nights(count, medians, options) {
      return Array.from({length: count}, () => this.night(medians, options));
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

test("a regression that persists stays flagged and is posted once, and its fix closes the issue after three clean nights", async () => {
  const sim = await nightly();
  assert.deepEqual(sim.night({[X]: 150, [Y]: 100}).regressed, [X], "the very first night can flag one");
  const slow = sim.nights(14, {[X]: 150, [Y]: 100});
  assert.ok(slow.every(night => night.open && night.regressed.length === 1 && !night.news.length));
  const fixed = sim.nights(3, LEVEL);
  assert.match(fixed[1].check.reason, /^Not yet 3 clean compared runs in a row/);
  assert.equal(closedOn(fixed), 18);
  assert.match(
    fixed[2].check.reason,
    /^Back near the reference in each of the last 3 compared runs: sidebar\.render@400\.$/,
  );
  assert.deepEqual(
    fixed[2].check.rows.map(row => [row.name, row.base, row.head, row.status]),
    [[X, 100, 100, "ok"]],
  );
});

test("a later regression in another metric doesn't hide the first one (shape F)", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 150, [Y]: 100});
  assert.deepEqual(sim.night({[X]: 150, [Y]: 170}).news, [Y]);
  assert.equal(closedOn(sim.nights(15, {[X]: 150, [Y]: 100})), null);
  const fixed = sim.nights(3, LEVEL);
  assert.equal(closedOn(fixed), 26);
  assert.deepEqual(
    fixed[2].check.rows.map(row => row.name),
    [Y, X],
  );
});

test("a worse step of the same metric is news, and a partial fix keeps the issue open (shape G)", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 150});
  assert.deepEqual(sim.night({[X]: 200}).news, [X]);
  const partial = sim.nights(15, {[X]: 150});
  assert.equal(closedOn(partial), null);
  assert.ok(partial.every(night => !night.news.length));
  assert.equal(closedOn(sim.nights(3, {[X]: 100})), 26);
});

test("a metric that regresses again after clean nights is news; one that flickers is not", async () => {
  const sim = await nightly();
  sim.night({[X]: 150, [Y]: 150});
  sim.nights(2, {[X]: 100, [Y]: 150});
  assert.deepEqual(sim.night({[X]: 150, [Y]: 150}).news, [], "two nights apart");
  sim.nights(3, {[X]: 100, [Y]: 150});
  assert.deepEqual(sim.night({[X]: 150, [Y]: 150}).news, [X], "three nights apart");
});

test("a regression that grows a little each night is compared with the level last posted", async () => {
  const sim = await nightly();
  sim.night({[X]: 140});
  assert.deepEqual(
    [160, 180, 190, 200].map(value => sim.night({[X]: value}).news),
    [[], [], [X], []],
    "190 is more than 30% above 140, though not above the night before",
  );
});

test("what is worse than a moved reference is news on the first night after the move", async () => {
  for (const options of [{commit: "ref-2"}, {env: {...ENV, workload: 2}}]) {
    const sim = await nightly();
    sim.night({[X]: 150});
    assert.deepEqual(sim.night({[X]: 150}).news, []);
    assert.deepEqual(sim.night({[X]: 150}, options).news, [X]);
    assert.deepEqual(sim.night({[X]: 150}, options).news, []);
  }
});

test("an improvement below the reference closes the issue", async () => {
  const sim = await nightly();
  sim.night({[X]: 150});
  assert.equal(closedOn(sim.nights(3, {[X]: 60})), 4);
});

test("a metric exactly at its threshold counts as back; just past it does not", async () => {
  for (const [value, closes] of [
    [130, true],
    [130.01, false],
  ]) {
    const sim = await nightly();
    sim.night({[X]: 200});
    const nights = sim.nights(3, {[X]: value});
    assert.equal(closedOn(nights) !== null, closes, String(value));
  }
});

test("one noisy night among the fixed ones delays the close", async () => {
  const sim = await nightly();
  sim.nights(7, {[X]: 150});
  assert.equal(closedOn([100, 135, 100, 100, 100].map(value => sim.night({[X]: value}))), 12);
});

test("nights on any CPU model count, but a regression hidden by a faster one keeps the issue open", async () => {
  const fast = {env: FAST, reference: {[X]: 40}};
  let sim = await nightly();
  sim.night({[X]: 150});
  assert.equal(closedOn([sim.night({[X]: 40}, fast), sim.night({[X]: 100}), sim.night({[X]: 41}, fast)]), 4);

  sim = await nightly();
  sim.night({[X]: 135});
  const hidden = sim.nights(5, {[X]: 54}, fast);
  assert.deepEqual(hidden.at(-1).regressed, [], "35% worse, but only by 14 ms");
  assert.equal(closedOn(hidden), null);
  assert.match(hidden.at(-1).check.reason, /^Not back near the reference .*: sidebar\.render@400\.$/);
});

test("nights whose reference couldn't be measured neither count as clean nor break a streak", async () => {
  const sim = await nightly();
  const broken = {reference: {error: "boom"}};
  sim.night({[X]: 150});
  assert.equal(closedOn(sim.nights(5, {[X]: 100}, broken)), null);
  assert.equal(closedOn(sim.nights(2, {[X]: 100})), null);
  assert.equal(sim.night({[X]: 900}, broken).open, true);
  assert.equal(closedOn(sim.nights(1, {[X]: 100})), 10);
});

test("an issue from before the reference or the workload changed never closes itself", async () => {
  for (const [options, reason] of [
    [{commit: "ref-2"}, /^The reference or the workload changed .*reference ref-1, workload 1, then ref-2, workload 1/],
    [{env: {...ENV, workload: 2}}, /then ref-1, workload 2\), so a person closes it/],
  ]) {
    const sim = await nightly();
    sim.night({[X]: 150});
    const nights = sim.nights(14, {[X]: 100}, options);
    assert.equal(closedOn(nights), null);
    assert.match(nights.at(-1).check.reason, reason);
    assert.deepEqual(sim.night({[X]: 150}, options).news, [X], "what is worse than the new reference is news");
  }
});

test("a regression accepted by moving the reference is not flagged again", async () => {
  const sim = await nightly();
  sim.nights(3, {[X]: 150});
  sim.closeByHand();
  const accepted = {commit: "ref-2", reference: {[X]: 150, [Y]: 100}};
  assert.ok(sim.nights(5, {[X]: 150, [Y]: 100}, accepted).every(night => !night.open));
  assert.deepEqual(sim.night({[X]: 150, [Y]: 170}, accepted).regressed, [Y]);
  assert.equal(closedOn(sim.nights(3, {[X]: 150, [Y]: 100}, accepted)), 12);
});

test("a regressed metric missing from a recent run is not back", async () => {
  const sim = await nightly();
  sim.night({[X]: 150, [Y]: 100});
  const nights = [...sim.nights(2, LEVEL), sim.night({[Y]: 100})];
  assert.equal(closedOn(nights), null);
  assert.match(nights[2].check.reason, /: sidebar\.render@400\.$/);
  assert.equal(closedOn(sim.nights(3, LEVEL)), 7);
});

test("an issue opened by hand never closes itself, also after an earlier regression was fixed", async () => {
  for (const earlier of [[], [{[X]: 200}, LEVEL, LEVEL, LEVEL]]) {
    const sim = await nightly();
    for (const medians of earlier) sim.night(medians);
    sim.nights(3, LEVEL);
    sim.openByHand();
    const nights = sim.nights(7, LEVEL);
    assert.equal(closedOn(nights), null);
    assert.match(nights.at(-1).check.reason, /wasn't opened by a recorded regression/);
    assert.deepEqual(sim.night({[X]: 200, [Y]: 100}).news, [X], "a regression after it was opened is posted on it");
    assert.deepEqual(sim.night({[X]: 200, [Y]: 100}).news, []);
  }
});

test("a reopened issue never closes itself", async () => {
  const sim = await nightly();
  sim.night({[X]: 200});
  assert.equal(closedOn(sim.nights(3, LEVEL)), 4);
  sim.nights(5, LEVEL);
  sim.reopen();
  const nights = sim.nights(7, LEVEL);
  assert.equal(closedOn(nights), null);
  assert.match(nights.at(-1).check.reason, /reopened/);
});

test("history lines from before the reference are left out", async () => {
  const {appendHistory, closeCheck, parseHistory} = await load();
  const old = day => ({...ENV, date: `2026-12-${day}T03:41:00Z`});
  let text = "";
  for (const day of [15, 16, 17]) text = appendHistory(text, result({[X]: 100}, old(day)));
  const {entries} = parseHistory(text);
  assert.ok(entries.every(entry => entry.compared === false && !entry.regressed.length && !entry.reference));
  assert.equal(closeCheck(entries, {since: "2026-12-15T04:00:00Z"}).close, false);
});

test("the streak command passes the issue's state reason and checks its numeric option", async t => {
  const {appendHistory} = await load();
  const dir = mkdtempSync(join(tmpdir(), "ct-perf-streak-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  let text = "";
  [100, 100, 100, 100, 300, 100, 100, 100].forEach((value, day) => {
    const env = {...ENV, date: new Date(Date.UTC(2027, 0, day + 1, 3, 41)).toISOString()};
    const run = result({[X]: value}, env, {[X]: 100});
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
  const invalid = streak("--clean-runs", "abc");
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /--clean-runs takes plain digits/);
});

test("closing needs the time the issue opened", async () => {
  const {closeCheck} = await load();
  assert.throws(() => closeCheck([], {}), /since/);
  assert.throws(() => closeCheck([], {since: "yesterday"}), /since/);
});

test("the synthetic context is a tree of 20-tab branches with one active tab", async () => {
  const {syntheticContext, largeBranchContext, leafIndexes} = await loadWorkloads();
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
  const large = largeBranchContext(1000, (title, path) => `http://127.0.0.1/${path}?title=${title}`);
  assert.equal(large.filter(tab => tab.parentId === "t1").length, 300);
  assert.equal(large.filter(tab => tab.parentId === null).length, 700);
  assert.equal(largeBranchContext(20, String).filter(tab => tab.parentId).length, 16);
  const leaves = leafIndexes(100, 2);
  assert.equal(leaves.length, 10);
  assert.ok(leaves.every(index => index % 20 >= 5 && Math.floor(index / 20) !== 2));
});
