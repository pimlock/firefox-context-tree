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
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  setAttribute(key, value) {
    this.attributes[key] = value;
  }
  removeAttribute(key) {
    delete this.attributes[key];
  }
  scrollIntoView() {}
  focus() {}
  click() {
    if (!this.disabled) this.onclick?.();
  }
}

function harness({
  enabled = false,
  granted = false,
  allow = true,
  saved = false,
  closedTabs = false,
  stored = {},
  os = "mac",
} = {}) {
  const values = {
    "searchIncludeBookmarks.v1": enabled,
    "searchIncludeSavedContexts.v1": saved,
    "searchIncludeRecentlyClosed.v1": closedTabs,
    ...stored,
  };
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
      request: async () => {
        requests++;
        if (allow) granted = true;
        return allow;
      },
    },
    storage: {
      local: {
        get: async () => ({...values}),
        set: async update => {
          Object.assign(values, update);
        },
      },
      onChanged: {addListener: () => {}},
    },
    bookmarks: {
      getTree: async () => {
        reads++;
        return [
          {
            children: [
              {
                title: "Research",
                children: [
                  {title: "Matching bookmark", url: "https://example.com/bookmark"},
                  {title: "", url: "https://example.com/untitled"},
                ],
              },
            ],
          },
        ];
      },
    },
    windows: {getCurrent: async () => ({id: 42})},
    tabs: {
      create: async options => {
        opened.push(options);
      },
    },
    runtime: {
      getPlatformInfo: async () => ({os}),
      sendMessage: async message => {
        messages.push(message);
        if (message.method === "context.list") return {ok: true, result: []};
        if (message.method === "palette.usage") return {ok: true, result: {}};
        if (message.method === "palette.tabs")
          return {
            ok: true,
            result: [
              {title: "Matching tab", url: "https://example.com/tab", tabId: "live", windowId: 42},
              {
                title: "Matching saved tab",
                url: "https://example.com/saved",
                tabId: "saved",
                windowId: null,
                contextName: "Saved",
              },
            ],
          };
        if (message.method === "tab.closed.list")
          return {
            ok: true,
            result: [{title: "Matching closed tab", url: "https://example.com/closed", sessionId: "session"}],
          };
        return {ok: true, result: {}};
      },
    },
  };
  const sandbox = pageContext({
    browser,
    document: {getElementById: get, createElement: () => new Element(), querySelector: get},
    window: {
      addEventListener: (event, listener) => listeners.set(event, listener),
      close: () => {
        closed = true;
      },
    },
    setInterval: () => {},
    hasTabAge: () => false,
  });
  vm.runInContext(source("search-preferences.js"), sandbox);
  vm.runInContext(source("shortcuts.js"), sandbox);
  vm.runInContext(
    "function spokenKeys() {} function keyCaps(keys) { return keys.map(key => key.symbol).join(' '); }",
    sandbox,
  );
  const keydown = event => {
    let prevented = false;
    let stopped = false;
    listeners.get("keydown")({
      ctrlKey: true,
      ...event,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {
        stopped = true;
      },
    });
    return {prevented, stopped};
  };
  return {
    sandbox,
    get,
    values,
    opened,
    messages,
    keydown,
    reads: () => reads,
    requests: () => requests,
    closed: () => closed,
  };
}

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

test("search shortcut settings save each recorded shortcut, reject duplicates, clear keys, and restore defaults", async () => {
  const h = harness();
  const shown = field => [field.children].flat().join(" ");
  vm.runInContext(source("search-settings.js"), h.sandbox);
  await settle();
  const saved = h.get("shortcut-saved");
  const closed = h.get("shortcut-closed");
  const reset = h.get("search-shortcuts-reset");
  const status = h.get("search-shortcuts-status");
  const send = (field, event) => field.onkeydown({preventDefault() {}, stopPropagation() {}, ...event});
  assert.equal(shown(saved), "⌘ P");
  assert.equal(reset.hidden, true);

  await send(saved, {key: "9", metaKey: true});
  assert.equal(h.values["searchShortcuts.v2"], undefined, "keys count only after a click on the shortcut");
  saved.onclick();
  assert.equal(shown(saved), "Press keys…");
  await send(saved, {key: "b", metaKey: true});
  assert.match(status.textContent, /different shortcut/);
  saved.onclick();
  await send(saved, {key: "m", metaKey: true, shiftKey: true});
  assert.equal(status.textContent, "The palette uses ⇧⌘M for an action. Choose another key.");
  assert.equal(h.values["searchShortcuts.v2"], undefined);
  assert.equal(shown(saved), "⌘ P");

  saved.onclick();
  await send(saved, {key: "9", metaKey: true});
  assert.equal(h.values["searchShortcuts.v2"].saved, "Meta+9");
  assert.equal(shown(saved), "⌘ 9");
  assert.equal(status.textContent, "");
  closed.onclick();
  await send(closed, {key: "Backspace"});
  assert.equal(h.values["searchShortcuts.v2"].closed, "");
  assert.equal(shown(closed), "Not set");

  saved.onclick();
  await send(saved, {key: "Escape"});
  saved.onclick();
  saved.onblur();
  assert.equal(shown(saved), "⌘ 9", "Esc or leaving the field keeps the shortcut");

  assert.equal(reset.hidden, false);
  await reset.onclick();
  assert.deepEqual(structuredClone(h.values["searchShortcuts.v2"]), {});
  assert.equal(shown(closed), "⌘ R");
  assert.equal(reset.hidden, true);
});

test("Settings says when a chosen source key gave way to a key of the palette, until the next change (#92)", async () => {
  const h = harness({stored: {"searchShortcuts.v1": {bookmarks: "Meta+D", saved: "Alt+X", closed: "Control+Shift+2"}}});
  for (const [source, name] of [
    ["bookmarks", "Bookmarks"],
    ["saved", "Parked contexts"],
  ])
    h.get(`shortcut-${source}-label`).textContent = name;
  vm.runInContext(source("search-settings.js"), h.sandbox);
  await settle();
  const note = h.get("search-shortcuts-note");
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, "The palette now uses ⌘D for an action, so Bookmarks no longer has it.");
  assert.equal(h.get("search-shortcuts-reset").hidden, false, "Alt+X is still a choice");
  await h.get("search-shortcuts-reset").onclick();
  assert.equal(note.hidden, true);

  // Another source has the default, so this one has no key. The note must be true then too.
  const none = harness({
    os: "linux",
    stored: {"searchShortcuts.v1": {bookmarks: "Control+D", saved: "", closed: "Control+B"}},
  });
  none.get("shortcut-bookmarks-label").textContent = "Bookmarks";
  vm.runInContext(source("search-settings.js"), none.sandbox);
  await settle();
  assert.equal([none.get("shortcut-bookmarks").children].flat().join(), "Not set");
  assert.equal(
    none.get("search-shortcuts-note").textContent,
    "The palette now uses Ctrl+D for an action, so Bookmarks no longer has it.",
  );
});
