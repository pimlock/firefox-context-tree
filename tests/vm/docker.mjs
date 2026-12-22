// Docker for the containers that run a real Firefox (tests/e2e/vm.mjs and tests/desktop). On macOS it is the one in a
// Colima VM of its own, so the user's default Colima profile, Docker context and containers are left alone. On Linux it
// is the local Docker.
import {execFile, spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdirSync, readFileSync, rmSync, statSync, writeFileSync} from "node:fs";
import {availableParallelism, homedir, totalmem} from "node:os";
import {dirname, join, resolve} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const VM_PROFILE = "ct-test";
/** The most scenario runs with a Firefox at once, and the most desktop sessions, over all checkouts. */
export const MAX_FIREFOXES = 2;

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
    if (!start) throw new Error(`The test VM (Colima profile ${VM_PROFILE}) is not running, so it has no containers.`);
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
  for (let waited = false; ; waited = true) {
    try {
      writeFileSync(file, String(process.pid), {flag: "wx"});
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    try {
      const pid = Number(readFileSync(file, "utf8"));
      // Without a number yet, its process is just writing it, unless that was long ago.
      if (pid ? !alive(pid) : Date.now() - statSync(file).mtimeMs > 10000) {
        rmSync(file, {force: true});
        continue;
      }
      if (!waited) console.error(`Waiting for process ${pid || "?"}, which has ${file}…`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await sleep(500);
  }
  try {
    return await body();
  } finally {
    rmSync(file, {force: true});
  }
}

/**
 * Builds the image `name` unless it exists, and returns its tag. The tag follows the content of `files` (paths from
 * `root`) and `buildArgs`, so changing one of them builds a new image, and checkouts with different files don't share one.
 */
export async function ensureImage({name, root, files, dockerfile = "Dockerfile", buildArgs = {}}) {
  const hash = createHash("sha256");
  for (const file of files.toSorted()) {
    hash
      .update(`${file}\0`)
      .update(readFileSync(join(root, file)))
      .update("\0");
  }
  if (Object.keys(buildArgs).length) hash.update(JSON.stringify(buildArgs));
  const tag = `${name}:${hash.digest("hex").slice(0, 12)}`;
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
