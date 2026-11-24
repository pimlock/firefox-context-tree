"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const root = join(__dirname, "..", "extension");
const source = file => readFileSync(join(root, file), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));

class Element {
  constructor() {
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.value = "";
    this.hidden = false;
    this.parentElement = {};
    this.classList = {add: () => {}};
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  scrollIntoView() {}
  focus() {}
}

function harness({enabled = false, granted = false, allow = true} = {}) {
  const values = {"searchIncludeBookmarks.v1": enabled};
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let reads = 0;
  let requests = 0;
  let closed = false;
  const opened = [];
  const messages = [];
  const browser = {
    permissions: {
      contains: async () => granted,
      request: async () => { requests++; if (allow) granted = true; return allow; },
    },
    storage: {
      local: {get: async () => ({...values}), set: async update => { Object.assign(values, update); }},
      onChanged: {addListener: () => {}},
    },
    bookmarks: {getTree: async () => {
      reads++;
      return [{children: [{title: "Research", children: [
        {title: "Matching bookmark", url: "https://example.com/bookmark"},
        {title: "", url: "https://example.com/untitled"},
      ]}]}];
    }},
    windows: {getCurrent: async () => ({id: 42})},
    tabs: {create: async options => { opened.push(options); }},
    runtime: {sendMessage: async message => {
      messages.push(message);
      if (message.palette) return true;
      if (message.method === "context.list") return {ok: true, result: []};
      if (message.method === "palette.usage") return {ok: true, result: {}};
      if (message.method === "palette.tabs") return {ok: true, result: [
        {title: "Matching tab", url: "https://example.com/tab", tabId: "live", windowId: 42},
      ]};
      return {ok: true, result: {}};
    }},
  };
  const sandbox = vm.createContext({browser,
    document: {getElementById: get, createElement: () => new Element(), querySelector: get},
    window: {addEventListener: () => {}, close: () => { closed = true; }},
    setInterval: () => {}, hasTabAge: () => false,
  });
  vm.runInContext(source("search-preferences.js"), sandbox);
  return {sandbox, get, values, opened, messages, reads: () => reads, requests: () => requests, closed: () => closed};
}

async function palette(options) {
  const h = harness(options);
  vm.runInContext(source("contexts.js"), h.sandbox);
  await settle();
  await vm.runInContext('setMode("all")', h.sandbox);
  return h;
}

test("bookmark access is optional, defaults off, and is requested only when enabled", async () => {
  const h = await palette();
  assert.equal(h.reads(), 0);
  assert.equal(h.requests(), 0);
  assert.equal(h.get("toggle-bookmarks").attributes["aria-pressed"], "false");
  h.get("search").value = "matching";
  let prevented = false;
  let stopped = false;
  h.get("search").onkeydown({key: "b", ctrlKey: true,
    preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; }});
  await settle();
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(h.requests(), 1);
  assert.equal(h.values["searchIncludeBookmarks.v1"], true);
  assert.equal(h.reads(), 1);
  assert.equal(h.get("search").value, "matching");
  assert.equal(h.get("results").children.length, 2);
  const bookmark = h.get("results").children[1];
  assert.equal(bookmark.children[0].children.at(-1).textContent, "Bookmark");
  assert.equal(bookmark.children.length, 2);
  bookmark.onclick();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.opened)), [{windowId: 42, url: "https://example.com/bookmark", active: true}]);
  assert.equal(h.closed(), true);
  assert.equal(h.messages.some(message => message.method === "tab.close"), false);
});

test("bookmark toggle preserves the query and matches bookmark folders and URLs", async () => {
  const h = await palette({enabled: true, granted: true});
  h.get("search").value = "research bookmark";
  h.get("search").oninput();
  assert.equal(h.get("results").children.length, 1);
  await h.get("toggle-bookmarks").onclick();
  assert.equal(h.values["searchIncludeBookmarks.v1"], false);
  assert.equal(h.get("search").value, "research bookmark");
  assert.equal(h.get("results").children.length, 0);
  await h.get("toggle-bookmarks").onclick();
  assert.equal(h.get("results").children.length, 1);
  assert.equal(h.reads(), 1);
  await vm.runInContext('setMode("current")', h.sandbox);
  assert.equal(h.get("results").children.length, 3);
  await vm.runInContext('setMode("recent")', h.sandbox);
  assert.equal(h.get("results").children.length, 3);
  await vm.runInContext('setMode("commands")', h.sandbox);
  assert.equal(h.get("toggle-bookmarks").hidden, true);
  assert.equal(vm.runInContext("matches.some(item => item.bookmark)", h.sandbox), false);
});

test("denied or revoked bookmark access leaves tab search available", async () => {
  const h = await palette({enabled: true, allow: false});
  assert.equal(h.reads(), 0);
  await h.get("toggle-bookmarks").onclick();
  assert.equal(h.reads(), 0);
  assert.match(h.get("status").textContent, /Allow bookmark access/);
  assert.equal(h.get("results").children.length, 1);
  assert.equal(h.get("toggle-bookmarks").attributes["aria-pressed"], "false");
});

test("a delayed bookmark read cannot replace a different search view", async () => {
  const h = await palette();
  let resolve;
  h.sandbox.browser.bookmarks.getTree = () => new Promise(done => { resolve = done; });
  const toggling = h.get("toggle-bookmarks").onclick();
  await settle();
  await vm.runInContext('setMode("contexts")', h.sandbox);
  resolve([{children: [{title: "Late bookmark", url: "https://example.com"}]}]);
  await toggling;
  assert.equal(h.get("results").children.length, 0);
  assert.equal(h.get("toggle-bookmarks").hidden, true);
});

test("settings save the bookmark preference and recover after permission denial", async () => {
  const h = harness();
  vm.runInContext(source("search-settings.js"), h.sandbox);
  await settle();
  assert.equal(h.get("search-bookmarks").checked, false);
  h.get("search-bookmarks").checked = true;
  await h.get("search-bookmarks").onchange();
  assert.equal(h.values["searchIncludeBookmarks.v1"], true);
  assert.equal(h.requests(), 1);
  const denied = harness({allow: false});
  vm.runInContext(source("search-settings.js"), denied.sandbox);
  await settle();
  denied.get("search-bookmarks").checked = true;
  await denied.get("search-bookmarks").onchange();
  assert.equal(denied.get("search-bookmarks").checked, false);
  assert.equal(denied.get("search-bookmarks").disabled, false);
  assert.match(denied.get("search-status").textContent, /Allow bookmark access/);
});
