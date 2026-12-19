"use strict";

// The sidebar's Move to… routing to the command palette, and the tab note dialog.
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {pageContext} = require("./helpers/i18n");

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
};

function fakeDocument() {
  const registry = new Map();
  const document = {activeElement: null, addEventListener() {}};
  class Node {
    constructor(tag = "div") {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = {};
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = "";
      this.text = "";
      this.open = false;
      this.style = {};
    }
    get id() {
      return this.attributes.id ?? "";
    }
    set id(value) {
      this.attributes.id = value;
      registry.set(value, this);
    }
    get textContent() {
      return this.text + this.children.map(child => child.textContent).join("");
    }
    set textContent(value) {
      this.text = String(value);
      this.children = [];
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.text = "";
      this.children = [...nodes];
    }
    setAttribute(key, value) {
      if (key === "id") this.id = String(value);
      else this.attributes[key] = String(value);
    }
    getAttribute(key) {
      return this.attributes[key] ?? null;
    }
    removeAttribute(key) {
      delete this.attributes[key];
    }
    addEventListener() {}
    focus() {
      document.activeElement = this;
    }
    scrollIntoView() {}
    getBoundingClientRect() {
      return {width: 0};
    }
    get classList() {
      return {toggle() {}, remove() {}};
    }
    querySelector(selector) {
      for (const child of this.children) {
        if (selector === `.${child.className}`) return child;
        const found = child.querySelector?.(selector);
        if (found) return found;
      }
      return null;
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
    }
  }
  document.getElementById = id => {
    if (!registry.has(id)) new Node().id = id;
    return registry.get(id);
  };
  document.createElement = tag => new Node(tag);
  return document;
}

function sidebar({platform = "Linux", openPopupError = null} = {}) {
  const document = fakeDocument();
  const events = new Proxy({}, {get: () => ({addListener() {}})});
  const popups = new Map();
  const opened = [];
  let openedSync = false;
  const browser = {
    tabs: events,
    storage: events,
    runtime: events,
    browserAction: {
      setPopup: async ({windowId, popup}) => {
        if (popup === null) popups.delete(windowId);
        else popups.set(windowId, popup);
      },
      openPopup: ({windowId}) => {
        openedSync = true;
        const popup = popups.get(windowId) ?? "contexts.html";
        if (openPopupError) return Promise.reject(new Error(openPopupError));
        opened.push({windowId, popup});
        return Promise.resolve();
      },
    },
    windows: {
      onRemoved: events.onRemoved,
      getCurrent: () => new Promise(() => {}),
    },
  };
  const context = pageContext({
    document,
    browser,
    URLSearchParams,
    window: {addEventListener() {}},
    setInterval() {},
    getComputedStyle: () => ({}),
    navigator: {platform},
    setTimeout() {},
    clearTimeout() {},
  });
  const run = code => vm.runInContext(code, context);
  run(readFileSync(join(__dirname, "../extension/shortcuts.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/status-line.js"), "utf8"));
  run(readFileSync(join(__dirname, "../extension/sidebar.js"), "utf8"));
  const calls = [];
  context.recordCall = (method, params) => {
    calls.push(structuredClone({method, params}));
    return {moved: params.tabIds?.length};
  };
  run("windowId = 7; call = async (method, params) => recordCall(method, params); render = async () => {};");
  const get = id => document.getElementById(id);
  return {
    run,
    get,
    calls,
    opened,
    popups,
    wasOpenedSync: () => openedSync,
    document,
  };
}

test("openMovePalette opens the command palette directly in Move mode synchronously", async () => {
  const {run, opened, popups, wasOpenedSync} = sidebar();
  run('openMovePalette([{id: "t1"}])');
  assert.equal(wasOpenedSync(), true);
  await settle();
  assert.deepEqual(opened, [{windowId: 7, popup: "contexts.html#move?tab=t1"}]);
  assert.equal(popups.has(7), false);

  run('openMovePalette([{id: "t1"}, {id: "t2"}], true)');
  await settle();
  assert.deepEqual(opened[1], {windowId: 7, popup: "contexts.html#move?tab=t1&tab=t2&descendants=1"});
});

test("openMovePalette ignores an empty tab list and #move-selected opens Move for selected tabs", async () => {
  const {run, get, opened} = sidebar();
  run("openMovePalette([])");
  await settle();
  assert.deepEqual(opened, []);

  run('orderedTabs = [{id: "t1"}, {id: "t2"}, {id: "t3"}]; selection.add("t1"); selection.add("t3");');
  get("move-selected").onclick();
  await settle();
  assert.deepEqual(opened, [{windowId: 7, popup: "contexts.html#move?tab=t1&tab=t3"}]);
});

test("errors opening the move palette are shown in the sidebar status line", async () => {
  const {run, get} = sidebar({openPopupError: "Popup blocked"});
  run('orderedTabs = [{id: "t1"}]; selection.add("t1");');
  get("move-selected").onclick();
  await settle();
  assert.equal(get("status").textContent, "Popup blocked");
});

const noteKey = (get, extra) => {
  const event = {
    key: "Enter",
    isComposing: false,
    metaKey: false,
    ctrlKey: false,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...extra,
  };
  get("note-form").onkeydown(event);
  return event;
};

for (const [name, modifier] of [
  ["Cmd+Enter", {metaKey: true}],
  ["Ctrl+Enter", {ctrlKey: true}],
]) {
  test(`${name} in the tab note dialog saves the note`, async () => {
    const {run, get, calls} = sidebar();
    run('editNote({id: "t1", note: "Old"})');
    get("tab-note").value = "Main repo for the Context Tree.";
    assert.equal(noteKey(get, modifier).defaultPrevented, true);
    await settle();
    assert.equal(get("note-dialog").open, false);
    assert.deepEqual(calls, [{method: "tab.note.set", params: {tabId: "t1", note: "Main repo for the Context Tree."}}]);
  });
}

test("plain Enter in the tab note dialog adds a line instead of saving", async () => {
  const {run, get, calls} = sidebar();
  run('editNote({id: "t1"})');
  assert.equal(noteKey(get).defaultPrevented, false);
  await settle();
  assert.equal(get("note-dialog").open, true);
  assert.deepEqual(calls, []);
});

test("opening another tab note clears an error from the previous dialog", async () => {
  const {run, get} = sidebar();
  run('call = async () => { throw new Error("Tab no longer exists."); }');
  run('editNote({id: "t1", note: "First note"})');
  await run("saveNote()");
  assert.equal(get("note-status").textContent, "Tab no longer exists.");

  get("note-dialog").close();
  run("call = async () => ({})");
  run('editNote({id: "t2", note: "Second note"})');
  assert.equal(get("note-status").textContent, "");
  assert.equal(get("note-dialog").open, true);
  assert.equal(get("tab-note").value, "Second note");
});

test("Cmd+Enter while composing text in the tab note does not save", async () => {
  const {run, get, calls} = sidebar();
  run('editNote({id: "t1"})');
  assert.equal(noteKey(get, {metaKey: true, isComposing: true}).defaultPrevented, false);
  await settle();
  assert.equal(get("note-dialog").open, true);
  assert.deepEqual(calls, []);
});

test("Save note shows the platform's save shortcut", () => {
  assert.equal(sidebar().get("save-note-key").textContent, "Ctrl+↵");
  assert.equal(sidebar({platform: "MacIntel"}).get("save-note-key").textContent, "⌘↵");
});
