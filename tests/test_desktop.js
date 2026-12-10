const test = require("node:test");
const assert = require("node:assert/strict");
const manifest = require("../extension/manifest.json");
const {policies} = require("./desktop/image/policies.json");

const load = () => import("./desktop/desktop.mjs");
const item = (role, name, x = 1) => ({role, name, x, y: 2, width: 3, height: 4, states: []});

test("a name picks one element, and a role separates elements that share it", async () => {
  const {onlyMatch} = await load();
  const elements = [item("page tab", "Alpha", 10), item("tree item", "Alpha", 20), item("button", "Alpha beta", 30)];
  assert.equal(onlyMatch(elements, {on: "Alpha beta"}).x, 30);
  assert.equal(onlyMatch(elements, {on: "Alpha", role: "tree item"}).x, 20);
  assert.throws(() => onlyMatch(elements, {on: "Alpha"}), /2 elements named "Alpha"[\s\S]*page tab[\s\S]*tree item/);
  assert.throws(() => onlyMatch(elements, {on: "Beta"}), /No visible element/);
});

test("a state narrows the match", async () => {
  const {matching} = await load();
  const elements = [item("tree item", "Alpha"), {...item("page tab", "Alpha"), states: ["selected"]}];
  assert.deepEqual(
    matching(elements, {on: "Alpha", state: "selected"}).map(found => found.role),
    ["page tab"],
  );
});

test("session names become valid container names", async () => {
  const {containerName} = await load();
  assert.equal(containerName("feat/my branch"), "ct-desktop-feat-my-branch");
  assert.throws(() => containerName("//"), /Invalid session name/);
});

test("Firefox may not replace the build under test with the published release", () => {
  const {id, update_url: updateUrl} = manifest.browser_specific_settings.gecko;
  assert.ok(updateUrl, "the manifest offers updates, so the desktop has to refuse them");
  assert.equal(policies.ExtensionSettings[id].updates_disabled, true);
});

test("bad input is rejected before it reaches the desktop", async () => {
  const {connect, start} = await load();
  const desktop = connect("unused");
  await assert.rejects(desktop.click({x: "ten", y: "5"}), /whole-number/);
  await assert.rejects(desktop.click({x: 1, y: 1, button: "toString"}), /left, middle, right/);
  await assert.rejects(desktop.scroll(1, 1, "sideways"), /up, down, left, right/);
  await assert.rejects(start({extension: __dirname}), /No manifest.json/);
});
