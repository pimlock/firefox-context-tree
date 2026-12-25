"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {pageContext} = require("./helpers/i18n");

function sidebar() {
  const document = {
    getElementById: () => ({setAttribute() {}, addEventListener() {}}),
    addEventListener() {},
  };
  const events = new Proxy({}, {get: () => ({addListener() {}})});
  const browser = {
    tabs: events,
    tabGroups: events,
    contextualIdentities: {query: async () => []},
    storage: events,
    runtime: events,
    windows: {
      onRemoved: events.onRemoved,
      getCurrent: () => new Promise(() => {}),
    },
  };
  const context = pageContext({
    document,
    browser,
    window: {addEventListener() {}},
    setInterval() {},
    BroadcastChannel: class {},
  });
  const run = code => vm.runInContext(code, context);
  run(readFileSync(join(__dirname, "../extension/shortcuts.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/keep-keyboard.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/status-line.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/container-marks.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/split-view.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/sidebar.js"), "utf8"));
  run(`renderTree = () => {};
    lastTree = ["a", "b", "hidden", "c", "d", "e"].map(id => ({id, active: id === "d"}));
    orderedTabs = lastTree;
    visibleTabs = ["a", "b", "c", "d", "e"];`);
  return {run, selected: () => Array.from(run("selectedTabs()"), tab => tab.id)};
}

test("Shift-click selects visible rows from the active tab and adjusts the same range", () => {
  const {run, selected} = sidebar();
  run('selectRange("b")');
  assert.equal(run("selectionMode"), true);
  assert.deepEqual(selected(), ["b", "c", "d"]);
  run('selectRange("c")');
  assert.deepEqual(selected(), ["c", "d"]);
  run('selectRange("e")');
  assert.deepEqual(selected(), ["d", "e"]);
});

test("ranges preserve individual selections and restart when the anchor is hidden", () => {
  const {run, selected} = sidebar();
  run('setSelectionMode(true); toggleTab("a"); toggleTab("c"); selectRange("e"); selectRange("d")');
  assert.deepEqual(selected(), ["a", "c", "d"]);
  run('visibleTabs = ["b", "e"]; selectRange("e")');
  assert.deepEqual(selected(), ["a", "c", "d", "e"]);
  run('setSelectionMode(false); setSelectionMode(true); selectRange("b")');
  assert.deepEqual(selected(), ["b"]);
});

test("every selection action has a tooltip, because a narrow sidebar shows only its icon", () => {
  const html = readFileSync(join(__dirname, "../extension/sidebar.html"), "utf8");
  const css = readFileSync(join(__dirname, "../extension/sidebar.css"), "utf8");
  const [actions] = html.match(/<div id="selection-actions"[\s\S]*?<\/header>/);
  const buttons = [...actions.split('class="controls"')[1].matchAll(/<button id="([\w-]+)"[^>]*>/g)];
  assert.equal(buttons.length, 5);
  for (const [tag, id] of buttons) {
    assert.match(tag, /data-i18n="\w+" data-i18n-title="\w+"/, id);
    assert.match(css, new RegExp(`#${id} \\{ --action-icon: url`), id);
  }
});
