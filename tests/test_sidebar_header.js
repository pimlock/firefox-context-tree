"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {pageContext} = require("./helpers/i18n");

function sidebar(runtime) {
  const document = {
    getElementById: () => ({setAttribute() {}, addEventListener() {}, insertBefore() {}, classList: {toggle() {}}}),
    addEventListener() {},
  };
  const events = new Proxy({}, {get: () => ({addListener() {}})});
  const browser = {
    tabs: events,
    tabGroups: events,
    contextualIdentities: {query: async () => []},
    storage: events,
    runtime: new Proxy(runtime, {get: (target, key) => target[key] ?? events[key]}),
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
  return run;
}

const showsName = runtime => sidebar(runtime)("firefoxShowsSidebarTitle()");
const version = value => ({getBrowserInfo: async () => ({name: "Firefox", vendor: "Mozilla", version: value})});

test("Firefox 161 and later show the context name in their own sidebar header", async () => {
  for (const value of ["161.0", "161.0.1", "162.0b3", "163.0a1", "200.0"]) {
    assert.equal(await showsName(version(value)), true, value);
  }
});

test("before Firefox 161 our own heading keeps the name, since Firefox's header may not show it", async () => {
  for (const value of ["140.0", "159.0.2", "160.0", "160.0b9"]) {
    assert.equal(await showsName(version(value)), false, value);
  }
});

test("our own heading stays when the version cannot be read", async () => {
  assert.equal(await showsName({}), false, "no getBrowserInfo, as in the Chrome build");
  assert.equal(await showsName({getBrowserInfo: async () => Promise.reject(new Error("denied"))}), false);
  assert.equal(await showsName(version("unknown")), false);
  assert.equal(await showsName({getBrowserInfo: async () => ({})}), false);
});
