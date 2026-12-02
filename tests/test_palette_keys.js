"use strict";

// Keyboard and long-list behaviour of the Contexts / command palette listbox.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {pageContext} = require("./helpers/i18n");

class Element {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.value = "";
    this.hidden = false;
    this.classList = {add: () => {}};
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  scrollIntoView() {}
  focus() {}
}

function palette(count) {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const messages = [];
  const sandbox = pageContext({
    document: {getElementById: get, createElement: tag => new Element(tag), querySelector: () => new Element()},
    window: {addEventListener() {}, close() {}},
    browser: {
      windows: {getCurrent: () => new Promise(() => {})},
      runtime: {sendMessage: async message => {
        messages.push(message);
        if (message.method === "palette.tabs") return {ok: true, result: [{tabId: "active", active: true}]};
        return {ok: true, result: {closed: 1}};
      }},
    },
    setInterval() {},
    hasTabAge: () => false,
  });
  vm.runInContext(readFileSync(join(__dirname, "..", "extension", "contexts.js"), "utf8"), sandbox);
  vm.runInContext(`mode = "search-tabs"; tabSources.saved = true;
    entries = Array.from({length: ${count}}, (_, index) => ({
      label: "Tab " + index, detail: "", tab: {tabId: "t" + index, windowId: 7, contextId: "c"}, run() {},
    }));
    render();`, sandbox);
  const key = (key, extra = {}) => {
    let prevented = false;
    get("search").onkeydown({key, preventDefault: () => { prevented = true; }, stopPropagation() {}, ...extra});
    return prevented;
  };
  return {get, key, messages, run: code => vm.runInContext(code, sandbox)};
}

test("long result lists render in batches but every option stays reachable", () => {
  const {get, key, run} = palette(1000);
  const results = get("results");
  assert.equal(results.children.length, 100);
  assert.equal(results.children[0].attributes["aria-setsize"], "1000");
  assert.equal(results.children[99].attributes["aria-posinset"], "100");
  for (let i = 0; i < 99; i++) key("ArrowDown");
  assert.equal(run("active"), 99);
  assert.ok(results.children.length > 100);
  assert.equal(get("search").attributes["aria-activedescendant"], "result-99");
  for (let i = 0; i < 200; i++) key("PageDown");
  assert.equal(run("active"), 999);
  assert.equal(results.children.length, 1000);
  assert.equal(get("search").attributes["aria-activedescendant"], "result-999");
  key("PageUp");
  assert.equal(run("active"), 994);
});

test("new, duplicate, pin and unpin commands use the current window and the expected tab targets", async () => {
  const {run, messages, get} = palette(0);
  run('windowId = 7; mode = "commands"; commandUsage = {"unpin-tab": {count: 20}}; entries = commandEntries()');
  get("search").value = "pin tab";
  run("render()");
  assert.equal(run("matches[0].label"), "Pin tab");
  await run("matches[0].run()");
  await run('entries.find(item => item.label === "New tab").run()');
  const selected = '[{id: "a"}, {id: "b"}]';
  await run(`commandEntries(${selected}).find(item => item.label === "Duplicate selected tabs").run()`);
  await run(`commandEntries(${selected}).find(item => item.label === "Unpin selected tabs").run()`);
  const actions = messages.filter(({method}) => method.startsWith("tab."));
  assert.deepEqual(actions.map(({method, params}) => [method, params.windowId,
    [...(params.tabIds ?? [])], params.pinned, params.url]), [
    ["tab.pin", 7, ["active"], true, undefined],
    ["tab.open", 7, [], undefined, "about:newtab"],
    ["tab.duplicate", 7, ["a", "b"], undefined, undefined],
    ["tab.pin", 7, ["a", "b"], false, undefined],
  ]);
});

test("filtering caches search text and re-renders from the first batch", () => {
  const {get, run} = palette(1000);
  get("search").value = "tab 99";
  run("render()");
  // Terms match independently: Tab 99, 199, … 899 and Tab 990–999.
  assert.equal(get("results").children.length, 19);
  assert.equal(get("results").children[0].attributes["aria-setsize"], "19");
  assert.equal(run("entries[0].haystack"), "tab 0  ");
});

test("Shift+Delete closes the highlighted tab result; close buttons are not tab stops", async () => {
  const {get, key, messages} = palette(3);
  const close = get("results").children[0].children.at(-1);
  assert.equal(close.tabIndex, -1);
  assert.equal(get("results").children[0].attributes["aria-keyshortcuts"], "Shift+Delete");
  assert.equal(get("close-hint").hidden, false);
  key("ArrowDown");
  assert.equal(key("Delete"), false);
  assert.equal(messages.length, 0);
  assert.equal(key("Delete", {shiftKey: true}), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages.map(message => message.params.tabIds?.[0]), ["t1"]);
  assert.equal(get("results").children.length, 2);
});
