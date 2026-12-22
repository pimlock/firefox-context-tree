import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import vm from "node:vm";

const COMPAT = readFileSync(join(import.meta.dirname, "..", "..", "chrome", "compat.js"), "utf8");

const event = () => ({addListener() {}, removeListener() {}, hasListener: () => false});

function loadCompat(chrome) {
  const context = vm.createContext({chrome});
  vm.runInContext(COMPAT, context);
  return vm.runInContext("browser", context);
}

function fakeChrome(overrides = {}) {
  return {
    runtime: {onMessage: event(), getManifest: () => ({action: {default_popup: "contexts.html"}})},
    windows: {getCurrent: async () => ({id: 1}), onRemoved: event()},
    tabs: {onUpdated: event(), onRemoved: event()},
    storage: {onChanged: event(), session: {}},
    sessions: {},
    commands: {getAll: async () => []},
    ...overrides,
  };
}

test("recently closed tabs and windows report when they closed in milliseconds, as Firefox does", async () => {
  const closedAt = 1_765_000_000;
  const browser = loadCompat(
    fakeChrome({
      sessions: {
        getRecentlyClosed: async () => [
          {lastModified: closedAt, tab: {sessionId: "t1", title: "Tab"}},
          {lastModified: closedAt - 5, window: {sessionId: "w1", tabs: []}},
        ],
      },
    }),
  );
  const closed = await browser.sessions.getRecentlyClosed();
  assert.deepEqual(
    closed.map(entry => entry.lastModified),
    [closedAt * 1000, (closedAt - 5) * 1000],
  );
  assert.equal(closed[0].tab.sessionId, "t1");
  assert.equal(closed[1].window.sessionId, "w1");
});

test("recently closed asks Chrome for at most its own limit of entries", async () => {
  const asked = [];
  const browser = loadCompat(
    fakeChrome({
      sessions: {
        getRecentlyClosed: async filter => {
          asked.push(filter.maxResults);
          return [];
        },
      },
    }),
  );
  await browser.sessions.getRecentlyClosed({maxResults: 100});
  await browser.sessions.getRecentlyClosed();
  assert.deepEqual(asked, [25, 25]);
});

test("a tab update leaves out Firefox's loadReplace, which Chrome refuses", async () => {
  const updates = [];
  const tabs = {...fakeChrome().tabs, update: async (...args) => updates.push(args)};
  await loadCompat(fakeChrome({tabs})).tabs.update(7, {url: "group.html#Trip", loadReplace: true});
  assert.deepEqual(structuredClone(updates), [[7, {url: "group.html#Trip"}]]);
});

test("commands keep the Firefox names the pages look up", async () => {
  const browser = loadCompat(
    fakeChrome({
      commands: {
        getAll: async () => [
          {name: "_execute_action", shortcut: "Ctrl+Shift+."},
          {name: "toggle-sidebar", shortcut: "Ctrl+Shift+S"},
          {name: "open-command-palette", shortcut: "Ctrl+Shift+,"},
        ],
      },
    }),
  );
  const names = (await browser.commands.getAll()).map(command => command.name);
  assert.deepEqual(names, ["_execute_browser_action", "_execute_sidebar_action", "open-command-palette"]);
});

// Loads compat.js as the service worker does and returns the Toggle sidebar command listener, the record it keeps and
// the errors and warnings it logs.
function loadWorkerCompat(sidePanelOpen) {
  let onCommand;
  const errors = [];
  const warnings = [];
  const chrome = fakeChrome({
    commands: {getAll: async () => [], onCommand: {addListener: listener => (onCommand = listener)}},
    sidePanel: {open: sidePanelOpen},
  });
  class ServiceWorkerGlobalScope {}
  const context = vm.createContext({
    chrome,
    ServiceWorkerGlobalScope,
    console: {error: message => errors.push(message), warn: message => warnings.push(message)},
  });
  context.self = Object.create(ServiceWorkerGlobalScope.prototype);
  vm.runInContext(COMPAT, context);
  return {
    press: (command, tab) => onCommand(command, tab),
    pressed: context.contextTreeSidebarCommands,
    errors,
    warnings,
  };
}

const settled = () => new Promise(done => setImmediate(done));
// Values made inside the vm context have its prototypes; a copy compares by structure.
const plain = value => JSON.parse(JSON.stringify(value));

test("the Toggle sidebar shortcut opens the side panel in the tab's window and records it", async () => {
  const opened = [];
  const worker = loadWorkerCompat(async options => opened.push(options));
  worker.press("toggle-sidebar", {id: 5, windowId: 7});
  // Chrome counts the shortcut as the user's action only while its event runs.
  assert.equal(opened.length, 1, "the side panel opens inside the command event");
  worker.press("open-command-palette", {id: 5, windowId: 7});
  await settled();
  assert.deepEqual(plain(opened), [{windowId: 7}]);
  assert.deepEqual(plain(worker.pressed.map(({windowId, result}) => ({windowId, result}))), [
    {windowId: 7, result: "opened"},
  ]);
  assert.deepEqual(worker.errors, []);
});

test("a Toggle sidebar shortcut that opens no side panel says why", async () => {
  const worker = loadWorkerCompat(async () => {
    throw new Error("`sidePanel.open()` may only be called in response to a user gesture.");
  });
  worker.press("toggle-sidebar", {id: 5, windowId: 7});
  worker.press("toggle-sidebar", undefined);
  await settled();
  assert.deepEqual(plain(worker.pressed.map(entry => entry.result)), [
    "failed: `sidePanel.open()` may only be called in response to a user gesture.",
    "no tab",
  ]);
  // A failed open is a fault; a focused window without a tab, such as DevTools, is only a note.
  assert.equal(worker.errors.length, 1);
  assert.match(worker.errors[0], /did not open: `sidePanel.open\(\)` may only/);
  assert.equal(worker.warnings.length, 1);
  assert.match(worker.warnings[0], /has no tab/);
});

test("the record of Toggle sidebar presses keeps only the last few", () => {
  const worker = loadWorkerCompat(async () => {});
  for (let i = 0; i < 15; i += 1) worker.press("toggle-sidebar", {id: i, windowId: i});
  assert.deepEqual(plain(worker.pressed.map(entry => entry.windowId)), [5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
});

test("a native host Chrome cannot start fails with Firefox's one message for it; other errors stay as they are", () => {
  const firefox = "No such native application context_tree";
  for (const [chromeMessage, expected] of [
    ["Specified native messaging host not found.", firefox],
    ["Access to the specified native messaging host is forbidden.", firefox],
    ["Native host has exited.", "Native host has exited."],
  ]) {
    let disconnect;
    const chrome = fakeChrome();
    chrome.runtime.connectNative = () => ({onDisconnect: {addListener: listener => (disconnect = listener)}});
    const port = loadCompat(chrome).runtime.connectNative("context_tree");
    let error;
    port.onDisconnect.addListener(closed => (error = closed.error?.message));
    chrome.runtime.lastError = {message: chromeMessage};
    disconnect();
    assert.equal(error, expected);
    assert.equal(port.error.message, expected, "the port the extension holds has it too");
  }
});
