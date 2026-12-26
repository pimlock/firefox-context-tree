#!/usr/bin/env node
// Firefox closes the toolbar popup with Esc before the page in it gets the key (#327). So the palette says that Esc
// closes it, and its other ways back work: ← in a list, and Shift+Tab with Enter while a name or note is typed. If Esc
// gets to the page one day, this fails, and the palette can offer to step back with it.
import {join} from "node:path";
import {REPO_ROOT, start} from "./desktop.mjs";

const outDir = join(REPO_ROOT, "tests/desktop/artifacts/palette-esc");
const desktop = await start({name: `palette-esc-${process.pid}`, extension: process.env.CT_EXTENSION_DIR});
const sleep = ms => new Promise(done => setTimeout(done, ms));
const popup = {on: "Resize preview panel"};
const failures = [];
const check = async (name, stays) => {
  await sleep(700);
  const isOpen = (await desktop.ui()).some(item => item.name === popup.on);
  console.log(`${isOpen === stays ? "ok  " : "FAIL"} ${name}: the palette ${isOpen ? "stays open" : "closes"}`);
  if (isOpen !== stays) failures.push(name);
};
const openPalette = async (...keys) => {
  if ((await desktop.ui()).some(item => item.name === popup.on)) await desktop.key("Escape");
  await desktop.waitFor({...popup, count: 0});
  await desktop.key("alt+l");
  await desktop.waitFor(popup);
  await sleep(1000);
  for (const key of keys) {
    await desktop.key(key);
    await sleep(500);
  }
};

try {
  await openPalette();
  await desktop.type("start");
  await desktop.key("Escape");
  await check("Esc with a search", false);
  await openPalette("Right", "Escape");
  await check("Esc in the actions", false);
  await openPalette("Right", "Left");
  await check("← in the actions", true);
  for (const [step, key] of Object.entries({"a name": "F2", "a note": "ctrl+i"})) {
    await openPalette(key);
    await desktop.screenshot(join(outDir, `${key}.png`));
    await desktop.key("shift+Tab", "Return");
    await check(`Shift+Tab and Enter while typing ${step}`, true);
    await openPalette(key, "Escape");
    await check(`Esc while typing ${step}`, false);
  }
} finally {
  await desktop.stop();
}
if (failures.length) {
  console.error(`FAIL ${failures.join("; ")}`);
  process.exitCode = 1;
}
