"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

function load() {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(join(__dirname, "../extension/status-line.js"), "utf8"), context);
  return context;
}

function setup() {
  const {createStatusLine, statusLineSubject} = load();
  const listeners = {};
  const element = {
    text: "",
    classes: new Set(),
    replaceChildren() {
      this.text = "";
    },
    classList: {remove: name => element.classes.delete(name)},
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
  };
  let now = 0;
  let pending = [];
  const timers = {
    setTimeout: (callback, ms) => {
      const handle = {at: now + ms, callback};
      pending.push(handle);
      return handle;
    },
    clearTimeout: handle => {
      pending = pending.filter(item => item !== handle);
    },
  };
  const advance = ms => {
    now += ms;
    for (const handle of pending.filter(item => item.at <= now)) {
      pending = pending.filter(item => item !== handle);
      handle.callback();
    }
  };
  const line = createStatusLine(element, {timers});
  const show = (text, kind) => {
    element.text = text;
    line.shown(kind);
  };
  const tree = (overrides = {}) => [
    {id: "a", parentId: null, muted: false, title: "A", active: true},
    {id: "b", parentId: "a", muted: false, title: "B", active: false, ...overrides},
  ];
  return {line, element, listeners, advance, show, tree, subject: statusLineSubject};
}

test("a done message clears when the tree it describes changes after it was shown", () => {
  const {line, element, show, tree, subject} = setup();
  show("Muted 1 tab.", "done");
  line.rendered(subject(tree({muted: true}), "Work"));
  line.rendered(subject(tree({muted: true}), "Work"));
  assert.equal(element.text, "Muted 1 tab.");
  line.rendered(subject(tree({muted: false}), "Work"));
  assert.equal(element.text, "");
});

test("tabs closed or reopened, moved, renamed, or a renamed context clear a done message", () => {
  const {subject, tree} = setup();
  const base = subject(tree(), "Work");
  assert.notEqual(subject(tree().slice(0, 1), "Work"), base);
  assert.notEqual(subject(tree({parentId: null}), "Work"), base);
  assert.notEqual(subject(tree({label: "Budget"}), "Work"), base);
  assert.notEqual(subject(tree({note: "Read"}), "Work"), base);
  assert.notEqual(subject(tree({discarded: true}), "Work"), base);
  assert.notEqual(subject(tree({pinned: true}), "Work"), base);
  assert.notEqual(subject(tree({folded: true}), "Work"), base);
  assert.notEqual(subject(tree(), "Home"), base);
});

test("page titles and switching tabs keep a done message", () => {
  const {subject, tree} = setup();
  assert.equal(subject(tree({title: "B loaded", active: true, audible: true}), "Work"), subject(tree(), "Work"));
});

test("a done message clears after 8 seconds, but not while the pointer rests on it", () => {
  const {element, listeners, advance, show} = setup();
  show("Reloaded 1 tab.", "done");
  advance(7999);
  assert.equal(element.text, "Reloaded 1 tab.");
  advance(1);
  assert.equal(element.text, "");

  show("Reloaded 1 tab.", "done");
  listeners.mouseenter();
  advance(20000);
  assert.equal(element.text, "Reloaded 1 tab.");
  listeners.mouseleave();
  assert.equal(element.text, "");
});

test("leaving the message before 8 seconds keeps it until then", () => {
  const {element, listeners, advance, show} = setup();
  show("Reloaded 1 tab.", "done");
  listeners.mouseenter();
  listeners.mouseleave();
  advance(5000);
  assert.equal(element.text, "Reloaded 1 tab.");
  advance(3000);
  assert.equal(element.text, "");
});

test("a notice stays through time and tree changes", () => {
  const {line, element, advance, show, tree, subject} = setup();
  show("The name “Work” is already used.", "notice");
  line.rendered(subject(tree(), "Work"));
  line.rendered(subject(tree({muted: true}), "Work"));
  advance(60000);
  assert.equal(element.text, "The name “Work” is already used.");
});

test("a notice replacing a done message cancels its timer", () => {
  const {element, advance, show} = setup();
  show("Reloaded 1 tab.", "done");
  advance(4000);
  show("The window is still open.", "notice");
  advance(60000);
  assert.equal(element.text, "The window is still open.");
});

test("a new done message restarts the timer and takes the next render as its state", () => {
  const {line, element, advance, show, tree, subject} = setup();
  show("Muted 1 tab.", "done");
  line.rendered(subject(tree({muted: true}), "Work"));
  advance(6000);
  show("Unmuted 1 tab.", "done");
  line.rendered(subject(tree({muted: false}), "Work"));
  advance(6000);
  assert.equal(element.text, "Unmuted 1 tab.");
  advance(2000);
  assert.equal(element.text, "");
});

test("clearing removes the wrapping layout of a named message", () => {
  const {line, element, show} = setup();
  show("Moved 2 tabs to “A very long name”.", "done");
  element.classes.add("status-wraps");
  line.clear();
  assert.equal(element.text, "");
  assert.equal(element.classes.has("status-wraps"), false);
});
