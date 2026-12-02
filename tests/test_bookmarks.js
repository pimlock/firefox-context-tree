"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {pageContext} = require("./helpers/i18n");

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
  click() { if (!this.disabled) this.onclick?.(); }
}

function harness({enabled = false, granted = false, allow = true, saved = false, closedTabs = false} = {}) {
  const values = {"searchIncludeBookmarks.v1": enabled, "searchIncludeSavedContexts.v1": saved,
    "searchIncludeRecentlyClosed.v1": closedTabs};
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
  const listeners = new Map();
  const browser = {
    extension: {getViews: () => []},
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
        {title: "Matching saved tab", url: "https://example.com/saved", tabId: "saved", windowId: null, contextName: "Saved"},
      ]};
      if (message.method === "tab.closed.list") return {ok: true, result: [
        {title: "Matching closed tab", url: "https://example.com/closed", sessionId: "session"},
      ]};
      return {ok: true, result: {}};
    }},
  };
  const sandbox = pageContext({browser,
    document: {getElementById: get, createElement: () => new Element(), querySelector: get},
    window: {addEventListener: (event, listener) => listeners.set(event, listener), close: () => { closed = true; }},
    setInterval: () => {}, hasTabAge: () => false,
  });
  vm.runInContext(source("search-preferences.js"), sandbox);
  const keydown = event => {
    let prevented = false;
    let stopped = false;
    listeners.get("keydown")({ctrlKey: true, ...event,
      preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; }});
    return {prevented, stopped};
  };
  return {sandbox, get, values, opened, messages, keydown, reads: () => reads, requests: () => requests, closed: () => closed};
}

async function palette(options) {
  const h = harness(options);
  vm.runInContext(source("contexts.js"), h.sandbox);
  await settle();
  await vm.runInContext('setMode("search-tabs")', h.sandbox);
  return h;
}

test("bookmark access is optional, defaults off, and is requested only when enabled", async () => {
  const h = await palette();
  assert.equal(h.reads(), 0);
  assert.equal(h.requests(), 0);
  assert.equal(h.get("toggle-bookmarks").attributes["aria-pressed"], "false");
  h.get("search").value = "matching";
  assert.deepEqual(h.keydown({key: "b"}), {prevented: true, stopped: true});
  await settle();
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
  await vm.runInContext('setMode("search-tabs")', h.sandbox);
  assert.equal(h.get("results").children.length, 3);
  await vm.runInContext('setMode("commands")', h.sandbox);
  assert.equal(h.get("search-sources").hidden, true);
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
  assert.equal(h.get("search-sources").hidden, true);
});

test("one Search tabs command combines independently enabled sources without clearing the query", async () => {
  const h = await palette({enabled: true, granted: true});
  await vm.runInContext('setMode("commands")', h.sandbox);
  const commands = vm.runInContext('matches.filter(item => /search|recent tabs/i.test(item.label))', h.sandbox);
  assert.deepEqual(Array.from(commands, item => item.label), ["Search tabs"]);
  await commands[0].run();
  assert.equal(h.messages.filter(message => message.params?.commandId === "search-tabs").length, 1);
  const kinds = () => h.get("results").children.map(row => row.dataset.kind);
  h.get("search").value = "matching";
  h.get("search").oninput();
  assert.deepEqual(kinds(), ["tab", "bookmark"]);
  assert.equal(h.messages.some(message => message.method === "tab.closed.list"), false);
  await h.get("toggle-saved").onclick();
  await h.get("toggle-closed").onclick();
  assert.deepEqual(kinds(), ["tab", "saved", "closed", "bookmark"]);
  assert.equal(h.get("search").value, "matching");
  await h.get("toggle-saved").onclick();
  assert.deepEqual(kinds(), ["tab", "closed", "bookmark"]);
  assert.equal(h.values["searchIncludeSavedContexts.v1"], false);
  assert.equal(h.values["searchIncludeRecentlyClosed.v1"], true);
  const closed = h.get("results").children[1];
  assert.equal(closed.children[0].children.at(-1).textContent, "Recently closed");
  assert.equal(closed.children.length, 2);
  closed.onclick();
  await settle();
  assert.equal(h.messages.at(-1).method, "tab.closed.restore");
  assert.equal(h.messages.at(-1).params.sessionId, "session");
});

test("saved scopes load on entry and a late closed-tab response cannot restore a disabled scope", async () => {
  const h = await palette({saved: true, closedTabs: true});
  assert.equal(h.get("toggle-saved").attributes["aria-pressed"], "true");
  assert.deepEqual(h.get("results").children.map(row => row.dataset.kind), ["tab", "saved", "closed"]);
  await h.get("toggle-closed").onclick();
  assert.deepEqual(h.get("results").children.map(row => row.dataset.kind), ["tab", "saved"]);
  let resolve;
  const send = h.sandbox.browser.runtime.sendMessage;
  h.sandbox.browser.runtime.sendMessage = message => message.method === "tab.closed.list"
    ? new Promise(done => { resolve = done; }) : send(message);
  const pending = h.get("toggle-closed").onclick();
  await settle();
  await h.get("toggle-closed").onclick();
  resolve({ok: true, result: [{title: "Late tab", sessionId: "late"}]});
  await pending;
  assert.deepEqual(h.get("results").children.map(row => row.dataset.kind), ["tab", "saved"]);
  assert.equal(h.get("toggle-closed").attributes["aria-pressed"], "false");
});

test("search shortcuts toggle both tab sources and ignore repeats and other views", async () => {
  const h = await palette();
  h.get("search").value = "matching";
  h.get("search").oninput();
  const saved = {code: "Digit1", key: "!", shiftKey: true};
  const closed = {code: "Digit2", key: "@", shiftKey: true};
  assert.equal(h.keydown(saved).prevented, true);
  assert.equal(h.keydown(closed).prevented, true);
  await settle();
  assert.deepEqual(h.get("results").children.map(row => row.dataset.kind), ["tab", "saved", "closed"]);
  assert.equal(h.keydown({...saved, repeat: true}).prevented, true);
  assert.equal(h.keydown({...closed, isComposing: true}).prevented, false);
  await settle();
  assert.equal(h.get("search").value, "matching");
  assert.equal(h.values["searchIncludeSavedContexts.v1"], true);
  assert.equal(h.values["searchIncludeRecentlyClosed.v1"], true);
  assert.equal(h.keydown(saved).prevented, true);
  await settle();
  assert.equal(h.values["searchIncludeSavedContexts.v1"], false);
  await vm.runInContext('setMode("commands")', h.sandbox);
  assert.equal(h.keydown(closed).prevented, false);
  assert.equal(h.values["searchIncludeRecentlyClosed.v1"], true);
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

test("search shortcut settings save custom keys, reject duplicates, clear keys, and restore defaults", async () => {
  const h = harness();
  vm.runInContext(source("search-settings.js"), h.sandbox);
  await settle();
  const saved = h.get("shortcut-saved");
  const closed = h.get("shortcut-closed");
  const status = h.get("search-shortcuts-status");
  const form = h.get("search-shortcuts-form");
  const submit = () => form.onsubmit({preventDefault() {}});
  const send = (field, event) => field.onkeydown({preventDefault() {}, stopPropagation() {}, ...event});
  assert.equal(saved.value, "Ctrl+Shift+1");
  send(saved, {key: "b", ctrlKey: true});
  await submit();
  assert.match(status.textContent, /different shortcut/);
  assert.equal(h.values["searchShortcuts.v1"], undefined);
  send(saved, {key: "9", metaKey: true});
  send(closed, {key: "Backspace"});
  await submit();
  assert.equal(h.values["searchShortcuts.v1"].saved, "Meta+9");
  assert.equal(h.values["searchShortcuts.v1"].closed, "");

  vm.runInContext(source("contexts.js"), h.sandbox);
  await settle();
  await vm.runInContext('setMode("search-tabs")', h.sandbox);
  assert.equal(h.get("key-saved").textContent, "Meta+9");
  assert.equal(h.get("toggle-saved").attributes["aria-keyshortcuts"], "Meta+9");
  assert.equal(h.get("key-closed").hidden, true);
  assert.equal(h.keydown({key: "@", code: "Digit2", shiftKey: true}).prevented, false);
  assert.equal(h.keydown({key: "9", code: "Digit9", ctrlKey: false, metaKey: true}).prevented, true);
  await settle();
  assert.equal(h.get("results").children.some(row => row.dataset.kind === "saved"), true);

  h.get("search-shortcuts-reset").onclick();
  assert.equal(saved.value, "Ctrl+Shift+1");
  await submit();
  assert.equal(h.values["searchShortcuts.v1"].closed, "Control+Shift+2");
});

test("palette actions use the window's sidebar selection and keep its order", async () => {
  const h = harness();
  const selected = [
    {id: "second", title: "Tab [B]", url: "https://example.com/b"},
    {id: "first", title: "Tab A", url: "https://example.com/a"},
  ];
  h.sandbox.browser.extension.getViews = ({type, windowId}) => {
    assert.equal(type, "sidebar");
    assert.equal(windowId, 42);
    return [{selectedTabs: () => selected}];
  };
  let clipboard;
  h.sandbox.navigator = {clipboard: {writeText: async text => { clipboard = text; }}};
  vm.runInContext(source("tab-links.js"), h.sandbox);
  vm.runInContext(source("contexts.js"), h.sandbox);
  await settle();
  const run = label => vm.runInContext(`entries.find(entry => entry.label === ${JSON.stringify(label)}).run()`, h.sandbox);
  await run("Copy selected tabs as Markdown");
  assert.equal(clipboard, "[Tab \\[B\\]](<https://example.com/b>)\n[Tab A](<https://example.com/a>)");
  await run("Close selected tabs");
  assert.deepEqual(structuredClone(h.messages.find(m => m.method === "tab.close").params),
    {windowId: 42, tabIds: ["second", "first"], includeFoldedBranches: true});
  vm.runInContext('contexts = [{id: "dest", name: "Destination", windowId: null}]', h.sandbox);
  await run("Move selected tabs to…");
  assert.equal(h.get("panel-title").textContent, "Move 2 selected tabs");
  h.get("move-children").checked = true;
  await run("Destination");
  assert.deepEqual(structuredClone(h.messages.find(m => m.method === "tab.move").params),
    {windowId: 42, contextId: "dest", tabIds: ["second", "first"], includeDescendants: true});
});

test("closing from the palette with no sidebar uses only the active tab as its root", async () => {
  const h = harness();
  const send = h.sandbox.browser.runtime.sendMessage;
  h.sandbox.browser.runtime.sendMessage = message => message.method === "palette.tabs"
    ? {ok: true, result: [{tabId: "other"}, {tabId: "current", active: true}]} : send(message);
  vm.runInContext(source("contexts.js"), h.sandbox);
  await settle();
  await vm.runInContext('entries.find(entry => entry.label === "Close current tab").run()', h.sandbox);
  assert.deepEqual(structuredClone(h.messages.find(m => m.method === "tab.close").params),
    {windowId: 42, tabIds: ["current"], includeFoldedBranches: true});
});

test("context picker confirms closing the chosen open context and keeps it in the filtered list", async () => {
  const h = harness();
  const send = h.sandbox.browser.runtime.sendMessage;
  const parks = [];
  h.sandbox.browser.runtime.sendMessage = async message => {
    if (message.method === "context.list") return {ok: true, result: [
      {id: "target", name: "Docs", windowId: 73}, {id: "saved", name: "Saved", windowId: null, tabs: 1},
    ]};
    if (message.method === "context.park") {
      parks.push(structuredClone(message.params));
      return {ok: true, result: {saved: true, tabs: 2, warning: ""}};
    }
    return send(message);
  };
  vm.runInContext(source("contexts.js"), h.sandbox);
  await settle();
  await vm.runInContext('setMode("contexts")', h.sandbox);
  assert.equal(h.get("results").children[1].children.length, 2);
  h.get("search").value = "docs";
  h.get("search").oninput();
  const button = h.get("results").children[0].children.at(-1);
  assert.equal(button.attributes["aria-label"], "Save and close context: Docs");
  const dialog = h.get("park-dialog");
  dialog.showModal = () => {};
  button.onclick({stopPropagation() {}});
  dialog.returnValue = "cancel";
  await dialog.onclose();
  assert.deepEqual(parks, []);
  button.onclick({stopPropagation() {}});
  dialog.returnValue = "park";
  await dialog.onclose();
  assert.deepEqual(parks, [{windowId: 73, contextId: "target"}]);
  assert.equal(h.get("search").value, "docs");
  const [row] = h.get("results").children;
  assert.equal(row.children.length, 2);
  assert.equal(row.children[1].textContent, "Saved · 2 tabs");
});

test("the picker can cancel or confirm permanent deletion of an unloaded empty context", async () => {
  const h = harness();
  const send = h.sandbox.browser.runtime.sendMessage;
  h.sandbox.browser.runtime.sendMessage = message => message.method === "context.list"
    ? {ok: true, result: [{id: "empty", name: "Empty", windowId: null, tabs: 0}]} : send(message);
  vm.runInContext(source("contexts.js"), h.sandbox);
  await settle();
  await vm.runInContext('setMode("contexts")', h.sandbox);
  h.get("results").children[0].onclick();
  const dialog = h.get("park-dialog");
  dialog.showModal = () => {};
  h.get("delete-context").onclick();
  assert.match(h.get("park-title").textContent, /Permanently delete “Empty”/);
  assert.match(h.get("park-description").textContent, /0 saved tabs/);
  dialog.returnValue = "cancel";
  await dialog.onclose();
  assert.equal(h.messages.some(m => m.method === "context.delete"), false);
  h.get("delete-context").onclick();
  dialog.returnValue = "delete";
  await dialog.onclose();
  assert.deepEqual(structuredClone(h.messages.find(m => m.method === "context.delete").params),
    {windowId: 42, contextId: "empty", expectedTabs: 0});
  assert.equal(h.get("results").children.length, 0);
  assert.equal(h.get("actions").hidden, true);
});
