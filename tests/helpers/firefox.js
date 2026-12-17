"use strict";

// Shared in-memory simulation of the Firefox WebExtension APIs used by the
// background scripts. It models windows, tabs, session values and local
// storage closely enough to exercise behaviour through public entry points
// (request(), reviewRequest(), event listeners) without launching Firefox.

const {readFileSync} = require("node:fs");
const {webcrypto} = require("node:crypto");
const {join} = require("node:path");
const vm = require("node:vm");
const {fakeI18n, loadI18n} = require("./i18n");

const EXTENSION = join(__dirname, "..", "..", "extension");
const clone = value => (value === undefined ? undefined : structuredClone(value));

// Chrome's storage gives objects back with their keys in alphabetical order; Firefox keeps the order they were set in.
function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, sortedKeys(value[key])]),
  );
}

function source(file) {
  return readFileSync(join(EXTENSION, file), "utf8");
}

function backgroundScripts() {
  return JSON.parse(source("manifest.json")).background.scripts;
}

// A saved-tab record in the shape stored in contexts.v1.
function tab(id, parentId = null, extra = {}) {
  return {
    id,
    parentId,
    url: `https://example.com/${id}`,
    title: id,
    note: "",
    folded: false,
    label: null,
    openedAt: null,
    lastUsedAt: null,
    pinned: false,
    cookieStoreId: "firefox-default",
    ...extra,
  };
}

// Firefox refuses these URLs in tabs.create and windows.create for every extension.
function assertOpenable(url) {
  if (url !== undefined && /^(about:(?!blank$|newtab$)|file:|data:|javascript:|chrome:|view-source:)/.test(url)) {
    throw new Error(`Illegal URL: ${url}`);
  }
}

class FakeEvent {
  constructor() {
    this.listeners = [];
  }
  addListener(listener) {
    this.listeners.push(listener);
  }
  removeListener(listener) {
    this.listeners = this.listeners.filter(item => item !== listener);
  }
  hasListener(listener) {
    return this.listeners.includes(listener);
  }
  fire(...args) {
    return this.listeners.map(listener => listener(...args));
  }
}

function createClock(initialTime = Date.now()) {
  let now = initialTime;
  class Clock extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }
  return {
    Date: Clock,
    now: () => now,
    advance: milliseconds => {
      now += milliseconds;
    },
    set: time => {
      now = time;
    },
  };
}

// Creates a simulated browser. `contexts` seeds storage["contexts.v1"]; each
// id in `live` opens a window bound to that saved context with its tabs. `restoreTabsLazily` is Firefox's
// browser.sessionstore.restore_tabs_lazily: a reopened window's inactive tabs come back discarded. With
// `reopenedPagesLoad`, a reopened window's loaded tabs show about:blank, as in Firefox, until `finishLoading()`.
function createFirefox({
  contexts = {},
  live = [],
  storage: seed = {},
  clock = createClock(),
  restoreTabsLazily = true,
  reopenedPagesLoad = false,
  sortsStoredKeys = false,
} = {}) {
  const storage = {"contexts.v1": contexts, ...seed};
  const windows = new Map();
  const tabs = new Map();
  const recentlyClosed = [];
  // sessionId -> the closed tab's session value, which Firefox gives back when it reopens the tab.
  const closedValues = new Map();
  // sessionId of a closed window -> its context and its tabs with their session values, which Firefox's Reopen
  // Closed Window gives back.
  const closedWindows = new Map();
  const identities = [];
  const fault = {setTabValue: null, setWindowValue: null, tabsMove: null, storageSet: null};
  let sequence = 0;
  let writes = 0;
  let reads = 0;
  const windowTabs = id => [...tabs.values()].filter(item => item.windowId === id).sort((a, b) => a.index - b.index);
  const reindex = id =>
    windowTabs(id).forEach((item, index) => {
      item.index = index;
    });
  const failIf = (name, ...args) => {
    const check = fault[name];
    if (check && check(...args)) throw new Error(`Simulated ${name} failure`);
  };

  function insert(windowId, options) {
    const current = windowTabs(windowId);
    const index =
      options.index === undefined || options.index < 0 || options.index > current.length
        ? current.length
        : options.index;
    for (const item of current) if (item.index >= index) item.index++;
    const {discarded = false, ...rest} = options;
    const item = {
      windowId,
      url: "about:blank",
      title: "Blank",
      pinned: false,
      active: false,
      discarded,
      cookieStoreId: "firefox-default",
      lastAccessed: clock.now(),
      ...rest,
      id: ++sequence,
      index,
    };
    tabs.set(item.id, item);
    return clone(item);
  }

  const events = {
    tabs: {
      onCreated: new FakeEvent(),
      onActivated: new FakeEvent(),
      onRemoved: new FakeEvent(),
      onUpdated: new FakeEvent(),
      onMoved: new FakeEvent(),
      onAttached: new FakeEvent(),
      onDetached: new FakeEvent(),
    },
    windows: {onFocusChanged: new FakeEvent(), onRemoved: new FakeEvent(), onCreated: new FakeEvent()},
    runtime: {onMessage: new FakeEvent(), onInstalled: new FakeEvent(), onStartup: new FakeEvent()},
    storage: {onChanged: new FakeEvent()},
    sessions: {onChanged: new FakeEvent()},
    commands: {onCommand: new FakeEvent()},
  };

  const browser = {
    storage: {
      local: {
        get: async key => {
          if (key === null || key === undefined) return clone(storage);
          return Object.fromEntries(
            (Array.isArray(key) ? key : [key])
              .filter(name => storage[name] !== undefined)
              .map(name => [name, clone(storage[name])]),
          );
        },
        set: async values => {
          failIf("storageSet", values);
          Object.assign(storage, sortsStoredKeys ? sortedKeys(clone(values)) : clone(values));
        },
        remove: async key => {
          for (const name of Array.isArray(key) ? key : [key]) delete storage[name];
        },
      },
      onChanged: events.storage.onChanged,
    },
    sessions: {
      getWindowValue: async (id, key) =>
        key === "context" ? windows.get(id)?.contextId : windows.get(id)?.values[key],
      setWindowValue: async (id, key, value) => {
        failIf("setWindowValue", id, key, value);
        if (key === "context") windows.get(id).contextId = value;
        else windows.get(id).values[key] = clone(value);
      },
      removeWindowValue: async (id, key) => {
        if (key === "context") windows.get(id).contextId = undefined;
        else delete windows.get(id).values[key];
      },
      getTabValue: async (id, key) => {
        reads++;
        return clone(key === "node" ? tabs.get(id)?.metadata : tabs.get(id)?.values?.[key]);
      },
      setTabValue: async (id, key, value) => {
        failIf("setTabValue", id, key, value);
        const item = tabs.get(id);
        if (!item) throw new Error(`Invalid tab ID: ${id}`);
        writes++;
        if (key === "node") item.metadata = clone(value);
        else item.values = {...item.values, [key]: clone(value)};
      },
      removeTabValue: async (id, key) => {
        if (key === "node") delete tabs.get(id).metadata;
        else delete tabs.get(id).values?.[key];
      },
      getRecentlyClosed: async ({maxResults} = {}) => clone(recentlyClosed.slice(0, maxResults)),
      forgetClosedWindow: async sessionId => {
        const index = recentlyClosed.findIndex(entry => entry.window?.sessionId === sessionId);
        if (index < 0) throw new Error("Session not found");
        recentlyClosed.splice(index, 1);
      },
      forgetClosedTab: async (windowId, sessionId) => {
        const index = recentlyClosed.findIndex(
          entry => entry.tab?.sessionId === sessionId && entry.tab.windowId === windowId,
        );
        if (index < 0) throw new Error("Session not found");
        recentlyClosed.splice(index, 1);
      },
      ...events.sessions,
      restore: async sessionId => {
        if (closedWindows.has(sessionId)) {
          const index = recentlyClosed.findIndex(entry => entry.window?.sessionId === sessionId);
          if (index < 0) throw new Error("Session not found");
          recentlyClosed.splice(index, 1);
          // Like Firefox, the closed list changes, and its listeners can run, before the window and its tabs are back.
          events.sessions.onChanged.fire();
          await new Promise(resolve => setTimeout(resolve));
          const {contextId, tabs: closedTabs} = closedWindows.get(sessionId);
          closedWindows.delete(sessionId);
          const win = {id: ++sequence, incognito: false, type: "normal", focused: true, contextId, values: {}};
          for (const other of windows.values()) other.focused = false;
          windows.set(win.id, win);
          const restoredTabs = closedTabs.map(({metadata, ...spec}) => {
            const discarded = restoreTabsLazily && !spec.active;
            const loading = reopenedPagesLoad &&
              !discarded && {url: "about:blank", status: "loading", pendingUrl: spec.url};
            const restored = insert(win.id, {...spec, discarded, ...loading});
            if (metadata) tabs.get(restored.id).metadata = clone(metadata);
            return restored;
          });
          for (const restored of restoredTabs) events.tabs.onCreated.fire(clone(tabs.get(restored.id)));
          return {window: clone({...win, values: undefined, tabs: windowTabs(win.id)})};
        }
        const index = recentlyClosed.findIndex(entry => entry.tab?.sessionId === sessionId);
        if (index < 0) throw new Error("Session not found");
        const [{tab: closed}] = recentlyClosed.splice(index, 1);
        const windowId = closed.windowId ?? [...windows.keys()][0];
        for (const item of windowTabs(windowId)) item.active = false;
        const restored = insert(windowId, {url: closed.url, title: closed.title, index: closed.index, active: true});
        if (closedValues.has(sessionId)) tabs.get(restored.id).metadata = clone(closedValues.get(sessionId));
        events.sessions.onChanged.fire();
        return {tab: restored};
      },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      getAll: async ({windowTypes, populate = false} = {}) =>
        [...windows.values()]
          .filter(win => !windowTypes || windowTypes.includes(win.type))
          .map(win => clone({...win, values: undefined, ...(populate && {tabs: windowTabs(win.id)})})),
      get: async id => {
        if (!windows.has(id)) throw new Error(`Invalid window ID: ${id}`);
        return clone({...windows.get(id), values: undefined});
      },
      getLastFocused: async () => clone([...windows.values()].find(win => win.focused) ?? [...windows.values()].at(-1)),
      create: async (options = {}) => {
        assertOpenable(options.url);
        const {type = "normal", focused = type === "popup"} = options;
        if (focused) for (const other of windows.values()) other.focused = false;
        const win = {id: ++sequence, incognito: false, type, focused, state: "normal", values: {}};
        windows.set(win.id, win);
        insert(win.id, {url: options.url ?? "about:blank", active: true});
        return clone({...win, values: undefined});
      },
      remove: async id => {
        for (const item of windowTabs(id)) tabs.delete(item.id);
        windows.delete(id);
      },
      update: async (id, {focused, state} = {}) => {
        if (!windows.has(id)) throw new Error(`Invalid window ID: ${id}`);
        if (state) windows.get(id).state = state;
        if (focused) for (const win of windows.values()) win.focused = win.id === id;
        return clone({...windows.get(id), values: undefined});
      },
      ...events.windows,
    },
    tabs: {
      query: async ({windowId, active, discarded} = {}) =>
        [...tabs.values()]
          .filter(item => windowId === undefined || item.windowId === windowId)
          .filter(item => active === undefined || item.active === active)
          .filter(item => discarded === undefined || item.discarded === discarded)
          .sort((a, b) => a.windowId - b.windowId || a.index - b.index)
          .map(clone),
      get: async id => {
        if (!tabs.has(id)) throw new Error(`Invalid tab ID: ${id}`);
        return clone(tabs.get(id));
      },
      create: async options => {
        assertOpenable(options.url);
        const windowId = options.windowId ?? [...windows.values()].find(win => win.focused)?.id;
        return insert(windowId, {...options, windowId});
      },
      duplicate: async (id, {active = true} = {}) => {
        const source = tabs.get(id);
        if (!source) throw new Error(`Invalid tab ID: ${id}`);
        if (active) for (const tab of windowTabs(source.windowId)) tab.active = false;
        return insert(source.windowId, {...clone(source), index: source.index + 1, active});
      },
      // Like Firefox, removing every tab of a window closes the window, which is recorded as one closed
      // window instead of closed tabs, and each removed tab fires tabs.onRemoved.
      remove: async ids => {
        const removing = new Set(Array.isArray(ids) ? ids : [ids]);
        const closingWindows = new Set(
          [...removing]
            .map(id => tabs.get(id)?.windowId)
            .filter(win => win !== undefined && windowTabs(win).every(item => removing.has(item.id))),
        );
        for (const win of closingWindows) {
          const sessionId = `closed-window-${win}`;
          const closedTabs = windowTabs(win).map(({url, title, index}) => ({url, title, index}));
          recentlyClosed.unshift({lastModified: clock.now(), window: {sessionId, tabs: closedTabs}});
          closedWindows.set(sessionId, {
            contextId: windows.get(win).contextId,
            tabs: windowTabs(win).map(({url, title, pinned, active, metadata}) =>
              clone({url, title, pinned, active, metadata}),
            ),
          });
        }
        for (const id of removing) {
          const item = tabs.get(id);
          const win = item?.windowId;
          if (item && !closingWindows.has(win)) {
            const sessionId = `closed-${id}`;
            const {url, title, index} = item;
            recentlyClosed.unshift({lastModified: clock.now(), tab: {sessionId, url, title, windowId: win, index}});
            if (item.metadata) closedValues.set(sessionId, clone(item.metadata));
          }
          tabs.delete(id);
          if (win && !windowTabs(win).length) windows.delete(win);
          else if (win) reindex(win);
          if (item) events.tabs.onRemoved.fire(id, {windowId: win, isWindowClosing: closingWindows.has(win)});
        }
      },
      update: async (id, options) => {
        const item = tabs.get(id);
        if (options.active) {
          for (const other of windowTabs(item.windowId)) other.active = false;
          item.discarded = false;
        }
        const {muted, ...rest} = options;
        Object.assign(item, rest, muted === undefined ? {} : {mutedInfo: {muted}});
        return clone(item);
      },
      reload: async id => {
        const item = tabs.get(id);
        if (!item) throw new Error(`Invalid tab ID: ${id}`);
        item.discarded = false;
        item.reloads = (item.reloads ?? 0) + 1;
      },
      move: async (id, {windowId, index}) => {
        failIf("tabsMove", id, windowId, index);
        const item = tabs.get(id);
        const from = item.windowId;
        tabs.delete(id);
        reindex(from);
        const native = insert(windowId, {...item, windowId, index});
        tabs.delete(native.id);
        tabs.set(id, {...native, id});
        if (from !== windowId && !windowTabs(from).length) windows.delete(from);
        return clone(tabs.get(id));
      },
      discard: async ids => {
        for (const id of Array.isArray(ids) ? ids : [ids]) {
          const item = tabs.get(id);
          if (item && !item.active) item.discarded = true;
        }
      },
      ...events.tabs,
    },
    contextualIdentities: {
      query: async () => clone(identities),
      create: async details => {
        const identity = {...details, cookieStoreId: `firefox-container-${identities.length + 1}`};
        identities.push(identity);
        return clone(identity);
      },
    },
    runtime: {
      id: "context-tree@pimlock.github.io",
      getURL: path => `moz-extension://test/${path}`,
      connectNative: () => {
        throw new Error("Native messaging is unavailable in tests.");
      },
      getManifest: () => JSON.parse(source("manifest.json")),
      sendMessage: async () => undefined,
      ...events.runtime,
    },
    commands: {getAll: async () => [], ...events.commands},
    browserAction: {openPopup: async () => {}},
    i18n: fakeI18n(),
  };

  for (const contextId of live) {
    const win = {id: ++sequence, incognito: false, type: "normal", focused: false, contextId, values: {}};
    windows.set(win.id, win);
    for (const item of storage["contexts.v1"][contextId].tabs) {
      const native = insert(win.id, item);
      tabs.get(native.id).metadata = clone(item);
    }
  }

  // Adds an unbound window, or one bound to `contextId`, whose tabs carry
  // optional `metadata` (the session value stored under "node").
  function openWindow(specs = [], {contextId, incognito = false, focused = false} = {}) {
    const win = {id: ++sequence, incognito, type: "normal", focused, contextId, values: {}};
    windows.set(win.id, win);
    const ids = specs.map(({metadata, ...spec}) => {
      const native = insert(win.id, spec);
      if (metadata) tabs.get(native.id).metadata = clone(metadata);
      return native.id;
    });
    return {windowId: win.id, tabIds: ids};
  }

  // The pages of reopened tabs commit their URLs and finish loading.
  function finishLoading() {
    for (const item of tabs.values()) {
      if (item.pendingUrl === undefined) continue;
      item.url = item.pendingUrl;
      item.status = "complete";
      delete item.pendingUrl;
      events.tabs.onUpdated.fire(item.id, {status: "complete", url: item.url}, clone(item));
    }
  }

  return {
    browser,
    storage,
    finishLoading,
    windows,
    tabs,
    events,
    fault,
    clock,
    recentlyClosed,
    identities,
    openWindow,
    windowTabs: id => windowTabs(id).map(clone),
    writes: () => writes,
    reads: () => reads,
  };
}

// Loads the background scripts listed in manifest.json into a fresh VM context.
function loadBackground(firefox, {files = backgroundScripts(), globals = {}} = {}) {
  const sandbox = vm.createContext({
    browser: firefox.browser,
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    structuredClone,
    console,
    Date: firefox.clock.Date,
    Intl,
    setTimeout,
    clearTimeout,
    ...globals,
  });
  for (const file of files) vm.runInContext(source(file), sandbox, {filename: file});
  const run = code => vm.runInContext(code, sandbox);
  const call = (name, ...args) => {
    sandbox.__args = clone(args);
    return vm.runInContext(`${name}(...__args)`, sandbox);
  };
  const plain = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  return {
    sandbox,
    run,
    call,
    // Internal API used by the extension's own pages (protocol v1).
    request: async (method, params = {}) => plain(await call("request", {v: 1, method, params})),
    // Local socket API (protocol v2) forwarded by the native bridge.
    socket: async (method, fields = {}) => plain(await call("reviewRequest", {v: 2, method, ...fields})),
    // A message from one of the extension's pages, through the listener Firefox calls.
    message: async (page, message) => {
      sandbox.__message = clone(message);
      const sender = {id: firefox.browser.runtime.id, url: firefox.browser.runtime.getURL(page)};
      const [reply] = firefox.events.runtime.onMessage.fire(run("__message"), sender);
      return plain(await reply);
    },
    // Waits until the background mutation queue is idle, including jobs that queued jobs queue.
    idle: async () => {
      let last;
      do {
        const done = run("serialize(() => {})");
        last = run("pending");
        await done;
      } while (run("pending") !== last);
    },
  };
}

// Loads a page script into a sandbox with only the given globals, after i18n.js as in every page.
function loadScript(files, globals = {}) {
  const sandbox = loadI18n(vm.createContext({console, URL, structuredClone, Intl, ...globals}));
  for (const file of [files].flat()) vm.runInContext(source(file), sandbox, {filename: file});
  return {sandbox, run: code => vm.runInContext(code, sandbox)};
}

const settle = () => new Promise(resolve => setImmediate(resolve));

module.exports = {
  FakeEvent,
  createClock,
  createFirefox,
  loadBackground,
  loadScript,
  source,
  backgroundScripts,
  tab,
  settle,
};
