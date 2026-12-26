#!/usr/bin/env node
// The way to run the harness, the Chrome scenarios and the benchmark on a developer's computer: in a container with the
// browser. On macOS that container is in a Linux VM of its own (tests/vm/docker.mjs), because many Firefox launches make
// a Mac unusable.
import {execFile, execFileSync, spawn, spawnSync} from "node:child_process";
import {createHash, randomBytes} from "node:crypto";
import {existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync} from "node:fs";
import {basename, dirname, join, relative, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {parseArgs, promisify} from "node:util";
import {desktopImage} from "../desktop/desktop.mjs";
import {
  FREE_MEMORY,
  MAX_FIREFOXES,
  REPO_ROOT,
  RUN_MEMORY,
  UNKNOWN,
  VM_PROFILE,
  docker,
  dockerEnv,
  ensureImage,
  imageTag,
  memoryLimit,
  outOfMemory,
  readEndedForMemory,
  removeOldImages,
  vmStatus,
} from "../vm/docker.mjs";
import {baseline} from "./baseline.mjs";

const LABEL = "context-tree-e2e";
const BROWSERS = {
  firefox: {folder: "tests/e2e", image: harnessImage, prepare: "/opt/e2e/prepare.sh"},
  chrome: {folder: "tests/chrome", image: chromeImage, prepare: "/opt/e2e/prepare-chrome.sh"},
};
// Long enough for the slowest scenario on a busy VM. A run that hangs would keep its place for good.
const RUN_SECONDS = 900;
// How long a run that has a place waits for memory, and its exit code when there is still too little.
const MEMORY_SECONDS = 300;
const NO_MEMORY = 75;
// A full benchmark takes about 7 minutes, and with a reference a bit more than twice that.
const BENCH_SECONDS = 3600;
const HOME = "/home/agent";

const USAGE = `Usage:
  node tests/e2e/vm.mjs doctor                           # what is missing; ends with a start of Firefox in the VM
  node tests/e2e/vm.mjs run <scenario>... [options]      # paths, or names from tests/e2e/scenarios
  node tests/e2e/vm.mjs run --all [options]              # every scenario in tests/e2e/scenarios
  node tests/e2e/vm.mjs run --browser chrome <scenario>...|--all [--out DIR] [--repeat N]
                                                         # the same for tests/chrome/scenarios, in Chromium
  node tests/e2e/vm.mjs shot <extension-page> [--width N --height N] [options]
  node tests/e2e/vm.mjs baseline [git-ref] --out DIR     # extract <ref>'s extension/ (default origin/main)
  node tests/e2e/vm.mjs bench [--sizes 100,400,1000] [--repeats 5] [--extension DIR] [--reference DIR] [--out FILE]
  node tests/e2e/vm.mjs clean                            # remove old images of the harness, Chrome and the desktop

Options for run/shot:
  --out DIR          where screenshots and report.json go (default: tests/e2e/artifacts/<name>, with
                     --browser chrome tests/chrome/artifacts/<name>). With more than one run, each gets a
                     folder in it: <name>, or <name>-<n> with --repeat
  --extension DIR    load another checkout's extension/ folder, e.g. a PR worktree or a baseline
  --locale CODE      render the extension in another locale, e.g. pl
  --pref KEY=VALUE   extra Firefox pref, repeatable
  --repeat N         run each scenario N times
  --jobs N           run N scenarios at once, at most ${MAX_FIREFOXES} (default 1)

Runs this checkout, with uncommitted changes, in a container that is removed at the end. A scenario from outside the
checkout, or one that git ignores, is copied in with the .mjs, .js and .json files next to it. At most ${MAX_FIREFOXES} runs over
all checkouts have a browser at the same time; others wait. On macOS the containers are in a Colima VM of their own
(profile ${VM_PROFILE}), which starts when needed; \`colima stop ${VM_PROFILE}\` stops it. \`clean\` keeps this checkout's images and
those a container uses. Another checkout that needs a removed one builds it again.

A run waits until the VM has ${FREE_MEMORY} MB free, and its container gets at most ${RUN_MEMORY} MB for each job. When the kernel ended
a process of its browser for memory, its result is unknown (????), not a failure: run it again. The exit code is then
${UNKNOWN}, or 1 if another run failed.`;

const OPTIONS = {
  all: {type: "boolean", default: false},
  browser: {type: "string", default: "firefox"},
  out: {type: "string"},
  extension: {type: "string"},
  locale: {type: "string"},
  pref: {type: "string", multiple: true, default: []},
  repeat: {type: "string", default: "1"},
  jobs: {type: "string", default: "1"},
  width: {type: "string"},
  height: {type: "string"},
  sizes: {type: "string"},
  repeats: {type: "string"},
  reference: {type: "string"},
  help: {type: "boolean", short: "h", default: false},
};
const ALLOWED = {
  doctor: [],
  run: ["all", "browser", "out", "extension", "locale", "pref", "repeat", "jobs"],
  shot: ["out", "extension", "locale", "pref", "width", "height"],
  baseline: ["out"],
  clean: [],
  bench: ["sizes", "repeats", "extension", "reference", "out"],
};

function count(option, text, most = Infinity) {
  const value = /^\d+$/.test(text) ? Number(text) : 0;
  if (value < 1 || value > most) {
    throw new Error(`--${option} takes a whole number from 1${most < Infinity ? ` to ${most}` : ""}, got "${text}"`);
  }
  return value;
}

/** The runs of `run`: `{name, file, out}` with absolute paths. */
export function planRuns(targets, {all = false, browser = "firefox", out, repeat = 1} = {}) {
  const folder = join(REPO_ROOT, BROWSERS[browser].folder);
  const scenarios = join(folder, "scenarios");
  if (all === targets.length > 0) throw new Error("run needs scenarios, or --all");
  const files = all
    ? readdirSync(scenarios)
        .filter(file => file.endsWith(".mjs"))
        .sort()
        .map(file => join(scenarios, file))
    : targets.map(target => {
        const file = [resolve(target), join(scenarios, `${target}.mjs`)].find(
          path => /\.m?js$/.test(path) && existsSync(path),
        );
        if (!file) throw new Error(`No scenario ${target}`);
        return file;
      });
  const single = files.length * repeat === 1;
  const names = files.map(file => basename(file).replace(/\.m?js$/, ""));
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice) throw new Error(`Two scenarios are named ${twice}, so their results would overwrite each other`);
  return files.flatMap((file, index) =>
    Array.from({length: repeat}, (_, i) => {
      const name = repeat > 1 ? `${names[index]}-${i + 1}` : names[index];
      return {name, file, out: resolve(out && single ? out : join(out ?? join(folder, "artifacts"), name))};
    }),
  );
}

const mise = readFileSync(join(REPO_ROOT, "mise.toml"), "utf8");
const version = pattern => mise.match(pattern)[1];

/** The image's files are in tests/, which also has large ignored folders, so only these are sent to Docker. */
function harnessImage() {
  const own = readdirSync(join(REPO_ROOT, "tests/e2e/image")).map(file => `e2e/image/${file}`);
  return {
    name: LABEL,
    root: join(REPO_ROOT, "tests"),
    dockerfile: "e2e/image/Dockerfile",
    files: [...own, "desktop/image/install_firefox.sh", "desktop/image/firefox.sha256"],
    buildArgs: {
      NODE_VERSION: version(/^node = "([^"]+)"/m),
      RUST_VERSION: version(/^rust = \{ version = "([^"]+)"/m),
      UV_VERSION: version(/^uv = "([^"]+)"/m),
    },
  };
}

function chromeImage() {
  const own = readdirSync(join(REPO_ROOT, "tests/chrome/image")).map(file => `chrome/image/${file}`);
  return {
    name: "context-tree-chrome",
    root: join(REPO_ROOT, "tests"),
    dockerfile: "chrome/image/Dockerfile",
    files: [...own, "e2e/image/prepare.sh", "e2e/image/with-firefox.sh"],
    buildArgs: {
      NODE_VERSION: version(/^node = "([^"]+)"/m),
      RUST_VERSION: version(/^rust = \{ version = "([^"]+)"/m),
    },
  };
}

/**
 * Where a scenario is in the container, given the files of the checkout that are copied in: `{target}`, or for any other
 * file `{target, from, to}` with the folder to copy.
 */
export function placeScenario(file, copied) {
  const path = relative(REPO_ROOT, file);
  if (copied.has(path)) return {target: path};
  const from = dirname(file);
  const to = `${HOME}/scenarios/${createHash("sha256").update(from).digest("hex").slice(0, 8)}`;
  return {target: `${to}/${basename(file)}`, from, to};
}

/** Puts this computer's paths in place of the container's. `folders` has more of them, as `[inside, outside]`. */
export function toHost(text, folders) {
  return [...folders, [`${HOME}/repo`, REPO_ROOT]].reduce((seen, [from, to]) => seen.replaceAll(from, to), text);
}

/** Runs `body` with a container that has this checkout in it, and removes the container however that ends. */
async function withContainer(body, {image, prepare, browsers = 1} = BROWSERS.firefox) {
  const tag = await ensureImage(image());
  const env = await dockerEnv();
  const name = `ct-e2e-vm-${process.pid}-${randomBytes(3).toString("hex")}`;
  const remove = () => spawnSync("docker", ["rm", "--force", "--volumes", name], {env, stdio: "ignore"});
  const interrupted = signal => {
    console.error(`\n${signal}: removing the container…`);
    remove();
    process.exit(130);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, interrupted);

  // The container lives as long as this process holds its input open, so it goes away even after a kill -9.
  // Detached, so that Ctrl+C reaches only this process, which then cleans up.
  const holder = spawn(
    "docker",
    [
      ...["run", "--rm", "--interactive", "--init", "--name", name, "--label", `${LABEL}=${REPO_ROOT}`],
      ...memoryLimit(RUN_MEMORY * browsers),
      ...["--shm-size", "2g", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"],
      ...["--volume", "context-tree-e2e-cache:/cache"],
      ...[tag, "sh", "-c", "echo ready; exec cat >/dev/null"],
    ],
    {env, detached: true, stdio: ["pipe", "pipe", "inherit"]},
  );
  holder.stdin.on("error", () => {});
  try {
    await new Promise((done, fail) => {
      holder.stdout.once("data", done);
      holder.once("error", fail);
      holder.once("exit", code => fail(new Error(`The container did not start (${code})`)));
    });
    // What git would commit now, plus what is not committed yet.
    const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const present = [...new Set(files.split("\0"))].filter(file => file && existsSync(join(REPO_ROOT, file)));
    const container = {
      name,
      /** The checkout's files in the container. */
      files: new Set(present),
      /** Runs a command and returns its exit code. Without `onOutput`, its stdout goes to stderr. */
      exec: (args, onOutput) =>
        new Promise((done, fail) => {
          const child = spawn("docker", ["exec", "--env", "CT_EXTRA_PREFS", name, ...args], {
            env,
            stdio: ["ignore", onOutput ? "pipe" : 2, 2],
          });
          child.stdout?.setEncoding("utf8").on("data", onOutput);
          child.once("error", fail);
          child.once("close", done);
        }),
      /** Copies `files`, relative to `from`, into the folder `to`. */
      copyIn: (from, files, to) =>
        new Promise((done, fail) => {
          const tar = spawn("tar", ["--no-xattrs", "-cf", "-", "-C", from, "--null", "-T", "-"], {
            env: {...process.env, COPYFILE_DISABLE: "1"},
            stdio: ["pipe", "pipe", "inherit"],
          });
          const command = 'mkdir -p "$1" && exec tar -x -C "$1"';
          const untar = spawn("docker", ["exec", "--interactive", name, "sh", "-c", command, "sh", to], {
            env,
            stdio: ["pipe", "inherit", "inherit"],
          });
          tar.stdout.pipe(untar.stdin);
          untar.stdin.on("error", () => {});
          let failed = false;
          tar.once("error", fail).once("exit", code => (failed ||= code !== 0));
          untar.once("error", fail);
          untar.once("close", code =>
            code || failed ? fail(new Error(`Could not copy ${from} into the container`)) : done(),
          );
          tar.stdin.end(files.join("\0"));
        }),
      copyOut: async (from, to) => {
        mkdirSync(to, {recursive: true});
        await docker(["cp", "--quiet", `${name}:${from}/.`, to]);
      },
    };
    await container.copyIn(REPO_ROOT, present, `${HOME}/repo`);
    if (await container.exec([prepare])) throw new Error("Could not prepare the harness (see above)");
    return await body(container);
  } finally {
    holder.stdin.end();
    remove();
    for (const signal of signals) process.off(signal, interrupted);
  }
}

/** Copies another extension/ in, and returns the option for it. */
async function extensionOption(container, extension, option = "extension") {
  if (!extension) return [];
  await container.copyIn(resolve(extension), ["."], `${HOME}/${option}`);
  return [`--${option}`, `${HOME}/${option}`];
}

function checkExtension(extension) {
  if (extension && !existsSync(join(resolve(extension), "manifest.json"))) {
    throw new Error(`No manifest.json in ${resolve(extension)}`);
  }
}

// Waits for free memory, then says that the command starts. The place that the run has by then keeps others out.
const START = `
  tries=0
  while [ "$(awk '/^MemAvailable:/ {print int($2 / 1024)}' /proc/meminfo)" -lt ${FREE_MEMORY} ]; do
    [ "$tries" -gt 0 ] || echo "Waiting: the VM has less than ${FREE_MEMORY} MB of free memory…" >&2
    tries=$((tries + 1))
    [ "$tries" -le ${MEMORY_SECONDS / 2} ] || exit ${NO_MEMORY}
    sleep 2
  done
  echo started
  exec "$@"`;

/** The mark of a run in the list: a run that lost a process to memory says nothing, also when it passed. */
export function outcome(code, ended) {
  if (code === NO_MEMORY) return {mark: "????", why: "out of memory: the VM had none free, so it did not start"};
  if (ended) return {mark: "????", why: outOfMemory(ended)};
  return {mark: code ? "FAIL" : "ok  "};
}

/**
 * Runs the drive.mjs of `folder` in the container for each run, `jobs` at a time, and returns the names of the runs that
 * failed and of those whose result is unknown.
 */
async function drive(container, runs, {command, folder = "tests/e2e", jobs = 1, options, extension}) {
  const checkout = resolve(extension ?? join(REPO_ROOT, "extension"));
  const alone = runs.length === 1;
  const failed = [];
  const unknown = [];
  const queue = [...runs];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const {name, out} = next;
      const inside = `${HOME}/out/${name}`;
      const {target, from, to} = command === "run" ? placeScenario(next.file, container.files) : {target: next.file};
      if (from) {
        const beside = readdirSync(from).filter(file => /\.(m?js|json)$/.test(file));
        await container.copyIn(from, beside, to);
      }
      const folders = [[inside, out], [`${HOME}/extension`, checkout], ...(from ? [[to, from]] : [])];
      let output = "";
      let started = Date.now();
      // With two jobs, both runs that share the container get the mark.
      const before = await readEndedForMemory(container.name);
      const code = await container.exec(
        [
          ...["/opt/e2e/with-firefox.sh", String(MAX_FIREFOXES), "one", String(RUN_SECONDS)],
          ...["sh", "-c", START, "sh"],
          ...["node", `${folder}/drive.mjs`, command, target, "--out", inside, ...options],
        ],
        text => {
          if (!output) started = Date.now();
          output += text;
        },
      );
      output = toHost(output.replace("started\n", ""), folders);
      if (code === 124 || code === 137) output += `\nStopped after ${RUN_SECONDS} s\n`;
      const {mark, why} = outcome(code, (await readEndedForMemory(container.name)) - before);
      const report = `${out}/report.json`;
      await container.copyOut(inside, out).catch(() => {});
      if (existsSync(report)) {
        const seen = JSON.parse(readFileSync(report, "utf8"));
        const where = {scenario: next.file ?? seen.scenario, extension: checkout, outDir: out};
        const result = why ? {ok: null, unknown: why} : {};
        writeFileSync(report, `${JSON.stringify({...seen, ...where, ...result}, null, 2)}\n`);
      }
      const seconds = Math.round((Date.now() - started) / 1000);
      if (why) unknown.push(name);
      else if (code) failed.push(name);
      if (why) output = output.replace(/^FAIL /m, "???? ");
      if (alone || code) process.stdout.write(output);
      if (!alone || why) console.log(`${mark} ${name} (${seconds} s)${why ? `: ${why}` : ""}`);
    }
  };
  await Promise.all(Array.from({length: jobs}, worker));
  return {failed, unknown, code: failed.length ? 1 : unknown.length ? UNKNOWN : 0};
}

async function run(targets, values) {
  const {folder, ...browser} = BROWSERS[values.browser];
  const runs = planRuns(targets, {...values, repeat: count("repeat", values.repeat)});
  const jobs = count("jobs", values.jobs, MAX_FIREFOXES);
  checkExtension(values.extension);
  const setup = {...browser, browsers: jobs};
  return withContainer(async container => {
    const options = [...(await extensionOption(container, values.extension)), ...driveOptions(values)];
    const how = {command: "run", folder, jobs, options, extension: values.extension};
    const {failed, unknown, code} = await drive(container, runs, how);
    if (runs.length > 1) {
      console.log(`${runs.length - failed.length - unknown.length} of ${runs.length} runs passed.`);
      if (failed.length) console.log(`Failed: ${failed.sort().join(" ")}`);
    }
    if (unknown.length) console.log(`Unknown, run again: ${unknown.sort().join(" ")}`);
    return code;
  }, setup);
}

const driveOptions = ({locale, pref}) => [
  ...(locale ? ["--locale", locale] : []),
  ...pref.flatMap(pair => ["--pref", pair]),
];

async function shot([page], values) {
  if (!page) throw new Error("shot needs an extension page, e.g. sidebar.html");
  checkExtension(values.extension);
  const name = `shot-${page.replace(/\W+/g, "-")}`;
  const out = resolve(values.out ?? join(REPO_ROOT, "tests/e2e/artifacts", name));
  return withContainer(async container => {
    const size = ["width", "height"].flatMap(side => (values[side] ? [`--${side}`, values[side]] : []));
    const options = [...(await extensionOption(container, values.extension)), ...driveOptions(values), ...size];
    const runs = [{name, file: page, out}];
    return (await drive(container, runs, {command: "shot", options, extension: values.extension})).code;
  });
}

async function bench(values) {
  checkExtension(values.extension);
  checkExtension(values.reference);
  const extension = resolve(values.extension ?? join(REPO_ROOT, "extension"));
  const time = new Date().toISOString().replace(/[:.]/g, "-");
  const out = resolve(values.out ?? join(REPO_ROOT, "tests/e2e/artifacts/perf", `result-${time}.json`));
  const setup = {...BROWSERS.firefox, browsers: MAX_FIREFOXES};
  return withContainer(async container => {
    const options = [
      ...(await extensionOption(container, values.extension)),
      ...(await extensionOption(container, values.reference, "reference")),
    ];
    for (const option of ["sizes", "repeats"]) if (values[option]) options.push(`--${option}`, values[option]);
    const others = (await docker(["ps", "--format", "{{.Names}}"])).split("\n").filter(Boolean);
    if (others.length > 1) {
      console.error(
        `Other containers run too, so expect noise: ${others.filter(n => n !== container.name).join(", ")}`,
      );
    }
    const inside = `${HOME}/out/bench/result.json`;
    const code = await container.exec(
      [
        ...["/opt/e2e/with-firefox.sh", String(MAX_FIREFOXES), "all", String(BENCH_SECONDS)],
        ...["node", "tests/perf/bench.mjs", "run", "--out", inside, ...options],
      ],
      text => process.stdout.write(text.replaceAll(inside, out)),
    );
    const ended = await readEndedForMemory(container.name);
    if (ended) {
      console.error(outOfMemory(ended));
      return UNKNOWN;
    }
    if (code === 124 || code === 137) console.error(`Stopped after ${BENCH_SECONDS} s`);
    if (code) return 1;
    const result = JSON.parse(await docker(["exec", container.name, "cat", inside]));
    // The container has no git repository, so the commit is filled in here.
    const git = async (...args) =>
      (await promisify(execFile)("git", ["-C", extension, ...args]).catch(() => null))?.stdout.trim() ?? null;
    const status = await git("status", "--porcelain", "--", ".");
    Object.assign(result.env, {
      commit: await git("rev-parse", "HEAD"),
      dirty: status === null ? null : status !== "",
      extension,
      runner: "vm",
    });
    mkdirSync(dirname(out), {recursive: true});
    writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }, setup);
}

async function clean() {
  const removed = await removeOldImages([harnessImage(), chromeImage(), desktopImage()].map(imageTag));
  console.log(removed.length ? `Removed ${removed.join(" ")}` : "No old images");
  return 0;
}

async function doctor() {
  let ok = true;
  const check = async (name, body) => {
    try {
      console.log(`ok   ${name}: ${await body()}`);
    } catch (error) {
      ok = false;
      console.log(`FAIL ${name}: ${error.message}`);
    }
  };
  await check("docker command", async () => {
    const {stdout} = await promisify(execFile)("docker", ["--version"]).catch(error => {
      throw error.code === "ENOENT" ? new Error("missing; on macOS: brew install docker") : error;
    });
    return stdout.trim();
  });
  if (process.platform === "darwin") {
    await check("VM", async () => {
      const {running, exists} = await vmStatus();
      const state = running ? "running" : exists ? "stopped, starting it now" : "not there yet, creating it now";
      return `Colima profile ${VM_PROFILE}, ${state}`;
    });
  }
  if (!ok) return 1;
  await check("Docker", async () => {
    const info = await docker(["info", "--format", "{{.NCPU}} CPUs, {{.MemTotal}}"], {start: true});
    const [cpus, memory] = info.trim().split(", ");
    return `${cpus}, ${Math.round(memory / 2 ** 30)} GB`;
  });
  if (!ok) return 1;
  await check("image", () => ensureImage(harnessImage()));
  if (!ok) return 1;
  return withContainer(async container => {
    const free = await docker(["exec", container.name, "df", "--output=avail", "-h", "/cache"]);
    console.log(`ok   free disk space: ${free.trim().split("\n").pop().trim()}`);
    return container.exec(
      [
        ...["/opt/e2e/with-firefox.sh", String(MAX_FIREFOXES), "one", String(RUN_SECONDS)],
        ...["node", "tests/e2e/drive.mjs", "doctor"],
      ],
      text => process.stdout.write(text),
    );
  });
}

async function main() {
  const {
    values,
    positionals: [command, ...args],
  } = parseArgs({allowPositionals: true, options: OPTIONS});
  if (values.help || !Object.hasOwn(ALLOWED, command ?? "")) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  for (const [option, {default: standard}] of Object.entries(OPTIONS)) {
    const given = values[option] !== undefined && String(values[option]) !== String(standard);
    if (given && !ALLOWED[command].includes(option)) throw new Error(`${command} has no --${option}`);
  }
  if (!Object.hasOwn(BROWSERS, values.browser))
    throw new Error(`--browser takes ${Object.keys(BROWSERS).join(" or ")}`);
  if (values.browser === "chrome") {
    // Chromium has the one screen of its container, so the runs can't share it.
    const other = ["extension", "locale", "jobs"].find(option => values[option] !== OPTIONS[option].default);
    if (other ?? values.pref.length) throw new Error(`--browser chrome has no --${other ?? "pref"}`);
    return run(args, values);
  }
  values.extension ??= ALLOWED[command].includes("extension") ? process.env.CT_EXTENSION_DIR : undefined;
  if (command === "doctor") return doctor();
  if (command === "clean") return clean();
  if (command === "run") return run(args, values);
  if (command === "shot") return shot(args, values);
  if (command === "bench") return bench(values);
  return baseline(REPO_ROOT, args[0], values.out);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main().catch(error => {
    console.error(error.message);
    return 1;
  });
}
