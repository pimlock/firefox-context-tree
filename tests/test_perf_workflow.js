"use strict";

const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
const {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} = require("node:fs");
const {tmpdir} = require("node:os");
const {delimiter, join} = require("node:path");
const {test} = require("node:test");

const ROOT = join(__dirname, "..");
const REGRESSED_STEP = "Open or comment on the regression issue";
const CLEAN_STEP = "Close the regression issue after clean nights";
const X = "sidebar.render@400";
const Y = "palette.search@400";

/** The shell script of a step in perf.yml, so the test runs what the workflow runs. */
function stepScript(name) {
  const lines = readFileSync(join(ROOT, ".github/workflows/perf.yml"), "utf8").split("\n");
  const start = lines.indexOf(`      - name: ${name}`);
  assert.ok(start >= 0, `perf.yml has no step named "${name}"`);
  const run = lines.indexOf("        run: |", start);
  const next = lines.findIndex((line, index) => index > start && line.startsWith("      - "));
  assert.ok(run > start && (next < 0 || run < next), `"${name}" has no run block`);
  const length = lines.slice(run + 1).findIndex(line => line && !line.startsWith(" ".repeat(10)));
  const script = lines.slice(run + 1, length < 0 ? undefined : run + 1 + length);
  return script.map(line => line.slice(10)).join("\n");
}

/** Stands in for `gh`: keeps issues in $GH_STUB_STATE and fails on any command the workflow isn't expected to use. */
const GH_STUB = `#!/usr/bin/env node
const {readFileSync, writeFileSync} = require("node:fs");
const [group, command, ...rest] = process.argv.slice(2);
const state = JSON.parse(readFileSync(process.env.GH_STUB_STATE, "utf8"));
const option = name => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const body = () => (option("--body-file") ? readFileSync(option("--body-file"), "utf8") : option("--body"));
const issue = () => state.issues.find(({number}) => String(number) === rest[0]);
const actions = {
  "label create": () => {},
  "issue list": () => {
    const open = state.issues.find(({closed}) => !closed);
    if (!open) return;
    const fields = {number: open.number, createdAt: open.createdAt, stateReason: ""};
    console.log(option("--json").split(",").map(name => fields[name]).join(" "));
  },
  "issue create": () => {
    const number = state.issues.length + 1;
    state.issues.push({number, createdAt: process.env.GH_STUB_NOW, body: body(), comments: [], closed: false});
  },
  "issue edit": () => { issue().body = body(); },
  "issue comment": () => { issue().comments.push(body()); },
  "issue close": () => { issue().closed = true; },
};
const action = actions[group + " " + command];
if (!action) throw new Error("unexpected gh " + process.argv.slice(2).join(" "));
action();
writeFileSync(process.env.GH_STUB_STATE, JSON.stringify(state));
`;

function result(medians, date) {
  const env = {
    platform: "linux",
    arch: "x64",
    cpus: 4,
    cpuModel: "AMD EPYC 7763 64-Core Processor",
    workload: 1,
    firefox: "Mozilla Firefox 163.0b2",
    os: "Linux 6",
    commit: "abc",
    date,
  };
  const metrics = Object.entries(medians).map(([name, median]) => [
    name,
    {unit: "ms", n: 5, median, min: median, max: median, mad: 1, samples: [median]},
  ]);
  return {schema: 1, env, metrics: Object.fromEntries(metrics)};
}

/** Runs the workflow's issue steps night by night against the stub, with the real bench.mjs compare and append. */
function workflow(t) {
  const dir = mkdtempSync(join(tmpdir(), "ct-perf-workflow-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  for (const name of ["bin", "data", "perf-out"]) mkdirSync(join(dir, name));
  symlinkSync(join(ROOT, "tests"), join(dir, "tests"));
  writeFileSync(join(dir, "bin/gh"), GH_STUB, {mode: 0o755});
  const state = join(dir, "issues.json");
  writeFileSync(state, JSON.stringify({issues: []}));
  writeFileSync(join(dir, "data/history.jsonl"), "");
  let day = 0;
  const run = (command, args, env = process.env) => {
    const child = spawnSync(command, args, {cwd: dir, encoding: "utf8", env});
    assert.equal(child.status, 0, child.stderr + child.stdout);
  };
  return {
    night(medians) {
      day += 1;
      const at = time => `2027-01-${String(day).padStart(2, "0")}T${time}Z`;
      const runUrl = `https://example.invalid/run/${day}`;
      writeFileSync(join(dir, "perf-out/result.json"), JSON.stringify(result(medians, at("03:41:00"))));
      const bench = (...args) => run(process.execPath, ["tests/perf/bench.mjs", ...args]);
      bench(
        ...["compare", "perf-out/result.json", "--history", "data/history.jsonl", "--run-url", runUrl],
        ...["--markdown", "perf-out/table.md", "--issue", "perf-out/issue.md"],
      );
      bench("append", "data/history.jsonl", "perf-out/result.json");
      const regressed = existsSync(join(dir, "perf-out/issue.md"));
      // GitHub runs a step without `shell` as `bash -e`.
      run("bash", ["-e", "-c", stepScript(regressed ? REGRESSED_STEP : CLEAN_STEP)], {
        PATH: [join(dir, "bin"), process.env.PATH].join(delimiter),
        GH_STUB_STATE: state,
        GH_STUB_NOW: at("04:30:00"),
        OUT: "perf-out",
        RUN_URL: runUrl,
        GITHUB_SHA: "0123456789abcdef",
        GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
        CLEAN_NIGHTS: "3",
      });
      return JSON.parse(readFileSync(state, "utf8")).issues;
    },
  };
}

test("a later regressed night keeps the perf issue's body and adds its own table as a comment", t => {
  const sim = workflow(t);
  for (let night = 1; night <= 3; night += 1) assert.deepEqual(sim.night({[X]: 100, [Y]: 100}), []);

  const [opened] = sim.night({[X]: 300, [Y]: 100});
  assert.match(opened.body, /run\/4\n/);
  assert.match(opened.body, /## Regressed\n[\s\S]*\| sidebar\.render@400 \| 100 ms \| 300 ms \|.*REGRESSED/);
  assert.deepEqual(opened.comments, []);

  const second = sim.night({[X]: 100, [Y]: 400});
  assert.equal(second.length, 1, "no second issue");
  assert.equal(second[0].body, opened.body, "the opening night's body is unchanged");
  assert.equal(second[0].comments.length, 1);
  const [comment] = second[0].comments;
  assert.match(comment, /run\/5\n/);
  assert.match(comment, /## Regressed\n[\s\S]*\| palette\.search@400 \| 100 ms \| 400 ms \|.*REGRESSED/);

  const [third] = sim.night({[X]: 100, [Y]: 500});
  assert.equal(third.body, opened.body);
  assert.equal(third.comments.length, 2);
  assert.equal(third.comments[0], comment, "earlier comments stay");
  assert.match(third.comments[1], /run\/6\n[\s\S]*\| palette\.search@400 \| 100 ms \| 500 ms \|/);

  let [issue] = sim.night({[X]: 100, [Y]: 100});
  assert.equal(issue.closed, false);
  sim.night({[X]: 100, [Y]: 100});
  [issue] = sim.night({[X]: 100, [Y]: 100});
  assert.equal(issue.closed, true, "three clean nights still close it");
  assert.equal(issue.body, opened.body);
  assert.equal(issue.comments.length, 3);
  assert.match(issue.comments[2], /^Closing: [\s\S]*palette\.search@400[\s\S]*sidebar\.render@400/);
});
