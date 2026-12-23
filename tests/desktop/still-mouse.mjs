#!/usr/bin/env node
// Clicks in the real toolbar popup with a mouse that never moves (#290): on a result of a palette that opened under it,
// on a result that was typed for, and × on one open tab after another, which leaves the saved tab after them alone.
import {join} from "node:path";
import {docker} from "../vm/docker.mjs";
import {REPO_ROOT, start} from "./desktop.mjs";

const outDir = join(REPO_ROOT, "tests/desktop/artifacts/still-mouse");
const desktop = await start({name: `still-mouse-${process.pid}`, extension: process.env.CT_EXTENSION_DIR});
const sleep = ms => new Promise(done => setTimeout(done, ms));
const shot = name => desktop.screenshot(join(outDir, `${name}.png`));
const failures = [];
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${JSON.stringify(actual)}`);
  if (!ok) failures.push(name);
};
const openPalette = async (keys, ...steps) => {
  await desktop.key(keys);
  await desktop.waitFor({on: "Resize preview panel"});
  for (const step of steps) await step();
  await sleep(1000);
};
const closePalette = async () => {
  for (let i = 0; i < 3; i++) {
    if (!(await desktop.ui()).some(item => item.name === "Resize preview panel")) return;
    await desktop.key("Escape");
    await sleep(400);
  }
};
// The first result's row; in the popup, rows are list items that are wider than the sidebar.
const firstResult = async () => (await desktop.ui()).find(item => item.role === "list item" && item.width > 500);
const count = async name => (await desktop.ui()).filter(item => item.role === "tree item" && item.name === name).length;
const selected = async () =>
  (await desktop.ui()).find(item => item.role === "page tab" && item.states.includes("selected"))?.name;
const page = async title => {
  await desktop.open(`http://localhost:8000/a?title=${encodeURIComponent(title)}`);
  await desktop.waitFor({on: title, role: "tree item"});
};
let rest;
// desktop.click moves the mouse first, and Firefox then sees a move, even to where the mouse is.
const click = () => docker(["exec", desktop.container, "xdotool", "click", "1"]);

try {
  await page("Bravo");
  await page("Charlie");

  for (const [index, wait] of [500, 3000].entries()) {
    // Commands that were used move up in the list.
    await openPalette("alt+k");
    const [duplicate] = await desktop.waitFor({on: "Duplicate tab", role: "list item"});
    await closePalette();
    rest = {x: duplicate.x, y: duplicate.y};
    await desktop.move(rest.x, rest.y);
    await desktop.key("alt+k");
    await desktop.waitFor({on: "Resize preview panel"});
    await sleep(wait);
    await shot(`opened-under-the-mouse-${wait}`);
    await click();
    await sleep(1500);
    check(`Duplicate tab, about ${wait} ms after opening`, await count("Charlie"), index + 2);
    await closePalette();
  }

  const typeBravo = () => desktop.type("bravo");
  await openPalette("alt+l", typeBravo);
  const bravo = await firstResult();
  await closePalette();
  rest = {x: bravo.x, y: bravo.y};
  await desktop.move(rest.x, rest.y);
  await openPalette("alt+l", typeBravo);
  await sleep(2000);
  await click();
  await sleep(1000);
  check("the result that was typed for", await selected(), "Bravo");
  await closePalette();

  // A saved context with one more Zebra, then three open ones.
  const name = async text => {
    await desktop.click({on: "Name this window", role: "button"});
    await desktop.type(text);
    await desktop.key("Return");
    await desktop.waitFor({on: "Name this window", role: "button", count: 0});
  };
  await name("Home");
  await desktop.key("ctrl+n");
  // The new window covers the first one, with its buttons at the same places.
  await desktop.waitFor({on: "Name this window", role: "button"});
  await sleep(1000);
  await page("Zebra saved");
  await name("Zoo");
  const [park] = (await desktop.ui()).filter(item => item.name === "Park context" && item.role === "button");
  await desktop.click({x: park.x, y: park.y});
  await sleep(1000);
  await shot("park");
  await desktop.key("Tab", "Return");
  await desktop.waitFor({on: "Zebra saved", role: "tree item", count: 0});
  await sleep(1000);
  for (const title of ["Zebra 1", "Zebra 2", "Zebra 3"]) await page(title);
  const searchZebras = async () => {
    await desktop.key("ctrl+p");
    await desktop.type("zebra");
  };
  await openPalette("alt+l", searchZebras);
  const row = await firstResult();
  rest = {x: Math.round(row.x + row.width / 2 - 16), y: row.y};
  await desktop.move(rest.x, rest.y);
  await sleep(500);
  await shot("before-closing");
  const left = [];
  for (let i = 0; i < 5; i++) {
    await click();
    await sleep(700);
    left.push((await desktop.ui()).filter(item => item.role === "list item" && item.width > 500).length);
  }
  await shot("after-five-clicks-on-close");
  check("results left after each click on ×: the saved tab stays", left, [3, 2, 1, 1, 1]);
  if (failures.length) throw new Error(`Failed: ${failures.join("; ")}`);
  console.log(`ok   clicks with a still mouse\nartifacts: ${outDir}`);
} catch (error) {
  await shot("failure").catch(() => {});
  console.error(`FAIL clicks with a still mouse\n${error.stack}\nartifacts: ${outDir}`);
  process.exitCode = 1;
} finally {
  await desktop.stop();
}
