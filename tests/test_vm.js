const test = require("node:test");
const assert = require("node:assert/strict");
const {spawnSync} = require("node:child_process");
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
  const {refuseOnMac} = await import("./e2e/guard.mjs");
  const override = value => ({platform: "darwin", env: {CT_A_PERSON_CHECKS_FIREFOX_ON_THIS_MAC: value}});
  refuseOnMac("x", {platform: "linux", env: {}});
  refuseOnMac("x", override("yes"));
  assert.throws(() => refuseOnMac("x", override("1")), /Linux VM/);
});

test("instructions run the harness only through the VM", () => {
  const skills = readdirSync(join(ROOT, ".agents/skills")).map(name => `.agents/skills/${name}/SKILL.md`);
  for (const file of ["AGENTS.md", "CONTRIBUTING.md", ...skills]) {
    assert.doesNotMatch(read(file), /node tests\/e2e\/drive\.mjs|node tests\/perf\/bench\.mjs run|colima start/, file);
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
