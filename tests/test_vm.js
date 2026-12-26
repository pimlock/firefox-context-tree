const test = require("node:test");
const assert = require("node:assert/strict");
const {spawn, spawnSync} = require("node:child_process");
const {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} = require("node:fs");
const {tmpdir} = require("node:os");
const {join} = require("node:path");

const ROOT = join(__dirname, "..");
const read = path => readFileSync(join(ROOT, path), "utf8");
const scenario = name => join(ROOT, `tests/e2e/scenarios/${name}.mjs`);
const temporary = t => {
  const dir = mkdtempSync(join(tmpdir(), "ct-vm-test-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
};

/** Runs a script as if on macOS. Were it not refused, it would find no Firefox to start. */
function onMac(args, env = {}) {
  const platform = 'data:text/javascript,Object.defineProperty(process,"platform",{value:"darwin"})';
  return spawnSync(process.execPath, ["--import", platform, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: {...process.env, FIREFOX_BIN: "/nonexistent/firefox", ...env},
  });
}

test("what starts Firefox refuses to on macOS, and names the VM's command", () => {
  for (const [args, command] of [
    [["tests/e2e/drive.mjs", "run", "a.mjs", "--locale", "pl"], "node tests/e2e/vm.mjs run a.mjs --locale pl"],
    [["tests/e2e/drive.mjs", "shot", "sidebar.html"], "node tests/e2e/vm.mjs shot sidebar.html"],
    [["tests/e2e/drive.mjs", "doctor"], "node tests/e2e/vm.mjs doctor"],
    [["tests/perf/bench.mjs", "run"], "node tests/e2e/vm.mjs bench"],
  ]) {
    const {status, stderr} = onMac(args);
    assert.equal(status, 1, args.join(" "));
    assert.ok(stderr.includes(command), stderr);
    assert.doesNotMatch(stderr, /CT_|^\s+at /m, "no way around it, and no stack");
  }
  // Scripts of one's own import the harness itself.
  const harness = read("tests/e2e/firefox.mjs");
  for (const start of [
    /export function firefoxVersion\(.*\{\n {2}refuseOnMac\(/,
    /\} = \{\}\) \{\n {2}refuseOnMac\(/,
  ]) {
    assert.match(harness, start);
  }
});

test("only macOS is refused, and only the exact override lifts that", async () => {
  const {OVERRIDE, refuseOnMac} = await import("./e2e/guard.mjs");
  const override = value => ({platform: "darwin", env: {[OVERRIDE]: value}});
  refuseOnMac("x", {platform: "linux", env: {}});
  refuseOnMac("x", override("yes"));
  assert.throws(() => refuseOnMac("x", override("1")), /Linux VM/);
  const {stdout} = spawnSync("git", ["grep", "--untracked", "-l", OVERRIDE], {cwd: ROOT, encoding: "utf8"});
  assert.equal(stdout, "tests/e2e/guard.mjs\n", "no instruction names it");
});

test("instructions run the harness only through the VM", () => {
  const skills = readdirSync(join(ROOT, ".agents/skills")).map(name => `.agents/skills/${name}/SKILL.md`);
  for (const file of ["AGENTS.md", "CONTRIBUTING.md", "chrome/README.md", ...skills]) {
    assert.doesNotMatch(
      read(file),
      /node tests\/(e2e|chrome)\/drive\.mjs|node tests\/perf\/bench\.mjs run|colima start/,
      file,
    );
  }
});

test("Chrome scenarios run through the same command, and their driver refuses to run on macOS too", async () => {
  const {planRuns} = await import("./e2e/vm.mjs");
  const [lifecycle] = planRuns(["lifecycle"], {browser: "chrome"});
  assert.deepEqual(lifecycle, {
    name: "lifecycle",
    file: join(ROOT, "tests/chrome/scenarios/lifecycle.mjs"),
    out: join(ROOT, "tests/chrome/artifacts/lifecycle"),
  });
  const all = planRuns([], {all: true, browser: "chrome"}).map(({name}) => `${name}.mjs`);
  assert.deepEqual(all, readdirSync(join(ROOT, "tests/chrome/scenarios")).sort());
  assert.throws(() => planRuns(["your-tabs"], {browser: "chrome"}), /No scenario your-tabs/);
  assert.match(read("scripts/test.sh"), /vm\.mjs run --browser chrome --all/);

  const {status, stderr} = onMac(["tests/chrome/drive.mjs", "run", "a.mjs"]);
  assert.equal(status, 1);
  assert.ok(stderr.includes("node tests/e2e/vm.mjs run --browser chrome a.mjs"), stderr);
  assert.match(read("tests/chrome/chrome.mjs"), /\} = \{\}\) \{\n {2}refuseOnMac\(/);
  for (const [option, value] of [
    ["--jobs", "2"],
    ["--locale", "pl"],
    ["--pref", "a=1"],
  ]) {
    const args = ["tests/e2e/vm.mjs", "run", "--browser", "chrome", "lifecycle", option, value];
    const refused = spawnSync(process.execPath, args, {cwd: ROOT, encoding: "utf8"});
    assert.equal(refused.stderr, `--browser chrome has no ${option}\n`);
  }
});

test("runs get the folder of --out, or one each in it", async t => {
  const {planRuns} = await import("./e2e/vm.mjs");
  const dir = temporary(t);
  const own = join(dir, "own.mjs");
  writeFileSync(own, "");
  const outs = (...args) => planRuns(...args).map(({out}) => out);
  assert.deepEqual(planRuns(["smoke"], {out: dir}), [{name: "smoke", file: scenario("smoke"), out: dir}]);
  assert.deepEqual(outs([own]), [join(ROOT, "tests/e2e/artifacts/own")]);
  assert.deepEqual(outs(["smoke", own], {out: dir}), [join(dir, "smoke"), join(dir, "own")]);
  assert.deepEqual(outs([own], {out: dir, repeat: 2}), [join(dir, "own-1"), join(dir, "own-2")]);
  const all = planRuns([], {all: true, out: dir});
  assert.equal(all.length, readdirSync(join(ROOT, "tests/e2e/scenarios")).length);

  mkdirSync(join(dir, "other"));
  writeFileSync(join(dir, "other/own.mjs"), "");
  assert.throws(() => planRuns([own, join(dir, "other/own.mjs")]), /Two scenarios are named own/);
  assert.throws(() => planRuns(["no-such"]), /No scenario no-such/);
  assert.throws(() => planRuns([]), /--all/);
  assert.throws(() => planRuns(["smoke"], {all: true}), /--all/);
});

test("a scenario that isn't copied in with the checkout is copied in with its folder", async () => {
  const {placeScenario, toHost} = await import("./e2e/vm.mjs");
  const copied = new Set(["tests/e2e/scenarios/smoke.mjs"]);
  assert.deepEqual(placeScenario(scenario("smoke"), copied), {target: "tests/e2e/scenarios/smoke.mjs"});
  for (const from of [join(ROOT, "tests/e2e/artifacts/mine"), "/somewhere/else"]) {
    const {target, to, ...rest} = placeScenario(join(from, "a.mjs"), copied);
    assert.deepEqual(rest, {from});
    assert.match(to, /^\/home\/agent\/scenarios\/\w+$/);
    assert.equal(target, `${to}/a.mjs`);
    assert.equal(toHost(`at file://${target}:3:1`, [[to, from]]), `at file://${from}/a.mjs:3:1`);
  }
  const trace = "at file:///home/agent/repo/tests/e2e/scenarios/smoke.mjs:3:1";
  assert.equal(toHost(trace, []), `at file://${scenario("smoke")}:3:1`);
});

test("only old images of the harness and the desktop are removed", async () => {
  const {oldImages} = await import("./vm/docker.mjs");
  const images = [
    "e2e:old",
    "e2e:now",
    "e2e:used",
    "desktop:old",
    "desktop:now",
    "e2e-other:old",
    "debian:trixie-slim",
  ];
  assert.deepEqual(oldImages(images, ["e2e:now", "desktop:now"], ["e2e:used"]), ["e2e:old", "desktop:old"]);
});

test("scenarios wait for the palette with the helper, not with a translated text", () => {
  for (const folder of ["tests/e2e/scenarios", "tests/chrome/scenarios"]) {
    for (const file of readdirSync(join(ROOT, folder))) {
      const waits = read(join(folder, file)).match(/["'`]Loading…["'`]/);
      assert.equal(waits, null, `${folder}/${file} looks for the English text; use ctx.paletteLoaded(page)`);
    }
  }
});

/** Runs with-firefox.sh with one place, and returns its exit code and which of the command's processes are left. */
function withFirefox(t, seconds, script) {
  const dir = temporary(t);
  const pids = join(dir, "pids");
  // Like the harness, starts a process in a group of its own, which outlives it.
  const start = `const child = require("node:child_process").spawn("sleep", ["60"], {detached: true, stdio: "ignore"});
    require("node:fs").writeFileSync(${JSON.stringify(pids)}, String(child.pid)); child.unref();`;
  const command = [String(seconds), process.execPath, "-e", start + script];
  const options = {encoding: "utf8", env: {...process.env, CT_PLACES_DIR: dir}, timeout: 30000};
  const {status} = spawnSync("bash", [join(ROOT, "tests/e2e/image/with-firefox.sh"), "1", "one", ...command], options);
  const state = spawnSync("ps", ["-o", "stat=", "-p", readFileSync(pids, "utf8")], {encoding: "utf8"}).stdout.trim();
  const free = spawnSync("flock", ["--nonblock", join(dir, "1"), "true"]).status === 0;
  return {status, ended: state === "" || state.startsWith("Z"), free};
}

test("a run's Firefox ends with it, also when it is stuck", {
  skip: process.platform !== "linux" && "needs Linux",
}, t => {
  assert.deepEqual(withFirefox(t, 20, "process.exitCode = 3"), {status: 3, ended: true, free: true});
  // The harness handles SIGTERM, so a script stuck in a loop only ends with SIGKILL, 10 s later.
  const stuck = withFirefox(t, 1, 'process.on("SIGTERM", () => {}); while (true) {}');
  assert.deepEqual(stuck, {status: 137, ended: true, free: true});
});

test("the VM is a Colima profile of its own that never becomes the active one", async () => {
  const {VM_PROFILE, vmStartArgs} = await import("./vm/docker.mjs");
  assert.notEqual(VM_PROFILE, "default");
  const again = vmStartArgs(true);
  assert.deepEqual(again, ["start", "--profile", VM_PROFILE, "--activate=false"], "an existing VM keeps its settings");
  const first = vmStartArgs(false, {cpus: 4, memory: 16 * 2 ** 30}).join(" ");
  assert.ok(first.startsWith(again.join(" ")));
  assert.match(first, /--cpus 4 --memory 8 .*--mount none/, "at most half the computer's memory, and no folders");
  assert.match(vmStartArgs(false, {cpus: 12, memory: 64 * 2 ** 30}).join(" "), /--cpus 6 --memory 12 /);
});

test("a lock is held by one process, and one left by a process that is gone is taken over", async t => {
  const {withLock} = await import("./vm/docker.mjs");
  const dir = temporary(t);
  const gone = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], {encoding: "utf8"}).stdout.trim();
  writeFileSync(join(dir, "vm.lock"), gone);
  const order = [];
  const hold = name =>
    withLock(
      "vm",
      async () => {
        order.push(`${name} in`);
        await new Promise(done => setTimeout(done, 50));
        order.push(`${name} out`);
      },
      dir,
    );
  await Promise.all([hold("a"), hold("b")]);
  assert.match(order.join(), /^(a in,a out,b in,b out|b in,b out,a in,a out)$/);
  await assert.rejects(
    withLock("vm", () => Promise.reject(new Error("failed")), dir),
    /failed/,
  );
  assert.ok(!existsSync(join(dir, "vm.lock")), "a failure frees it");
});

test("processes that find the same stale lock take it over one after another", async t => {
  const dir = temporary(t);
  const gone = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], {encoding: "utf8"}).stdout.trim();
  const rounds = 40;
  for (let i = 0; i < rounds; i++) writeFileSync(join(dir, `${i}.lock`), gone);
  // All processes go for each round's lock at the same time, and note when another one has it too.
  const script = `
    import {rmSync, writeFileSync} from "node:fs";
    import {setTimeout as sleep} from "node:timers/promises";
    const {withLock} = await import(process.argv[1]);
    const [dir, start] = [process.argv[2], Number(process.argv[3])];
    await Promise.all(Array.from({length: ${rounds}}, async (_, i) => {
      await sleep(start + i * 20 - Date.now());
      await withLock(String(i), async () => {
        const inside = dir + "/" + i + ".inside";
        writeFileSync(inside, "", {flag: "wx"});
        await sleep(5);
        rmSync(inside);
        console.log(i);
      }, dir);
    }));`;
  const module = require("node:url").pathToFileURL(join(ROOT, "tests/vm/docker.mjs")).href;
  const start = String(Date.now() + 1000);
  const results = await Promise.all(
    Array.from({length: 6}, async () => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, module, dir, start]);
      let [out, errors] = ["", ""];
      child.stdout.on("data", data => (out += data));
      child.stderr.on("data", data => (errors += data));
      const code = await new Promise(done => child.on("close", done));
      return {code, entered: out.split("\n").filter(Boolean).length, problem: errors.match(/^Error: .*/m)?.[0]};
    }),
  );
  for (const result of results) assert.deepEqual(result, {code: 0, entered: rounds, problem: undefined});
  assert.deepEqual(readdirSync(dir), [], "nothing is left behind");
});

test("a run whose browser lost a process to memory is unknown, whether it passed or failed (#454)", async () => {
  const {outcome} = await import("./e2e/vm.mjs");
  const {endedForMemory} = await import("./vm/docker.mjs");
  assert.equal(endedForMemory("low 0\nhigh 0\nmax 12\noom 3\noom_kill 2\noom_group_kill 0\n"), 2);
  assert.equal(endedForMemory(""), 0, "Docker without cgroup v2");
  assert.deepEqual(outcome(0, 0), {mark: "ok  "});
  assert.deepEqual(outcome(1, 0), {mark: "FAIL"});
  for (const code of [0, 1, 137]) {
    const {mark, why} = outcome(code, 2);
    assert.equal(mark, "????");
    assert.match(why, /^out of memory: the kernel ended 2 processes/);
  }
  assert.match(outcome(75, 0).why, /did not start/);
});

test("two runs and a desktop session fit into the VM, each with a limit (#454)", async () => {
  const vm = await import("./vm/docker.mjs");
  const args = vm.vmStartArgs(false, {cpus: 8, memory: 32 * 2 ** 30});
  const size = Number(args[args.indexOf("--memory") + 1]) * 1024;
  // The system and Docker need about 1 GB.
  assert.ok(vm.MAX_FIREFOXES * vm.RUN_MEMORY + vm.DESKTOP_MEMORY <= size - 1024);
  assert.ok(vm.FREE_MEMORY < vm.DESKTOP_MEMORY);
  assert.deepEqual(vm.memoryLimit(500), ["--memory", "500m", "--memory-swap", "500m"]);
  assert.match(read("tests/e2e/vm.mjs"), /memoryLimit\(RUN_MEMORY \* browsers\)/);
  assert.match(read("tests/desktop/desktop.mjs"), /memoryLimit\(DESKTOP_MEMORY\)/);
});

test("the harness never quits Firefox through BiDi, which starts a process for every unloaded tab (#454)", () => {
  const harness = read("tests/e2e/firefox.mjs");
  assert.doesNotMatch(harness.replace(/^ \*.*$/gm, ""), /browser\.close\(/);
  assert.match(harness, /await quit\(browser, inFirefox\);\n {6}pages\.server\.close\(\)/);
});
