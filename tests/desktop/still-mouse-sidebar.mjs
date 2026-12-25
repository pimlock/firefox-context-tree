#!/usr/bin/env node
// The sidebar's list scrolls to a tab that becomes current elsewhere (#343). A mouse that rests on a row, and is pressed
// just after that, must not act on the row that came under it. tests/e2e has no real mouse in the sidebar panel.
import {join} from "node:path";
import {docker} from "../vm/docker.mjs";
import {REPO_ROOT, start} from "./desktop.mjs";

const outDir = join(REPO_ROOT, "tests/desktop/artifacts/still-mouse-sidebar");
const desktop = await start({name: `still-sidebar-${process.pid}`, extension: process.env.CT_EXTENSION_DIR});
const sleep = ms => new Promise(done => setTimeout(done, ms));
const xdotool = (...args) => docker(["exec", desktop.container, "xdotool", ...args]);
const failures = [];
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(actual)}`);
  if (!ok) failures.push(name);
};
const TITLES = Array.from({length: 30}, (_, index) => `Tab ${String(index + 1).padStart(2, "0")}`);
const rows = async () => (await desktop.ui()).filter(item => item.role === "tree item");
const under = async y => (await rows()).find(row => Math.abs(row.y - y) < 12)?.name;
const selected = async () =>
  (await desktop.ui()).find(item => item.role === "page tab" && item.states.includes("selected"))?.name;
const strip = async () => {
  const names = new Set();
  for (const direction of ["up", "down"]) {
    await desktop.scroll(170, 500, direction, 60);
    await sleep(700);
    for (const {name} of await rows()) names.add(name);
  }
  return names;
};

// The first tab is current, the list is at its top, and the mouse rests at this place.
async function rest(x, y) {
  await xdotool("key", "alt+1");
  await sleep(700);
  await desktop.scroll(170, 500, "up", 60);
  await sleep(700);
  await desktop.move(x, y);
  await sleep(1000);
  return under(y);
}

try {
  for (const title of TITLES) {
    await desktop.open(`http://localhost:8000/a?title=${encodeURIComponent(title)}`);
    await desktop.waitFor({on: title, role: "page tab", state: "selected"});
  }
  const last = TITLES.at(-1);

  // The switch is drawn 80 to 300 ms after the key.
  for (const delay of ["0.15", "0.3", "0.5"]) {
    const aimed = await rest(319, 523);
    await xdotool("key", "alt+9", "sleep", delay, "click", "1");
    await sleep(1500);
    await desktop.screenshot(join(outDir, `close-${delay}.png`));
    const left = await strip();
    const missing = TITLES.filter(title => !left.has(title));
    for (const title of missing) TITLES.splice(TITLES.indexOf(title), 1);
    check(
      `× on ${aimed}, ${delay} s after the switch, closes no other tab`,
      missing.filter(name => name !== aimed),
      [],
    );
  }

  const buttons = [
    ["click", "1"],
    ["middle click", "2"],
    ["right click", "3"],
  ];
  for (const [name, button] of buttons) {
    await rest(170, 523);
    await xdotool("key", "alt+9", "sleep", "0.45", "click", button);
    await sleep(1200);
    check(`${name} on a row just after the switch`, await selected(), last);
    check(`${name}: no menu`, (await desktop.ui()).filter(item => item.role === "menu item").length, 0);
  }

  const order = async () => (await strip(), (await rows()).map(row => row.name));
  const before = await order();
  await rest(170, 523);
  const drag = Array.from({length: 8}, (_, index) => ["mousemove", "170", String(523 - 12 * index), "sleep", "0.05"]);
  await xdotool("key", "alt+9", "sleep", "0.45", "mousedown", "1", ...drag.flat(), "mouseup", "1");
  await sleep(1500);
  await desktop.screenshot(join(outDir, "drag.png"));
  check("a drag that starts just after the switch moves nothing", await order(), before);
  check("and shows no other tab", await selected(), last);

  const aimed = await rest(170, 523);
  await xdotool("key", "alt+9", "sleep", "1.5");
  const late = await under(523);
  await desktop.screenshot(join(outDir, "late.png"));
  check("the list scrolled under the mouse", [await selected(), late !== aimed], [last, true]);
  await xdotool("click", "1");
  await sleep(1200);
  check("a click after a while works on the row that is there", await selected(), late);
  if (failures.length) throw new Error(`Failed: ${failures.join("; ")}`);
  console.log(`ok   a still mouse over the sidebar\nartifacts: ${outDir}`);
} catch (error) {
  await desktop.screenshot(join(outDir, "failure.png")).catch(() => {});
  console.error(`FAIL a still mouse over the sidebar\n${error.stack}\nartifacts: ${outDir}`);
  process.exitCode = 1;
} finally {
  await desktop.stop();
}
