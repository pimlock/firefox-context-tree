#!/usr/bin/env node
// A name or note that was being typed when Firefox closed the palette is offered there again (#460): after Esc right
// after the last letter, a click on the page, and a tab that opens. Keys reach the buttons of its line.
// tests/e2e cannot press keys in the real toolbar popup, or close it as a user does.
import {join} from "node:path";
import {REPO_ROOT, start} from "./desktop.mjs";

const outDir = join(REPO_ROOT, "tests/desktop/artifacts/palette-drafts");
const desktop = await start({name: `drafts-${process.pid}`, extension: process.env.CT_EXTENSION_DIR});
const sleep = ms => new Promise(done => setTimeout(done, ms));
const popup = {on: "Resize preview panel"};
const failures = [];
const closed = () => desktop.waitFor({...popup, count: 0});
const openPalette = async (...keys) => {
  await desktop.key("alt+l");
  await desktop.waitFor(popup);
  await sleep(1000);
  for (const key of keys) {
    await desktop.key(key);
    await sleep(600);
  }
};
const hasLine = async () => (await desktop.ui()).some(item => item.name === "Discard");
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
const expectLine = async expected => {
  if ((await hasLine()) !== expected) throw new Error(`the line about a draft is ${expected ? "missing" : "there"}`);
};

try {
  await desktop.open("http://localhost:8000/alpha?title=Alpha");
  await desktop.waitFor({on: "Alpha", role: "page tab", state: "selected"});

  for (const [what, key, save] of [
    ["note", "ctrl+i", "ctrl+Return"],
    ["name", "F2", "Return"],
  ]) {
    await step(`Esc right after typing a ${what}`, async () => {
      await openPalette(key);
      await expectLine(false);
      await desktop.type(`Compare the ${what} with May`);
      await desktop.key("Escape");
      await closed();
      await openPalette(key);
      await desktop.screenshot(join(outDir, `${what}.png`));
      await expectLine(true);
    });
    await step(`Tab and Enter discard the ${what}`, async () => {
      await desktop.key("Tab");
      await desktop.waitFor({on: "Discard", role: "button", state: "focused", timeout: 3});
      await desktop.key("Return");
      await sleep(500);
      await expectLine(false);
      await desktop.screenshot(join(outDir, `${what}-discarded.png`));
      await desktop.key("Escape");
      await closed();
      await openPalette(key);
      await expectLine(false);
    });
    await step(`a click on the page while typing a ${what}`, async () => {
      await desktop.type(`Clicked away from the ${what}`);
      await desktop.click({x: 500, y: 760});
      await closed();
      await openPalette(key);
      await expectLine(true);
    });
    await step(`saving the ${what} leaves nothing to offer`, async () => {
      await desktop.key(save);
      await closed();
      await openPalette(key);
      await expectLine(false);
      await desktop.key("Escape");
      await closed();
    });
  }
  await step("two quick Enters on Rename tab… do not save the name that was given up", async () => {
    const nameShown = async () =>
      (await desktop.ui()).some(item => item.role === "tree item" && /Given up/.test(item.name));
    await openPalette("F2");
    await desktop.type("Given up");
    await desktop.key("Escape");
    await closed();
    await openPalette();
    await desktop.type(">rename tab");
    await sleep(700);
    await desktop.key("Return", "Return");
    await sleep(500);
    await expectLine(true);
    if (await nameShown()) throw new Error("the palette saved it");
    await desktop.key("Escape");
    await closed();
    await desktop.click({on: "Search this window", role: "entry"});
    await desktop.key("Down", "End", "F2", "Return");
    await sleep(500);
    await expectLine(true);
    if (await nameShown()) throw new Error("the sidebar saved it");
    await sleep(700);
    await desktop.key("Return");
    await sleep(700);
    if (!(await nameShown())) throw new Error("a later Enter did not save it");
  });
  const clickPage = () => desktop.click({x: 500, y: 760});
  await step("a tab that opens while typing a note, and that tab's own note is empty", async () => {
    await openPalette("ctrl+i");
    await desktop.type(" and June");
    await desktop.open("http://localhost:8000/beta?title=Beta");
    await desktop.waitFor({on: "Beta", role: "page tab", state: "selected"});
    // Firefox can leave the palette open over the new tab, without the keyboard.
    await clickPage();
    await closed();
    await openPalette("ctrl+i");
    await expectLine(false);
    await desktop.key("Escape");
    await closed();
    await desktop.key("ctrl+w");
    await desktop.waitFor({on: "Beta", role: "page tab", count: 0});
    await openPalette("ctrl+i");
    await expectLine(true);
  });
  await step("another window that comes to the front while typing a note", async () => {
    await desktop.key("Tab", "Return");
    await sleep(500);
    await expectLine(false);
    await desktop.type(" and July");
    await desktop.key("ctrl+n");
    await closed();
    await sleep(2000);
    await desktop.key("ctrl+shift+w");
    await sleep(1000);
    await openPalette("ctrl+i");
    await expectLine(true);
    await desktop.key("Tab", "Return", "Escape");
    await closed();
  });
  await step("Esc while typing a note in the sidebar", async () => {
    await desktop.click({on: "Search this window", role: "entry"});
    await desktop.key("Down", "End", "ctrl+i");
    await sleep(500);
    await desktop.type(" and August");
    await desktop.key("Escape");
    await sleep(500);
    await desktop.key("ctrl+i");
    await sleep(500);
    await desktop.screenshot(join(outDir, "sidebar.png"));
    await expectLine(true);
  });
} finally {
  await desktop.stop();
}
if (failures.length) {
  console.error(`FAIL ${failures.join("; ")}`);
  process.exitCode = 1;
}
