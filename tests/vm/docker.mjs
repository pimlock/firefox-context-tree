// Docker for the containers that run a real Firefox (tests/e2e/vm.mjs and tests/desktop). On macOS it is the one in a
// Colima VM of its own, so the user's default Colima profile, Docker context and containers are left alone. On Linux it
// is the local Docker.
import {execFile, spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {linkSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync} from "node:fs";
import {availableParallelism, homedir, totalmem} from "node:os";
import {dirname, join, resolve} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const VM_PROFILE = "ct-test";
/** The most scenario runs with a browser at once, and the most desktop sessions, over all checkouts. */
export const MAX_FIREFOXES = 2;
/**
 * The most memory, in MB, of a container with one browser, and of a desktop session. A run needs up to 1.3 GB and a session
 * about 1 GB, so what takes more has gone wrong. With these, two runs and a session fit into the VM's 12 GB, and what goes
 * wrong in one container does not end a process in another.
 */
export const RUN_MEMORY = 3500;
export const DESKTOP_MEMORY = 2500;
/** What must be free before a browser starts. */
export const FREE_MEMORY = 1500;
/** The exit code for a result that says nothing, as the kernel ended processes for memory. */
export const UNKNOWN = 3;

/** The options that limit a container's memory. Without swap, as the VM has none. */
export const memoryLimit = megabytes => ["--memory", `${megabytes}m`, "--memory-swap", `${megabytes}m`];

/** How many processes the kernel ended in a container for memory, from its cgroup's memory.events. */
export function endedForMemory(events) {
  return Number(/^oom_kill (\d+)$/m.exec(events)?.[1] ?? 0);
}

/** The same for a running container, or 0 when it can't be read. */
export async function readEndedForMemory(name) {
  return endedForMemory(await docker(["exec", name, "cat", "/sys/fs/cgroup/memory.events"]).catch(() => ""));
}

export const outOfMemory = count =>
  `out of memory: the kernel ended ${count === 1 ? "a process" : `${count} processes`} of this browser, so the result says nothing about the extension`;

const ON_MAC = process.platform === "darwin";
const run = promisify(execFile);
const missing = (tool, error) =>
  error.code === "ENOENT"
    ? new Error(`${tool} not found.${ON_MAC ? " Install it with: brew install colima docker" : ""}`)
    : error;

/** `{running, exists, socket}` of the VM. Throws when Colima is not installed. */
export async function vmStatus() {
  const colima = (...args) => run("colima", args).catch(error => Promise.reject(missing("colima", error)));
  try {
    const {stdout} = await colima("status", "--profile", VM_PROFILE, "--json");
    return {running: true, exists: true, socket: JSON.parse(stdout).docker_socket};
  } catch (error) {
    if (/not found/.test(error.message)) throw error;
    const {stdout} = await colima("list", "--json");
    const profiles = stdout.split("\n").filter(Boolean).map(JSON.parse);
    return {running: false, exists: profiles.some(({name}) => name === VM_PROFILE)};
  }
}

/** The arguments that start the VM. An existing one keeps its own size. */
export function vmStartArgs(exists, {cpus = availableParallelism(), memory = totalmem()} = {}) {
  const size = [
    ...["--cpus", String(Math.min(6, cpus))],
    ...["--memory", String(Math.min(12, Math.floor(memory / 2 ** 31)))],
    ...["--disk", "40"],
    // Checkouts are copied in, so the VM needs none of the user's folders.
    ...["--mount", "none", "--runtime", "docker", "--ssh-config=false"],
  ];
  return ["start", "--profile", VM_PROFILE, "--activate=false", ...(exists ? [] : size)];
}

let environment;

/** The environment for the docker command. With `start`, starts the VM when it is stopped, or creates it. */
export async function dockerEnv({start = false} = {}) {
  if (environment) return environment;
  if (!ON_MAC) return process.env;
  // DOCKER_CONTEXT would win over DOCKER_HOST, and the TLS settings belong to the user's own Docker.
  const {DOCKER_CONTEXT, DOCKER_TLS_VERIFY, DOCKER_CERT_PATH, DOCKER_TLS, ...rest} = process.env;
  let status = await vmStatus();
  if (!status.running) {
    if (!start) throw new Error(`The test VM (Colima profile ${VM_PROFILE}) is not running.`);
    await withLock("vm", async () => {
      status = await vmStatus();
      if (status.running) return;
      console.error(`${status.exists ? "Starting" : "Creating"} the test VM (Colima profile ${VM_PROFILE})…`);
      await quietly("colima", vmStartArgs(status.exists), rest);
      status = await vmStatus();
    });
  }
  environment = {...rest, DOCKER_HOST: status.socket};
  return environment;
}

/** Runs a long command, and shows the end of its output only if it fails. */
async function quietly(command, args, env, input) {
  await new Promise((done, fail) => {
    const child = spawn(command, args, {env, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"]});
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", data => (output += data));
    child.on("error", error => fail(missing(command, error)));
    child.on("close", code => {
      const end = output.trim().split("\n").slice(-30).join("\n");
      return code === 0 ? done() : fail(new Error(`${end}\n${command} ${args[0]} failed (${code})`));
    });
    if (input) {
      child.stdin.on("error", () => {});
      input.pipe(child.stdin);
    }
  });
}

/** Runs a docker command and returns its stdout, with `stderr` also its stderr. */
export async function docker(args, {start, stderr: both, ...options} = {}) {
  try {
    const env = await dockerEnv({start});
    const {stdout, stderr} = await run("docker", args, {maxBuffer: 64 * 1024 * 1024, env, ...options});
    return both ? stdout + stderr : stdout;
  } catch (error) {
    if (error.code === "ENOENT") throw missing("docker", error);
    throw new Error(String(error.stderr || error.message).trim());
  }
}

const alive = pid => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return error.code === "EPERM";
  }
};

/** One process on this computer at a time, for what checkouts share. A lock whose process is gone is taken over. */
export async function withLock(name, body, dir = join(homedir(), ".cache/context-tree-vm")) {
  mkdirSync(dir, {recursive: true});
  const file = join(dir, `${name}.lock`);
  // Linked or moved into place, so that the lock never exists without its process in it.
  const own = `${file}.${process.pid}`;
  for (let waited = false; !takeLock(file, own); waited = true) {
    if (!waited) console.error(`Waiting for process ${lockOwner(file) ?? "?"}, which has ${file}…`);
    await sleep(500);
  }
  try {
    return await body();
  } finally {
    rmSync(file, {force: true});
  }
}

const lockOwner = file => {
  try {
    return Number(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
};

function takeLock(file, own) {
  const takeover = `${file}.takeover`;
  const unlessThere = action => {
    try {
      action();
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      return false;
    }
  };
  writeFileSync(own, String(process.pid));
  try {
    if (unlessThere(() => linkSync(own, file))) return true;
    if (alive(lockOwner(file) ?? process.pid) || !unlessThere(() => mkdirSync(takeover))) return false;
    try {
      // Another process may have taken it over since the check above. From here on none can, so this one is still stale
      // when it is replaced.
      const owner = lockOwner(file);
      if (owner === undefined || alive(owner)) return false;
      renameSync(own, file);
      return true;
    } finally {
      rmdirSync(takeover);
    }
  } finally {
    rmSync(own, {force: true});
  }
}

/**
 * The tag of an image. It follows the content of `files` (paths from `root`) and `buildArgs`, so changing one of them
 * builds a new image, and checkouts with different files don't share one.
 */
export function imageTag({name, root, files, buildArgs = {}}) {
  const hash = createHash("sha256");
  for (const file of files.toSorted()) {
    hash
      .update(`${file}\0`)
      .update(readFileSync(join(root, file)))
      .update("\0");
  }
  if (Object.keys(buildArgs).length) hash.update(JSON.stringify(buildArgs));
  return `${name}:${hash.digest("hex").slice(0, 12)}`;
}

/** Builds the image unless it exists, and returns its tag. */
export async function ensureImage(image) {
  const {root, files, dockerfile = "Dockerfile", buildArgs = {}} = image;
  const tag = imageTag(image);
  const exists = async () => (await docker(["images", "--quiet", tag], {start: true})).trim();
  if (await exists()) return tag;
  await withLock("image", async () => {
    if (await exists()) return;
    console.error(`Building ${tag} (a few minutes the first time)…`);
    const tar = spawn("tar", ["--no-xattrs", "-cf", "-", "-C", root, ...files], {
      env: {...process.env, COPYFILE_DISABLE: "1"},
      stdio: ["ignore", "pipe", "inherit"],
    });
    const args = Object.entries(buildArgs).flatMap(([key, value]) => ["--build-arg", `${key}=${value}`]);
    await quietly("docker", ["build", "--tag", tag, "--file", dockerfile, ...args, "-"], await dockerEnv(), tar.stdout);
  });
  return tag;
}

/** Of `images`, those of the repositories of `current` that are neither one of `current` nor `used` by a container. */
export function oldImages(images, current, used) {
  const ours = new Set(current.map(tag => tag.split(":")[0]));
  return images.filter(tag => ours.has(tag.split(":")[0]) && !current.includes(tag) && !used.includes(tag));
}

/** Removes the old images of `current`'s repositories, and returns their tags. */
export async function removeOldImages(current) {
  const lines = async args => (await docker(args)).split("\n").filter(Boolean);
  return withLock("image", async () => {
    const images = await lines(["images", "--format", "{{.Repository}}:{{.Tag}}"]);
    const used = await lines(["ps", "--all", "--format", "{{.Image}}"]);
    const old = oldImages(images, current, used);
    // Without --force, Docker also refuses to remove an image that a container uses.
    if (old.length) await docker(["rmi", ...old]);
    return old;
  });
}
