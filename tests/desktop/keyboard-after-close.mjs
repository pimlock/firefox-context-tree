#!/usr/bin/env node
// After the current tab is closed from the sidebar or the palette, the next real key press goes there, not to the page
// that Firefox shows next (#328, #331). tests/e2e cannot press keys in the real sidebar panel or toolbar popup.
import assert from "node:assert/strict";
import {join} from "node:path";
import {docker} from "../vm/docker.mjs";
import {REPO_ROOT, start} from "./desktop.mjs";

const outDir = join(REPO_ROOT, "tests/desktop/artifacts/keyboard-after-close");
const desktop = await start({name: `keyboard-${process.pid}`, extension: process.env.CT_EXTENSION_DIR});
const failures = [];
// Several xdotool commands in one call, so that the time between them is known.
const xdotool = (...args) => docker(["exec", desktop.container, "xdotool", ...args]);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const focused = async () => (await desktop.ui()).filter(item => item.states.includes("focused"));

async function step(name, run) {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}\n     ${error.message}`);
    await desktop.screenshot(join(outDir, `failed-${failures.length}.png`)).catch(() => {});
    await desktop.key("Escape", "Escape");
  }
}

const row = title => ({on: title, role: "tree item"});
const pageTab = title => ({on: title, role: "page tab"});
const shown = title => desktop.waitFor({...pageTab(title), state: "selected"});
const closed = title => desktop.waitFor({...row(title), count: 0});

async function open(...titles) {
  for (const title of titles) {
    await desktop.open(`http://localhost:8000/${title.toLowerCase()}?title=${title}&draft=1`);
    await desktop.waitFor(row(title));
    await shown(title);
  }
}

/** Focuses the tree's last row, which is the tab opened last. */
async function focusLastRow(title) {
  await desktop.click({on: "Search this window", role: "entry"});
  await desktop.key("Down", "End");
  await desktop.waitFor({...row(title), state: "focused"});
}

try {
  await open("Alpha", "Beta", "Gamma");

  await step("Delete in the tree, then Ctrl+Z", async () => {
    await focusLastRow("Gamma");
    await desktop.key("Delete");
    await closed("Gamma");
    await shown("Beta");
    await desktop.waitFor({...row("Beta"), state: "focused", timeout: 3});
    await desktop.screenshot(join(outDir, "01-tree-after-close.png"));
    await desktop.key("ctrl+z");
    await desktop.waitFor(row("Gamma"));
    await shown("Gamma");
    // The keyboard is back in the tree too, on the row of the tab, so the same keys do it again.
    await desktop.waitFor({...row("Gamma"), state: "focused", timeout: 3});
    await desktop.screenshot(join(outDir, "03-tree-after-undo.png"));
    await desktop.key("Delete");
    await closed("Gamma");
    await desktop.waitFor({...row("Beta"), state: "focused", timeout: 3});
    await desktop.key("ctrl+z");
    await shown("Gamma");
  });

  await step("Ctrl+Z, then an address right after it", async () => {
    for (const leave of ["0.15", "0.25", "0.4"]) {
      await focusLastRow("Gamma");
      await desktop.key("Delete");
      await closed("Gamma");
      await sleep(500);
      const typing = ["key", "--delay", "0", "ctrl+l", "type", "--delay", "60", "weather in krakow"];
      await xdotool("key", "--delay", "0", "ctrl+z", "sleep", leave, ...typing);
      await sleep(800);
      await shown("Gamma");
      assert.ok(!(await focused()).some(item => item.role === "tree item"), `after ${leave} s, no row has the focus`);
      await desktop.key("Escape", "Escape");
    }
  });

  await step("Close tab in the row's menu, then Home", async () => {
    await open("Delta");
    await desktop.click({...row("Delta"), button: "right"});
    await desktop.click({on: "Close tab", role: "menu item"});
    await closed("Delta");
    await desktop.key("Home");
    await desktop.waitFor({...row("Start"), state: "focused", timeout: 3});
  });

  await step("Delete on one row after another", async () => {
    await open("One", "Two", "Three");
    await focusLastRow("Three");
    for (const title of ["Three", "Two", "One"]) {
      await desktop.key("Delete");
      await closed(title);
    }
  });

  await step("a selection with the current tab, then Ctrl+Z", async () => {
    await open("Four", "Five");
    await focusLastRow("Five");
    await desktop.key("shift+Up");
    await desktop.click({on: "Close selected", role: "button"});
    await closed("Five");
    await closed("Four");
    await desktop.key("ctrl+z");
    await desktop.waitFor(row("Four (unloaded)"));
    await shown("Five");
    const [{x, y}] = (await desktop.ui()).filter(item => item.name === "Select tabs");
    await desktop.click({x, y});
  });

  await step("Delete when the next tab is unloaded", async () => {
    await open("Next", "Last");
    await desktop.click({...row("Next"), button: "right"});
    await desktop.click({on: "Unload tab", role: "menu item"});
    await desktop.waitFor(row("Next (unloaded)"));
    await focusLastRow("Last");
    await desktop.key("Delete");
    await closed("Last");
    await desktop.key("Home");
    await desktop.waitFor({...row("Start"), state: "focused", timeout: 3});
  });

  await step("a page that asks before it closes gets the keyboard", async () => {
    await open("Draft page");
    await desktop.click({on: "Draft", role: "entry"});
    await desktop.type("unsaved");
    await focusLastRow("Draft page");
    await desktop.key("Delete");
    await desktop.waitFor({on: "Stay on page"});
    await desktop.key("Escape");
    await desktop.waitFor({on: "Stay on page", count: 0});
    await desktop.waitFor(row("Draft page"));
  });

  await step("Ctrl+X in the palette, then typing", async () => {
    await open("Epsilon", "Zeta");
    await desktop.key("alt+l");
    await desktop.waitFor({on: "Resize preview panel"});
    await desktop.type("zeta");
    // The page has a heading with this name too, and the first result is the highlighted one.
    const first = async () =>
      (await desktop.ui()).find(item => item.role === "list item" && item.width > 500)?.name ?? "";
    for (let left = 25; left && !(await first()).startsWith("Zeta "); left--) await sleep(200);
    assert.match(await first(), /^Zeta /);
    await desktop.key("ctrl+x");
    await closed("Zeta");
    await shown("Epsilon");
    await desktop.screenshot(join(outDir, "02-palette-after-close.png"));
    await desktop.key("ctrl+a");
    await desktop.type("Alpha");
    await desktop.key("Return");
    await shown("Alpha");
  });

  await step("Ctrl+W in a page leaves the keyboard in the page", async () => {
    await open("Eta", "Theta");
    await desktop.click({on: "Draft", role: "entry"});
    await desktop.key("ctrl+w");
    await closed("Theta");
    assert.ok(!(await focused()).some(item => item.role === "tree item"), "no row has the focus");
  });

  // A page that needs 0.9 s to close. The user can have gone elsewhere by then, so the next page gets the keyboard.
  const slow =
    "<title>Slow</title><h1>Slow to close</h1><script>addEventListener('beforeunload', () => {" +
    "const start = Date.now(); while (Date.now() - start < 900); });</script>";
  const inContainer = (...args) => docker(["exec", ...args]);
  await inContainer(
    desktop.container,
    "sh",
    "-c",
    'mkdir /tmp/slow && printf %s "$1" > /tmp/slow/slow.html',
    "sh",
    slow,
  );
  await inContainer("-d", desktop.container, "python3", "-m", "http.server", "8001", "--directory", "/tmp/slow");
  for (const leave of [null, "0.2", "0.82", "0.86", "0.88"]) {
    const user = leave ? `types an address after ${leave} s` : "stays";
    await step(`a page that closes slowly, and the user ${user}`, async () => {
      await open("Iota");
      await desktop.open("http://localhost:8001/slow.html");
      await shown("Slow");
      await sleep(1200);
      await focusLastRow("Slow");
      const typing = ["key", "--delay", "0", "ctrl+l", "type", "--delay", "100", "weather in krakow"];
      if (leave) await xdotool("key", "Delete", "sleep", leave, ...typing, "key", "Delete");
      else await xdotool("key", "Delete", "sleep", "2.5");
      await closed("Slow");
      await sleep(1000);
      await shown("Iota");
      assert.ok(!(await focused()).some(item => item.role === "tree item"), "no row has the focus");
    });
  }

  await step("Delete on another tab, then a click in the page and Ctrl+W there", async () => {
    for (const pause of ["0.15", "0.3", "0.6"]) {
      await open("Kappa", "Lambda", "Mu");
      await focusLastRow("Mu");
      await desktop.key("Up", "Up");
      await desktop.waitFor({...row("Kappa"), state: "focused"});
      const {x, y} = (await desktop.ui()).find(item => item.name === "Draft" && item.role === "entry");
      const click = ["mousemove", String(x), String(y), "click", "1"];
      await xdotool("key", "Delete", "sleep", pause, ...click, "sleep", "0.1", "key", "ctrl+w");
      await closed("Mu");
      await sleep(1000);
      await shown("Lambda");
      assert.ok(!(await focused()).some(item => item.role === "tree item"), `after ${pause} s, no row has the focus`);
      await desktop.click({x: 800, y: 700});
      await desktop.key("ctrl+w");
      await closed("Lambda");
    }
  });
} finally {
  await desktop.stop();
}
console.log(`artifacts: ${outDir}`);
if (failures.length) {
  console.error(`${failures.length} failed`);
  process.exitCode = 1;
}
