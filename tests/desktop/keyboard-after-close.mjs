#!/usr/bin/env node
// After the current tab is closed from the sidebar or the palette, the next real key press goes there, not to the page
// that Firefox shows next (#328, #331). tests/e2e cannot press keys in the real sidebar panel or toolbar popup.
import assert from "node:assert/strict";
import {join} from "node:path";
import {REPO_ROOT, start} from "./desktop.mjs";

const outDir = join(REPO_ROOT, "tests/desktop/artifacts/keyboard-after-close");
const desktop = await start({name: `keyboard-${process.pid}`, extension: process.env.CT_EXTENSION_DIR});
const failures = [];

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
    await desktop.waitFor({on: "Zeta", role: "heading"});
    await desktop.key("ctrl+x");
    await closed("Zeta");
    await shown("Epsilon");
    await desktop.screenshot(join(outDir, "02-palette-after-close.png"));
    await desktop.type("Alpha");
    await desktop.key("Return");
    await shown("Alpha");
  });

  await step("Ctrl+W in a page leaves the keyboard in the page", async () => {
    await open("Eta", "Theta");
    await desktop.click({on: "Draft", role: "entry"});
    await desktop.key("ctrl+w");
    await closed("Theta");
    const focused = (await desktop.ui()).filter(item => item.states.includes("focused"));
    assert.ok(!focused.some(item => item.role === "tree item"), "no row has the focus");
  });
} finally {
  await desktop.stop();
}
console.log(`artifacts: ${outDir}`);
if (failures.length) {
  console.error(`${failures.length} failed`);
  process.exitCode = 1;
}
