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
    windows: {getCurrent: async () => ({id: 1}), getAll: async () => [], onRemoved: event()},
    tabs: {onCreated: event(), onUpdated: event(), onRemoved: event()},
    storage: {onChanged: event(), session: {get: async () => ({}), set: async () => {}}},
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
          {lastModified: closedAt, tab: {sessionId: "t1", title: "Tab", lastAccessed: 0}},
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
  assert.equal(closed[0].tab.lastAccessed, undefined, "Chrome's 0 means that it does not know");
  assert.equal(closed[1].window.sessionId, "w1");
  assert.ok(!("tab" in closed[1]));
});

test("a blank tab is not a closed tab, as the extension closes those it opened a context with", async () => {
  const entry = (sessionId, url) => ({lastModified: 1, tab: {sessionId, url, windowId: 0}});
  const listed = [entry("2", "about:blank"), entry("1", "https://example.com/"), {lastModified: 1, window: {tabs: []}}];
  const browser = loadCompat(fakeChrome({sessions: {getRecentlyClosed: async () => listed}}));
  const closed = await browser.sessions.getRecentlyClosed();
  assert.deepEqual(
    closed.map(({tab}) => tab?.sessionId),
    ["1", undefined],
  );
});

test("the worker knows whether the window of a closed tab is gone, also after Chrome stopped it", async () => {
  const stored = {};
  const list = [];
  let open = [1, 2, 3];
  let removed;
  let created;
  let updated;
  const start = () => {
    [removed, created, updated] = [[], [], []];
    const on = {addListener: listener => removed.push(listener)};
    const chrome = fakeChrome({
      commands: {getAll: async () => [], onCommand: event()},
      sessions: {getRecentlyClosed: async () => list.map(id => ({lastModified: 1, tab: {sessionId: id, windowId: 0}}))},
      windows: {onRemoved: event(), getAll: async () => open.map(id => ({id}))},
      storage: {
        onChanged: event(),
        session: {
          get: async key => ({[key]: structuredClone(stored[key])}),
          set: async values => void Object.assign(stored, plain(values)),
        },
      },
    });
    chrome.tabs.onRemoved = on;
    chrome.tabs.onCreated = {addListener: listener => created.push(listener)};
    chrome.tabs.onUpdated = {addListener: listener => updated.push(listener)};
    class ServiceWorkerGlobalScope {}
    const context = vm.createContext({chrome, ServiceWorkerGlobalScope});
    context.self = Object.create(ServiceWorkerGlobalScope.prototype);
    vm.runInContext(COMPAT, context);
    return vm.runInContext("browser", context);
  };
  const close = (id, windowId) => {
    for (const listener of removed) listener(id, {windowId});
  };
  const remove = (...windowIds) => {
    for (const windowId of windowIds) close(1, windowId);
  };
  const seen = async browser =>
    Object.fromEntries(
      (await browser.sessions.getRecentlyClosed()).map(({tab}) => [
        tab.sessionId,
        tab.windowIsGone ? "gone" : tab.windowId,
      ]),
    );

  list.push("10");
  let browser = start();
  assert.deepEqual(await seen(browser), {10: "gone"}, "closed before Chrome started");

  // Two tabs of one window at once: the first event finds both listed.
  list.unshift("12", "11");
  remove(1);
  await settled();
  remove(1);
  assert.deepEqual(await seen(browser), {10: "gone", 11: 1, 12: 1});

  // Tabs of two windows at once: Chrome numbers them in the order they closed.
  list.unshift("14", "13");
  remove(2, 3);
  // A tab while another window closes with its two tabs, which Chrome lists as a window.
  await settled();
  list.unshift("15");
  remove(3, 2, 3);
  assert.deepEqual(await seen(browser), {10: "gone", 11: 1, 12: 1, 13: 2, 14: 3, 15: -1});
  browser = start();
  open = [2];
  assert.deepEqual(await seen(browser), {10: "gone", 11: "gone", 12: "gone", 13: 2, 14: "gone", 15: -1});
  open = [4];
  assert.equal((await seen(browser))[15], "gone", "whichever window it was, it is gone");

  // Chrome lists no closed new-tab page, so the tab that closes with it is the other window's, also after a stop.
  open = [5, 6];
  for (const id of [50, 51]) for (const listener of created) listener({id, url: "", pendingUrl: "chrome://newtab/"});
  for (const listener of updated) listener(51, {url: "https://example.com/"});
  await seen(browser);
  browser = start();
  list.unshift("16");
  close(50, 5);
  close(60, 6);
  await settled();
  list.unshift("17");
  close(51, 5);
  const last = await seen(browser);
  assert.deepEqual([last[16], last[17]], [6, 5]);
});

// A window 1 that asks, and a window 2 in which Chrome reopens the tab of a window that is gone.
function strayingChrome({fails = false} = {}) {
  const tabs = [
    {id: 11, windowId: 1, active: true},
    {id: 21, windowId: 2, active: true},
  ];
  const closed = [{lastModified: 1, tab: {sessionId: "5", windowId: 0, url: "https://example.com/"}}];
  const stored = {};
  const removed = [];
  let restored = 0;
  const show = tab => {
    for (const other of tabs) if (other.windowId === tab.windowId) other.active = other === tab;
    return {...tab};
  };
  const chrome = fakeChrome({
    commands: {getAll: async () => [], onCommand: event()},
    windows: {
      onRemoved: event(),
      get: async id => ({id, type: id === 3 ? "popup" : "normal"}),
      getAll: async () => [{id: 1}, {id: 2}, {id: 3}],
    },
    storage: {
      onChanged: event(),
      session: {
        get: async key => ({[key]: structuredClone(stored[key])}),
        set: async values => void Object.assign(stored, plain(values)),
      },
    },
    sessions: {
      getRecentlyClosed: async () => structuredClone(closed),
      restore: async () => {
        restored += 1;
        closed.shift();
        const tab = {id: 100, windowId: 2};
        tabs.push(tab);
        return {tab: show(tab)};
      },
    },
    tabs: {
      onCreated: event(),
      onUpdated: event(),
      onRemoved: {addListener: listener => removed.push(listener)},
      query: async () => tabs.filter(tab => tab.active).map(tab => ({...tab})),
      move: async (id, {windowId}) => {
        if (fails) throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
        Object.assign(
          tabs.find(tab => tab.id === id),
          {windowId},
        );
      },
      update: async id => show(tabs.find(tab => tab.id === id)),
      remove: async id => {
        const [{windowId}] = tabs.splice(
          tabs.findIndex(tab => tab.id === id),
          1,
        );
        closed.unshift({lastModified: 2, tab: {sessionId: "6", windowId: 0, url: "https://example.com/"}});
        for (const listener of removed) listener(id, {windowId, isWindowClosing: false});
      },
    },
  });
  class ServiceWorkerGlobalScope {}
  const context = vm.createContext({chrome, ServiceWorkerGlobalScope});
  context.self = Object.create(ServiceWorkerGlobalScope.prototype);
  vm.runInContext(COMPAT, context);
  return {browser: vm.runInContext("browser", context), tabs, restored: () => restored};
}

test("a tab that Chrome reopens in another window is brought to the one that asked", async () => {
  const {browser, tabs} = strayingChrome();
  await browser.sessions.getRecentlyClosed();
  const {tab} = await browser.sessions.restore("5", 1);
  assert.deepEqual([tab.id, tab.windowId, tab.active], [100, 1, true]);
  const active = tabs.filter(({active}) => active).map(({id}) => id);
  assert.deepEqual(active, [21, 100], "the other window shows the tab it showed before");
});

test("a tab that can't be brought is closed again, and stays one whose window is gone", async () => {
  const {browser, tabs} = strayingChrome({fails: true});
  await browser.sessions.getRecentlyClosed();
  await assert.rejects(browser.sessions.restore("5", 1), /cannot be edited/);
  assert.deepEqual(
    tabs.map(({id}) => id),
    [11, 21],
  );
  const [{tab}] = await browser.sessions.getRecentlyClosed();
  assert.deepEqual([tab.sessionId, tab.windowId, tab.windowIsGone], ["6", 0, true], "not a tab of window 2");
});

test("a window that takes no tabs reopens none", async () => {
  const {browser, restored} = strayingChrome();
  await assert.rejects(browser.sessions.restore("5", 3), /only in a normal window/);
  assert.equal(restored(), 0);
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

// A window of tabs in which Chrome duplicates, as Chromium does: right after the source, pinned like it, and shown.
function fakeTabs(...list) {
  const strip = list.map((tab, index) => ({id: index + 1, windowId: 1, pinned: false, active: false, ...tab}));
  const read = tab => ({...tab, index: strip.indexOf(tab)});
  const find = id => strip.find(tab => tab.id === id);
  const show = shown => {
    for (const tab of strip) tab.active = tab === shown;
  };
  return {
    strip,
    api: {
      ...fakeChrome().tabs,
      get: async id => read(find(id)),
      query: async ({active}) => strip.filter(tab => tab.active === active).map(read),
      duplicate: async (id, ...options) => {
        if (options.length) throw new Error("No matching signature.");
        const copy = {...find(id), id: strip.length + 1, copy: true};
        strip.splice(strip.indexOf(find(id)) + 1, 0, copy);
        show(copy);
        return read(copy);
      },
      update: async (id, {active, ...rest}) => {
        if (active) show(find(id));
        return read(Object.assign(find(id), rest));
      },
      move: async (id, {index}) => {
        const tab = find(id);
        strip.splice(strip.indexOf(tab), 1);
        strip.splice(index, 0, tab);
        return read(tab);
      },
      remove: async id => void strip.splice(strip.indexOf(find(id)), 1),
    },
  };
}

test("a duplicated tab goes where asked, unpinned, and is shown only when asked", async () => {
  const tabs = fakeTabs({name: "a", pinned: true}, {name: "b"}, {name: "c", active: true});
  const browser = loadCompat(fakeChrome({tabs: tabs.api}));
  const names = () => tabs.strip.map(tab => `${tab.name}${tab.copy ? "'" : ""}${tab.active ? "*" : ""}`).join(" ");

  const hidden = await browser.tabs.duplicate(1, {active: false, index: 2});
  assert.equal(names(), "a b a' c*");
  assert.deepEqual([hidden.index, hidden.pinned, hidden.active], [2, false, false]);
  const shown = await browser.tabs.duplicate(2, {active: true, index: 4});
  assert.equal(names(), "a b a' c b'*");
  assert.deepEqual([shown.index, shown.active], [4, true]);
});

test("tabs that move together end up right behind each other, wherever they come from", async () => {
  const strip = () => fakeTabs(...["a", "b", "c", "d", "e", "f"].map(name => ({name})));
  for (const [ids, index, expected] of [
    [[1, 2, 3], 3, "d a b c e f"],
    [[4, 5], 0, "d e a b c f"],
    [[1, 6, 2], 3, "c d a f b e"],
  ]) {
    const tabs = strip();
    const browser = loadCompat(fakeChrome({tabs: tabs.api}));
    const moved = await browser.tabs.move(ids, {index});
    assert.equal(tabs.strip.map(tab => tab.name).join(" "), expected);
    assert.equal(moved.map(tab => tab.id).join(), ids.join());
  }
});

test("a copy that Chrome does not move is closed again", async () => {
  const tabs = fakeTabs({name: "a", active: true}, {name: "b"});
  tabs.api.move = async () => {
    throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
  };
  const browser = loadCompat(fakeChrome({tabs: tabs.api}));
  await assert.rejects(browser.tabs.duplicate(1, {active: true, index: 2}), /cannot be edited/);
  assert.equal(tabs.strip.length, 2);
});

test("a new-tab page has no opener, also after the user goes to a page there; a link's tab keeps its own", async () => {
  let created;
  let list = [];
  const browser = loadCompat(
    fakeChrome({
      tabs: {
        ...fakeChrome().tabs,
        onCreated: {addListener: listener => (created = listener)},
        get: async id => list.find(tab => tab.id === id),
        query: async () => list,
      },
    }),
  );
  const seen = [];
  browser.tabs.onCreated.addListener(tab => seen.push(tab));
  const open = tab => {
    list = [...list.filter(({id}) => id !== tab.id), tab];
    created(tab);
  };
  open({id: 2, openerTabId: 1, url: "", pendingUrl: "chrome://newtab/"});
  open({id: 3, openerTabId: 1, url: "", pendingUrl: "https://example.com/"});
  open({id: 4, openerTabId: 1, url: ""});
  assert.deepEqual(
    seen.map(tab => [tab.id, tab.openerTabId, tab.url]),
    [
      [2, undefined, "about:newtab"],
      [3, 1, ""],
      [4, 1, ""],
    ],
  );
  assert.equal(seen[0].previousTabId, 1, "the opener of a new tab is the tab viewed before it");

  list = list.map(tab => (tab.id === 2 ? {id: 2, openerTabId: 1, url: "https://example.org/"} : tab));
  const openers = Object.fromEntries((await browser.tabs.query({})).map(tab => [tab.id, tab.openerTabId]));
  assert.deepEqual(openers, {2: undefined, 3: 1, 4: 1});
  const typed = await browser.tabs.get(2);
  assert.deepEqual([typed.openerTabId, typed.url], [undefined, "https://example.org/"]);
});

test("split tabs are ordinary tabs, because Chrome does not move them as one", async () => {
  const chrome = fakeChrome({tabs: {query: async () => [{id: 1, url: "https://example.com/", splitViewId: 5}]}});
  const [tab] = await loadCompat(chrome).tabs.query({});
  assert.equal(tab.id, 1);
  assert.equal("splitViewId" in tab, false);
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
