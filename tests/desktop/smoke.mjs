#!/usr/bin/env node
// Proves the agent desktop reaches what tests/e2e cannot: the real sidebar, manifest shortcuts and popup.
import assert from "node:assert/strict";
import {join} from "node:path";
import {REPO_ROOT, start} from "./desktop.mjs";

const outDir = join(REPO_ROOT, "tests/desktop/artifacts/smoke");
const desktop = await start({name: `smoke-${process.pid}`, extension: process.env.CT_EXTENSION_DIR});
try {
  await desktop.click({on: "Name this window", role: "button"});
  await desktop.type("Smoke context");
  await desktop.key("Return");
  await desktop.waitFor({on: "Rename context", role: "button"});
  const headings = (await desktop.ui()).filter(item => item.role === "heading" && item.name === "Smoke context");
  assert.equal(headings.length, 2, "both the sidebar and Firefox's own sidebar header show the new name");

  await desktop.open("http://localhost:8000/alpha?title=Alpha");
  await desktop.waitFor({on: "Alpha", role: "tree item"});
  await desktop.open("http://localhost:8000/beta?title=Beta");
  const [beta] = await desktop.waitFor({on: "Beta", role: "tree item"});
  const [alpha] = await desktop.waitFor({on: "Alpha", role: "tree item"});
  await desktop.drag(beta.x, beta.y, alpha.x, alpha.y);
  await desktop.waitFor({on: "Alpha", role: "tree item", state: "expanded"});
  await desktop.click({on: "Alpha", role: "tree item"});
  await desktop.waitFor({on: "Alpha", role: "page tab", state: "selected"});
  await desktop.screenshot(join(outDir, "01-sidebar.png"));

  await desktop.key("ctrl+shift+comma");
  await desktop.waitFor({on: "Resize preview panel"});
  await desktop.screenshot(join(outDir, "02-palette.png"));
  await desktop.type("Duplicate tab");
  await desktop.waitFor({on: "Duplicate tab", role: "heading"});
  await desktop.key("Return");
  await desktop.waitFor({on: "Alpha", role: "tree item", count: 2});

  await desktop.click({on: "Start", role: "tree item", button: "right"});
  await desktop.click({on: "Close tab", role: "menu item"});
  await desktop.waitFor({on: "Start", role: "tree item", count: 0});
  await desktop.screenshot(join(outDir, "03-done.png"));
  console.log(`ok   agent desktop smoke\nartifacts: ${outDir}`);
} catch (error) {
  await desktop.screenshot(join(outDir, "failure.png")).catch(() => {});
  console.error(`FAIL agent desktop smoke\n${error.stack}\nartifacts: ${outDir}`);
  process.exitCode = 1;
} finally {
  await desktop.stop();
}
