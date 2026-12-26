#!/usr/bin/env node
import {randomBytes} from "node:crypto";
import {existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync} from "node:fs";
import {basename, dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import {
  DESKTOP_MEMORY,
  FREE_MEMORY,
  MAX_FIREFOXES,
  REPO_ROOT,
  UNKNOWN,
  VM_PROFILE,
  docker,
  ensureImage,
  memoryLimit,
  outOfMemory,
  readEndedForMemory,
} from "../vm/docker.mjs";

export {REPO_ROOT};
const IMAGE_DIR = join(REPO_ROOT, "tests/desktop/image");
const LABEL = "context-tree-desktop";
const BUTTONS = {left: "1", middle: "2", right: "3"};
const SCROLL = {up: "4", down: "5", left: "6", right: "7"};

const USAGE = `Usage: node tests/desktop/desktop.mjs <command> [--name SESSION]
  start [--extension DIR] [--size WxH] [--view]   start a fresh Firefox with the extension loaded
  stop                                            remove the session and its profile
  list                                            show running sessions
  screenshot FILE.png                             save the whole screen
  ui [TEXT]                                       list visible elements: center, role, name, [states]
  click X Y | click --on NAME [--role ROLE]       [--button left|middle|right] [--double] [--modifiers ctrl+shift]
  move X Y                                        move the pointer (hover)
  drag X1 Y1 X2 Y2
  scroll X Y up|down|left|right [STEPS]
  type TEXT
  key COMBO...                                    e.g. key ctrl+shift+comma, key Down Down Return
  open URL                                        open a tab; http://localhost:8000/a?title=A serves a page titled A
  wait --on NAME [--role ROLE] [--state focused|selected|checked|expanded] [--count N] [--timeout SECONDS]
  logs                                            output of Firefox and the desktop

--name defaults to this checkout's folder name, so each worktree has its own session.
--on matches the whole accessible name. --view prints a local URL for watching the desktop.
On macOS the containers are in the Colima VM of tests/e2e/vm.mjs (profile ${VM_PROFILE}), which starts when needed. At most
${MAX_FIREFOXES} sessions run at once, over all checkouts.`;

const sleep = ms => new Promise(done => setTimeout(done, ms));

export function containerName(name = basename(REPO_ROOT)) {
  const slug = name.replace(/[^a-zA-Z0-9_.-]+/g, "-");
  if (!/[a-zA-Z0-9]/.test(slug)) throw new Error(`Invalid session name "${name}"`);
  return `ct-desktop-${slug}`;
}

export function matching(elements, {on, role, state}) {
  return elements.filter(
    item => item.name === on && (!role || item.role === role) && (!state || item.states.includes(state)),
  );
}

export function onlyMatch(elements, target) {
  const found = matching(elements, target);
  const label = `"${target.on}"${target.role ? ` (${target.role})` : ""}`;
  if (found.length === 0) throw new Error(`No visible element named ${label}`);
  if (found.length > 1) {
    throw new Error(`${found.length} elements named ${label}; add --role or click coordinates:\n${format(found)}`);
  }
  return found[0];
}

export function format(elements) {
  return elements
    .map(({x, y, role, name, states}) => `${x},${y}\t${role}\t${name}${states.length ? `\t[${states.join(" ")}]` : ""}`)
    .join("\n");
}

function integers(values, count) {
  if (values.length !== count || values.some(value => !/^\d+$/.test(String(value)))) {
    throw new Error(`Expected ${count} whole-number screen coordinates, got "${values.join(" ")}"`);
  }
  return values.map(String);
}

function choice(options, value) {
  if (!Object.hasOwn(options, value)) throw new Error(`Expected ${Object.keys(options).join(", ")}, got "${value}"`);
  return options[value];
}

export function desktopImage() {
  const files = readdirSync(IMAGE_DIR, {withFileTypes: true}).filter(entry => entry.isFile());
  return {name: LABEL, root: IMAGE_DIR, files: files.map(entry => entry.name)};
}

export function connect(name) {
  const container = containerName(name);
  const exec = (args, options) => docker(["exec", container, ...args], options);
  const xdotool = (...args) => exec(["xdotool", ...args]);
  // Fails when the extension file in the profile, which an update replaces, is not the build copied in.
  // A temporary add-on loaded through about:debugging is not in the profile, so this does not notice it.
  const observe = async (command, options) => {
    try {
      const result = await exec(["sh", "-c", `python3 /opt/desktop/check_build.py && exec ${command}`], options);
      const ended = await readEndedForMemory(container);
      if (ended) throw new Error(outOfMemory(ended));
      return result;
    } catch (error) {
      // Without its Firefox the container ends.
      if (await wasEnded()) throw new Error(outOfMemory(1));
      throw error;
    }
  };
  const wasEnded = async () =>
    (await docker(["inspect", "--format", "{{.State.OOMKilled}}", container]).catch(() => "")).trim() === "true";

  const desktop = {
    container,

    /** Visible elements of Firefox and the extension: `{role, name, x, y, width, height, states}`. */
    async ui() {
      return JSON.parse(await observe("python3 /opt/desktop/ui.py"));
    },

    /** Waits until elements with this exact name are visible: at least one, or exactly `count`. */
    async waitFor({on, role, state, count, timeout = 15}) {
      const deadline = Date.now() + timeout * 1000;
      for (;;) {
        const found = matching(await desktop.ui(), {on, role, state});
        if (count === undefined ? found.length > 0 : found.length === count) return found;
        if (Date.now() > deadline) {
          const what = [`"${on}"`, role && `(${role})`, state && `[${state}]`].filter(Boolean).join(" ");
          throw new Error(`Timed out waiting for ${count ?? "any"} ${what}; found ${found.length}`);
        }
        await sleep(200);
      }
    },

    async click({x, y, on, role, button = "left", double = false, modifiers}) {
      const code = choice(BUTTONS, button);
      if (on !== undefined) {
        await desktop.waitFor({on, role});
        ({x, y} = onlyMatch(await desktop.ui(), {on, role}));
      }
      const keys = modifiers ? modifiers.split("+") : [];
      await xdotool("mousemove", "--sync", ...integers([x, y], 2));
      if (keys.length) await xdotool("keydown", ...keys);
      try {
        await xdotool("click", ...(double ? ["--repeat", "2", "--delay", "80"] : []), code);
      } finally {
        if (keys.length) await xdotool("keyup", ...keys);
      }
    },

    move: (x, y) => xdotool("mousemove", ...integers([x, y], 2)),

    /** Moves in steps, because Firefox starts a drag only after the pointer has travelled. */
    async drag(...points) {
      const [x1, y1, x2, y2] = integers(points, 4).map(Number);
      await xdotool("mousemove", String(x1), String(y1), "mousedown", "1");
      try {
        for (let step = 1; step <= 10; step += 1) {
          const at = (from, to) => String(Math.round(from + ((to - from) * step) / 10));
          await xdotool("mousemove", at(x1, x2), at(y1, y2), "sleep", "0.05");
        }
        await sleep(200);
      } finally {
        await xdotool("mouseup", "1");
      }
    },

    async scroll(x, y, direction, steps = 3) {
      const code = choice(SCROLL, direction);
      await xdotool("mousemove", ...integers([x, y], 2), "click", "--repeat", ...integers([steps], 1), code);
    },

    type: text => xdotool("type", "--delay", "30", "--", text),
    key: (...combos) => xdotool("key", "--delay", "60", "--", ...combos),
    open: url => exec(["firefox", "--profile", "/home/agent/profile", "--new-tab", url]),

    async screenshot(file) {
      const path = resolve(file);
      const png = await observe("maim", {encoding: "buffer"});
      mkdirSync(dirname(path), {recursive: true});
      writeFileSync(path, png);
      return path;
    },

    /** Removes the session. If it ran out of memory, says so and has this process exit with UNKNOWN. */
    async stop() {
      const ended = (await readEndedForMemory(container)) || Number(await wasEnded());
      if (ended) {
        console.error(`???? ${outOfMemory(ended)}. Run it again.`);
        process.once("exit", () => {
          process.exitCode = UNKNOWN;
        });
      }
      return docker(["rm", "--force", "--volumes", container]);
    },
  };
  return desktop;
}

export async function start({name, extension = join(REPO_ROOT, "extension"), size = "1280x800", view = false} = {}) {
  const source = resolve(extension);
  if (!existsSync(join(source, "manifest.json"))) throw new Error(`No manifest.json in ${source}`);
  if (!/^\d{3,4}x\d{3,4}$/.test(size)) throw new Error(`--size expects WIDTHxHEIGHT, got "${size}"`);
  const desktop = connect(name);
  const {container} = desktop;
  const format = ["--filter", `label=${LABEL}`, "--format", "{{.State}} {{.Names}}"];
  const sessions = (await docker(["ps", "--all", ...format], {start: true})).split("\n").filter(Boolean);
  if (sessions.some(line => line.split(" ")[1] === container)) {
    throw new Error(`${container} already exists. Stop it first, or pass another --name.`);
  }
  const running = sessions.filter(line => line.startsWith("running ")).map(line => line.split(" ")[1]);
  if (running.length >= MAX_FIREFOXES) {
    throw new Error(
      `At most ${MAX_FIREFOXES} sessions can run, and these do: ${running.join(", ")}. Wait for one to stop.`,
    );
  }
  const tag = await ensureImage(desktopImage());
  const memory = await docker(["run", "--rm", "--entrypoint", "cat", tag, "/proc/meminfo"]);
  const free = Math.floor(/^MemAvailable:\s+(\d+)/m.exec(memory)[1] / 1024);
  if (free < FREE_MEMORY) {
    throw new Error(
      `A session needs ${FREE_MEMORY} MB of free memory, and there are ${free} MB. Wait for a run to end.`,
    );
  }
  // VNC uses only the first 8 characters of a password.
  const password = view ? randomBytes(4).toString("hex") : "";
  await docker([
    "create",
    "--name",
    container,
    "--label",
    `${LABEL}=${source}`,
    "--init",
    "--shm-size",
    "1g",
    ...memoryLimit(DESKTOP_MEMORY),
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--env",
    `SCREEN_SIZE=${size}`,
    ...(view ? ["--env", `VIEW_PASSWORD=${password}`, "--publish", "127.0.0.1::6080"] : []),
    tag,
  ]);
  // Copied rather than mounted: the container cannot change the checkout, and remote Docker hosts work too.
  try {
    await docker(["cp", "--quiet", `${source}/.`, `${container}:/extension`]);
    await docker(["start", container]);
  } catch (error) {
    await desktop.stop();
    throw error;
  }
  const deadline = Date.now() + 60000;
  for (;;) {
    let problem = "";
    const elements = await desktop.ui().catch(error => {
      problem = `${error.message}\n`;
      return [];
    });
    if (elements.some(item => item.role === "tree")) break;
    if (Date.now() > deadline) {
      const logs = await docker(["logs", "--tail", "20", container]).catch(() => "");
      await desktop.stop();
      throw new Error(
        `The extension's sidebar did not appear within 60 s, so the session was removed.\n${problem}${logs}`,
      );
    }
    await sleep(500);
  }
  if (view) {
    const address = (await docker(["port", container, "6080/tcp"])).trim().split("\n")[0];
    desktop.viewUrl = `http://${address}/vnc.html?autoconnect=1&resize=scale#password=${password}`;
  }
  return desktop;
}

async function main() {
  const {
    values,
    positionals: [command, ...args],
  } = parseArgs({
    allowPositionals: true,
    options: {
      name: {type: "string"},
      extension: {type: "string"},
      size: {type: "string"},
      view: {type: "boolean"},
      on: {type: "string"},
      role: {type: "string"},
      button: {type: "string"},
      double: {type: "boolean"},
      modifiers: {type: "string"},
      state: {type: "string"},
      count: {type: "string"},
      timeout: {type: "string"},
      help: {type: "boolean", short: "h"},
    },
  });
  if (values.help || !command) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const need = (count, what) => {
    if (args.length < count) throw new Error(`${command} needs ${what}`);
  };
  const desktop = connect(values.name);
  switch (command) {
    case "start": {
      const started = await start(values);
      console.log(`started ${started.container}${started.viewUrl ? `\nwatch: ${started.viewUrl}` : ""}`);
      break;
    }
    case "stop":
      await desktop.stop();
      break;
    case "list":
      console.log(
        (
          await docker([
            "ps",
            "--all",
            "--filter",
            `label=${LABEL}`,
            "--format",
            `{{.Names}}\t{{.Status}}\t{{.Label "${LABEL}"}}`,
          ])
        ).trim() || "No sessions",
      );
      break;
    case "screenshot":
      need(1, "a file name");
      console.log(await desktop.screenshot(args[0]));
      break;
    case "ui": {
      const text = args.join(" ").toLowerCase();
      const lines = format(await desktop.ui()).split("\n");
      console.log(lines.filter(line => line.toLowerCase().includes(text)).join("\n"));
      break;
    }
    case "click":
      if (values.on === undefined) need(2, "X Y or --on NAME");
      await desktop.click({...values, x: args[0], y: args[1]});
      break;
    case "move":
      await desktop.move(...args);
      break;
    case "drag":
      await desktop.drag(...args);
      break;
    case "scroll":
      need(3, "X Y DIRECTION");
      await desktop.scroll(...args);
      break;
    case "type":
      need(1, "text");
      await desktop.type(args.join(" "));
      break;
    case "key":
      need(1, "a key");
      await desktop.key(...args);
      break;
    case "open":
      need(1, "a URL");
      await desktop.open(args[0]);
      break;
    case "wait": {
      if (values.on === undefined) throw new Error("wait needs --on NAME");
      const number = key => (values[key] === undefined ? undefined : Number(integers([values[key]], 1)[0]));
      console.log(format(await desktop.waitFor({...values, count: number("count"), timeout: number("timeout")})));
      break;
    }
    case "logs": {
      console.log(await docker(["logs", desktop.container], {stderr: true}));
      break;
    }
    default:
      console.error(`Unknown command: ${command}\n${USAGE}`);
      return 2;
  }
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main().catch(error => {
    console.error(error.message);
    return 1;
  });
}
