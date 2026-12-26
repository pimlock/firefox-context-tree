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
  // What a new window shows when it gets no address: the user's homepages, by default Firefox's start page.
  startPages = ["about:home"],
  enforceContainers = false,
  // Whether the tabs that a test closes, as the user does, close with the animation. It lasts until the test waits for
  // real. Firefox does not animate what an extension closes.
  animatesCloses = ANIMATES_CLOSES,
  // The data permissions the user granted, or null for a browser that has none: Chrome, and Firefox before 140.
  dataPermissions = ["browsingActivity", "websiteContent"],
} = {}) {
  const storage = {"contexts.v1": contexts, ...seed};
  const windows = new Map();
  const tabs = new Map();
  const recentlyClosed = [];
  // sessionId -> the closed tab's session values, which Firefox gives back when it reopens the tab.
  const closedValues = new Map();
  const closedPinned = new Set();
  // sessionId of a closed window -> its context and its tabs with their session values, which Firefox's Reopen
  // Closed Window gives back.
  const closedWindows = new Map();
  const identities = [];
  let containerSequence = 0;
  // Group ID -> its details. Tabs carry `groupId`, and a group without tabs is gone, as in Firefox.
  const groups = new Map();
  const granted = {data: dataPermissions};
  const fault = {setTabValue: null, setWindowValue: null, tabsMove: null, storageSet: null};
  let sequence = 0;
  let splitSequence = 0;
  let closedSequence = 0;
  let writes = 0;
  let reads = 0;
  // Tabs that close with Firefox's animation. Firefox reports the close at once and refuses every call for such a tab, but
  // keeps it in the strip, and so in tabs.query, in its group and in every index, until the animation ends.
  const leaving = new Map();
  const openTabs = id => [...tabs.values()].filter(item => item.windowId === id).sort((a, b) => a.index - b.index);
  const windowTabs = id =>
    [...tabs.values(), ...leaving.values()].filter(item => item.windowId === id).sort((a, b) => a.index - b.index);
  const reindex = id =>
    windowTabs(id).forEach((item, index) => {
      item.index = index;
    });
  const failIf = (name, ...args) => {
    const check = fault[name];
    if (check && check(...args)) throw new Error(`Simulated ${name} failure`);
  };

  // As Firefox 163 does: a tab placed between two tabs of a group joins it.
  function groupBetween(windowId, index) {
    const list = windowTabs(windowId);
    const before = list[index - 1]?.groupId;
    return before !== undefined && before === list[index]?.groupId ? before : undefined;
  }

  function setGroup(item, groupId) {
    const before = item.groupId;
    if (groupId === undefined) delete item.groupId;
    else item.groupId = groupId;
    if (tabs.has(item.id) && before !== groupId) {
      events.tabs.onUpdated.fire(item.id, {groupId: groupId ?? -1}, {groupId: -1, ...clone(item)});
    }
  }

  // Puts tabs next to each other at `index`, counted without them.
  function regroup(ids, windowId, index, groupId) {
    const moving = ids.map(id => tabs.get(id) ?? leaving.get(id));
    const from = new Set(moving.map(item => item.windowId));
    const rest = windowTabs(windowId).filter(item => !ids.includes(item.id));
    for (const item of moving) {
      item.windowId = windowId;
      setGroup(item, groupId);
    }
    [...rest.slice(0, index), ...moving, ...rest.slice(index)].forEach((item, position) => {
      item.index = position;
    });
    for (const id of from) reindex(id);
  }

  // As Firefox does, a pinned tab goes after the other pinned tabs and leaves its group, and an unpinned one before the
  // other unpinned tabs.
  function setPinned(item, pinned) {
    item.pinned = pinned;
    if (pinned) setGroup(item, undefined);
    const others = windowTabs(item.windowId).filter(other => other !== item);
    others.splice(others.filter(other => other.pinned).length, 0, item);
    others.forEach((other, index) => {
      other.index = index;
    });
    events.tabs.onUpdated.fire(item.id, {pinned}, clone(item));
  }

  // Firefox refuses a whole call when one of its tabs is gone.
  function requireOpen(ids) {
    const missing = ids.find(id => !tabs.has(id));
    if (missing !== undefined) throw new Error(`Invalid tab ID: ${missing}`);
  }

  // The tab, or both tabs of its split view, in their order. Firefox moves and groups them as one.
  function unitOf(id) {
    const {splitViewId, windowId} = tabs.get(id);
    if (!splitViewId) return [tabs.get(id)];
    return windowTabs(windowId).filter(item => item.splitViewId === splitViewId);
  }
  const withSplitTabs = ids => [...new Set(ids.flatMap(id => unitOf(id).map(item => item.id)))];

  // As Firefox 163 does in tabs.move for a tab of a split view.
  function moveSplit(ids, windowId, index) {
    const unit = unitOf(ids[0]);
    if (ids.length > 1 && ids[0] === unit[1].id) unit.reverse();
    const [{windowId: from}] = unit;
    const list = windowTabs(windowId);
    const rest = list.filter(item => !unit.includes(item));
    const pairOf = item => (item ? unitOf(item.id) : []);
    let at = rest.length;
    let groupId;
    const start = Math.min(...unit.map(item => item.index));
    const shown = from !== windowId && unit.find(item => item.active);
    if (from === windowId && index >= 0) {
      const neighbor = index > start ? list[Math.min(index + 1, list.length - 1)] : list[index];
      if (unit.includes(neighbor)) {
        at = start;
        groupId = unit[0].groupId;
      } else {
        const pair = pairOf(neighbor);
        at = index > start ? rest.indexOf(pair.at(-1)) + 1 : rest.indexOf(pair[0]);
        groupId = neighbor.groupId;
      }
    } else if (index >= 0) {
      at = Math.min(index, rest.length);
      groupId = groupBetween(windowId, at);
    }
    regroup(
      unit.map(item => item.id),
      windowId,
      at,
      groupId,
    );
    if (from !== windowId) {
      const left = openTabs(from);
      if (!left.length) deleteWindow(from);
      for (const item of unit) item.active = false;
      // Firefox shows the successor, or else a tab beside the one that left, which loads it.
      const next = shown && (left.find(item => item.id === shown.successorTabId) ?? left[start] ?? left.at(-1));
      if (next) {
        Object.assign(next, {active: true, discarded: false});
        events.tabs.onActivated.fire({tabId: next.id, windowId: from});
      }
      for (const item of unit) delete item.successorTabId;
      for (const item of unit) {
        events.tabs.onAttached.fire(item.id, {newWindowId: windowId, newPosition: item.index});
      }
    }
    return unit.filter(item => ids.includes(item.id)).map(clone);
  }

  // What Firefox does when the user puts two tabs in a split view: the second joins the first.
  function split(first, second) {
    const {windowId, groupId} = tabs.get(first);
    const rest = windowTabs(windowId).filter(item => item.id !== first && item.id !== second);
    const at = rest.filter(item => item.index < tabs.get(first).index).length;
    regroup([first, second], windowId, at, groupId);
    const splitViewId = ++splitSequence;
    for (const id of [first, second]) tabs.get(id).splitViewId = splitViewId;
    return splitViewId;
  }

  function groupInfo(id) {
    const windowId = [...tabs.values(), ...leaving.values()].find(item => item.groupId === id)?.windowId;
    if (!groups.has(id) || windowId === undefined) throw new Error(`No group with id: ${id}`);
    return {id, windowId, ...groups.get(id)};
  }

  function insert(windowId, options) {
    const current = windowTabs(windowId);
    const index =
      options.index === undefined || options.index < 0 || options.index > current.length
        ? current.length
        : options.index;
    const joined = groupBetween(windowId, index);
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
    if (options.groupId === undefined) setGroup(item, joined);
    if (joined !== undefined) groups.get(joined).collapsed = false;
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
    tabGroups: {
      onCreated: new FakeEvent(),
      onMoved: new FakeEvent(),
      onRemoved: new FakeEvent(),
      onUpdated: new FakeEvent(),
    },
    windows: {onFocusChanged: new FakeEvent(), onRemoved: new FakeEvent(), onCreated: new FakeEvent()},
    runtime: {
      onMessage: new FakeEvent(),
      onInstalled: new FakeEvent(),
      onStartup: new FakeEvent(),
      onUpdateAvailable: new FakeEvent(),
    },
    storage: {onChanged: new FakeEvent()},
    sessions: {onChanged: new FakeEvent()},
    commands: {onCommand: new FakeEvent()},
  };

  async function moveOne(id, {windowId, index: wanted}) {
    requireOpen([id]);
    failIf("tabsMove", id, windowId, wanted);
    if (tabs.get(id).splitViewId) return moveSplit([id], windowId, wanted);
    // A tab that would land between the two tabs of a split view goes past it.
    const others = windowTabs(windowId).filter(tab => tab.id !== id);
    const isBetween = others[wanted]?.splitViewId && others[wanted - 1]?.splitViewId === others[wanted].splitViewId;
    const forwards = tabs.get(id).windowId === windowId && wanted > tabs.get(id).index;
    let index = isBetween ? wanted + (forwards ? 1 : -1) : wanted;
    const item = tabs.get(id);
    const from = item.windowId;
    const fromIndex = item.index;
    const list = windowTabs(windowId);
    // Firefox keeps the pinned tabs first.
    const pinned = list.filter(other => other.pinned && other !== item).length;
    index = item.pinned ? (index < 0 ? pinned : Math.min(index, pinned)) : index < 0 ? index : Math.max(index, pinned);
    const target = index < 0 ? list.length - 1 : Math.min(index, list.length - 1);
    // Within a window, the moved tab takes the group of the tab whose place it takes.
    const taken = from === windowId ? list[target] : undefined;
    const joined = taken?.id === id ? item.groupId : taken?.groupId;
    tabs.delete(id);
    reindex(from);
    const {groupId: _, ...ungrouped} = item;
    const native = insert(windowId, {...ungrouped, windowId, index});
    tabs.delete(native.id);
    tabs.set(id, {...native, id});
    if (from === windowId) setGroup(tabs.get(id), joined);
    if (from !== windowId && !openTabs(from).length) deleteWindow(from);
    if (from !== windowId) events.tabs.onAttached.fire(id, {newWindowId: windowId, newPosition: tabs.get(id).index});
    const toIndex = tabs.get(id).index;
    if (from === windowId && fromIndex !== toIndex) events.tabs.onMoved.fire(id, {windowId, fromIndex, toIndex});
    return clone(tabs.get(id));
  }

  function deleteWindow(id) {
    windows.delete(id);
    for (const item of [...leaving.values()]) if (item.windowId === id) leaving.delete(item.id);
  }

  function leave(item) {
    leaving.set(item.id, Object.assign(item, {active: false}));
    setTimeout(() => finishClosing(item.id), 5).unref();
  }

  function finishClosing(...ids) {
    for (const id of ids.length ? ids : [...leaving.keys()]) {
      const item = leaving.get(id);
      leaving.delete(id);
      if (item) reindex(item.windowId);
    }
  }

  async function removeTabs(ids, animated) {
    const removing = new Set(Array.isArray(ids) ? ids : [ids]);
    const closingWindows = new Set(
      [...removing]
        .map(id => tabs.get(id)?.windowId)
        .filter(win => win !== undefined && openTabs(win).every(item => removing.has(item.id))),
    );
    for (const win of closingWindows) {
      const sessionId = `closed-window-${win}`;
      const closedTabs = openTabs(win).map(({url, title, index}) => ({url, title, index}));
      recentlyClosed.unshift({lastModified: clock.now(), window: {sessionId, tabs: closedTabs}});
      closedWindows.set(sessionId, {
        contextId: windows.get(win).contextId,
        values: clone(windows.get(win).values),
        tabs: openTabs(win).map(({url, title, pinned, active, cookieStoreId, lastAccessed, metadata}) =>
          clone({url, title, pinned, active, cookieStoreId, lastAccessed, metadata}),
        ),
      });
    }
    for (const id of removing) {
      const item = tabs.get(id);
      const win = item?.windowId;
      if (item && !closingWindows.has(win)) {
        const sessionId = String(++closedSequence);
        const {url, title, index} = item;
        // Firefox counts the current tab as viewed until it closes.
        const lastAccessed = item.active ? clock.now() : item.lastAccessed;
        const entry = {lastModified: clock.now(), tab: {sessionId, url, title, windowId: win, index, lastAccessed}};
        const older = recentlyClosed.findIndex(({lastModified}) => lastModified < entry.lastModified);
        recentlyClosed.splice(older < 0 ? recentlyClosed.length : older, 0, entry);
        const {metadata, values} = item;
        closedValues.set(sessionId, clone({...(metadata && {metadata}), ...(values && {values})}));
        if (item.pinned) closedPinned.add(sessionId);
      }
      if (item?.splitViewId) for (const other of unitOf(id)) delete other.splitViewId;
      tabs.delete(id);
      if (win && !openTabs(win).length) deleteWindow(win);
      else if (win) {
        // Firefox does not animate a pinned tab.
        if (animated && !item.pinned) leave(item);
        reindex(win);
      }
      if (item) events.tabs.onRemoved.fire(id, {windowId: win, isWindowClosing: closingWindows.has(win)});
    }
  }

  // What the toolbar button shows in every window.
  const button = {};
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
          const changes = Object.entries(values).map(([key, newValue]) => [key, {newValue: clone(newValue)}]);
          events.storage.onChanged.fire(Object.fromEntries(changes), "local");
        },
        remove: async key => {
          for (const name of Array.isArray(key) ? key : [key]) delete storage[name];
        },
      },
      onChanged: events.storage.onChanged,
    },
    sessions: {
      // Like Firefox, a window that has closed is an error, while tabs.query lists no tabs for it.
      getWindowValue: async (id, key) => {
        if (!windows.has(id)) throw new Error(`Invalid window ID: ${id}`);
        return key === "context" ? windows.get(id).contextId : windows.get(id).values[key];
      },
      setWindowValue: async (id, key, value) => {
        failIf("setWindowValue", id, key, value);
        if (!windows.has(id)) throw new Error(`Invalid window ID: ${id}`);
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
          const {contextId, values, tabs: closedTabs} = closedWindows.get(sessionId);
          closedWindows.delete(sessionId);
          const win = {id: ++sequence, incognito: false, type: "normal", focused: true, contextId, values};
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
        const pinned = closedPinned.has(sessionId);
        const count = windowTabs(windowId).filter(item => item.pinned).length;
        const at = pinned ? Math.min(closed.index, count) : Math.max(closed.index, count);
        const restored = insert(windowId, {url: closed.url, title: closed.title, index: at, active: true, pinned});
        Object.assign(tabs.get(restored.id), clone(closedValues.get(sessionId)));
        events.tabs.onCreated.fire(clone(tabs.get(restored.id)));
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
      // Like Firefox, a new window is always in front: `focused: false` is ignored.
      create: async (options = {}) => {
        assertOpenable(options.url);
        const {type = "normal"} = options;
        for (const other of windows.values()) other.focused = false;
        const win = {id: ++sequence, incognito: false, type, focused: true, state: "normal", values: {}};
        windows.set(win.id, win);
        for (const [index, url] of [options.url ?? startPages].flat().entries()) insert(win.id, {url, active: !index});
        return clone({...win, values: undefined});
      },
      remove: async id => {
        for (const item of openTabs(id)) tabs.delete(item.id);
        deleteWindow(id);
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
        [...tabs.values(), ...leaving.values()]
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
        const store = options.cookieStoreId ?? "firefox-default";
        if (enforceContainers && !["firefox-default", ...identities.map(item => item.cookieStoreId)].includes(store)) {
          throw new Error(`No cookie store exists with ID ${store}`);
        }
        const windowId = options.windowId ?? [...windows.values()].find(win => win.focused)?.id;
        return insert(windowId, {...options, windowId});
      },
      // Like Firefox, the copy is not pinned and stays in the source's group. Without an index it goes to the end of the
      // group or window, or right after the source when that is the active tab.
      duplicate: async (id, {active = true, index} = {}) => {
        const source = tabs.get(id);
        if (!source) throw new Error(`Invalid tab ID: ${id}`);
        const list = windowTabs(source.windowId);
        const groupEnd = source.groupId && list.findLastIndex(item => item.groupId === source.groupId) + 1;
        const at = index ?? (source.active ? source.index + 1 : groupEnd || list.length);
        if (active) for (const tab of list) tab.active = false;
        return insert(source.windowId, {
          ...clone(source),
          index: Math.max(at, list.filter(item => item.pinned).length),
          pinned: false,
          active,
          lastAccessed: clock.now(),
          splitViewId: undefined,
        });
      },
      // Like Firefox, removing every tab of a window closes the window, which is recorded as one closed
      // window instead of closed tabs, and each removed tab fires tabs.onRemoved. Closed tabs are listed newest first,
      // but those closed in the same millisecond in the order they closed. Their session IDs count up.
      // The scripts of the background have no path in a stack.
      remove: ids => removeTabs(ids, animatesCloses && !/[( ][a-z0-9-]+\.js:\d+:\d+\)?$/m.test(new Error().stack)),
      update: async (id, options) => {
        const item = tabs.get(id);
        if (options.active) {
          for (const other of windowTabs(item.windowId)) other.active = false;
          item.discarded = false;
        }
        const {muted, pinned = item.pinned, ...rest} = options;
        Object.assign(item, rest, muted === undefined ? {} : {mutedInfo: {muted}});
        if (pinned !== item.pinned) setPinned(item, pinned);
        return clone(item);
      },
      reload: async id => {
        const item = tabs.get(id);
        if (!item) throw new Error(`Invalid tab ID: ${id}`);
        item.discarded = false;
        item.reloads = (item.reloads ?? 0) + 1;
      },
      move: async (moving, options) => {
        if (!Array.isArray(moving)) return moveOne(moving, options);
        requireOpen(moving);
        const splitIds = new Set(moving.map(id => tabs.get(id).splitViewId));
        if (splitIds.size > 1) throw new Error("The simulated tabs.move takes a split view only by itself.");
        if (!splitIds.has(undefined)) {
          for (const id of moving) failIf("tabsMove", id, options.windowId, options.index);
          return moveSplit(moving, options.windowId, options.index);
        }
        // Firefox puts each tab right behind the one before it.
        const moved = [];
        let last;
        for (const id of moving) {
          const {windowId = tabs.get(id).windowId, index} = options;
          const isBefore = tabs.get(id).windowId === windowId && tabs.get(id).index <= last;
          const at = last === undefined ? index : isBefore ? last : last + 1;
          moved.push(await moveOne(id, {windowId, index: at}));
          last = tabs.get(id).index;
        }
        return moved.map(({id}) => clone(tabs.get(id)));
      },
      group: async ({tabIds, groupId, createProperties}) => {
        requireOpen([tabIds].flat());
        const ids = withSplitTabs([tabIds].flat());
        for (const id of ids) if (tabs.get(id).pinned) setPinned(tabs.get(id), false);
        if (groupId === undefined) {
          const windowId = createProperties?.windowId ?? tabs.get(ids[0]).windowId;
          const first = tabs.get(ids.find(id => tabs.get(id).windowId === windowId));
          const list = windowTabs(windowId);
          let at = first ? first.index : list.length;
          if (first?.groupId !== undefined && list[at - 1]?.groupId === first.groupId) {
            at = list.findLastIndex(item => item.groupId === first.groupId) + 1;
          }
          const index = list.slice(0, at).filter(item => !ids.includes(item.id)).length;
          const id = 1797904000000000 + ++sequence;
          groups.set(id, {title: "", color: "blue", collapsed: false});
          regroup(ids, windowId, index, id);
          events.tabGroups.onCreated.fire(groupInfo(id));
          return id;
        }
        const {windowId} = groupInfo(groupId);
        const members = windowTabs(windowId).filter(item => item.groupId === groupId && !ids.includes(item.id));
        const first = members[0];
        const isBefore = id => tabs.get(id).windowId === windowId && first && tabs.get(id).index < first.index;
        const order = [...ids.filter(isBefore), ...members.map(item => item.id), ...ids.filter(id => !isBefore(id))];
        const list = windowTabs(windowId);
        const index = list
          .slice(
            0,
            list.findIndex(item => item.groupId === groupId),
          )
          .filter(item => !order.includes(item.id)).length;
        regroup(order, windowId, index, groupId);
        return groupId;
      },
      ungroup: async tabIds => {
        requireOpen([tabIds].flat());
        const leaving = Map.groupBy(
          withSplitTabs([tabIds].flat()).filter(id => tabs.get(id).groupId !== undefined),
          id => tabs.get(id).groupId,
        );
        for (const [groupId, ids] of leaving) {
          const {windowId} = groupInfo(groupId);
          const list = windowTabs(windowId);
          const first = list.findIndex(item => item.groupId === groupId);
          const ordered = list.filter(item => ids.includes(item.id)).map(item => item.id);
          const staying = list.filter(item => item.groupId === groupId && !ids.includes(item.id)).length;
          regroup(ordered, windowId, ordered[0] === list[first].id ? first : first + staying, undefined);
        }
      },
      discard: async ids => {
        for (const id of Array.isArray(ids) ? ids : [ids]) {
          const item = tabs.get(id);
          if (item && !item.active) item.discarded = true;
        }
      },
      ...events.tabs,
    },
    tabGroups: {
      query: async ({windowId} = {}) =>
        [...groups.keys()]
          .filter(id => [...tabs.values(), ...leaving.values()].some(item => item.groupId === id))
          .map(groupInfo)
          .filter(group => windowId === undefined || group.windowId === windowId),
      get: async id => groupInfo(id),
      update: async (id, {title, color, collapsed}) => {
        groupInfo(id);
        Object.assign(groups.get(id), clone(JSON.parse(JSON.stringify({title, color, collapsed}))));
        events.tabGroups.onUpdated.fire(groupInfo(id));
        return groupInfo(id);
      },
      move: async (id, {windowId = groupInfo(id).windowId, index}) => {
        const ids = windowTabs(groupInfo(id).windowId)
          .filter(item => item.groupId === id)
          .map(item => item.id);
        const rest = windowTabs(windowId).filter(item => !ids.includes(item.id));
        const at = index < 0 ? rest.length : Math.min(index, rest.length);
        if (rest[at]?.pinned)
          throw new Error("Cannot move the group to an index that is in the middle of pinned tabs.");
        if (rest[at - 1]?.groupId !== undefined && rest[at - 1].groupId === rest[at]?.groupId) {
          throw new Error("Cannot move the group to an index that is in the middle of another group.");
        }
        regroup(ids, windowId, at, id);
        return groupInfo(id);
      },
      ...events.tabGroups,
    },
    contextualIdentities: {
      query: async () => clone(identities),
      create: async details => {
        const identity = {...details, cookieStoreId: `firefox-container-${++containerSequence}`};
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
      getBrowserInfo: async () => ({name: "Firefox", version: "163.0"}),
      sendMessage: async () => undefined,
      ...events.runtime,
    },
    permissions: {
      getAll: async () => ({permissions: [], origins: [], ...(granted.data && {data_collection: [...granted.data]})}),
    },
    commands: {getAll: async () => [], ...events.commands},
    browserAction: {
      openPopup: async () => {},
      setBadgeText: async ({text}) => void Object.assign(button, {text: text}),
      setBadgeBackgroundColor: async ({color}) => void Object.assign(button, {background: color}),
      setBadgeTextColor: async ({color}) => void Object.assign(button, {color: color}),
      setTitle: async ({title}) => void Object.assign(button, {title: title}),
    },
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
    button,
    storage,
    granted,
    finishLoading,
    windows,
    tabs,
    events,
    // Firefox gives a group back with its window, under the ID it had.
    restoreGroup: (id, tabIds) => {
      const {windowId, index} = tabs.get(tabIds[0]);
      regroup(tabIds, windowId, index, id);
    },
    fault,
    clock,
    recentlyClosed,
    identities,
    openWindow,
    split,
    // The open tabs only, with the indexes that they have once every animation has ended.
    windowTabs: id => openTabs(id).map((item, index) => ({...clone(item), index})),
    // Closes tabs as Firefox's own buttons do. The animation lasts until finishClosing or until the test waits for real.
    closeAnimated: ids => removeTabs(ids, true),
    finishClosing,
    writes: () => writes,
    reads: () => reads,
  };
}

const ANIMATES_CLOSES = process.env.CT_ANIMATED_CLOSES === "1";

// A test's own timers, but the wait for a closing animation (LEAVING_POLL_MS), which createFirefox ends by itself, is real.
// It only resolves a promise, unlike an auto-save that happens to be due in as many milliseconds.
const isPoll = (run, ms) => ms === 25 && /\[native code\]/.test(String(run));
const withRealPolls = setOwn => (run, ms) => (isPoll(run, ms) ? setTimeout(run, ms) : setOwn(run, ms));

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
    // A long wait, such as for a request to expire, does not keep the test process running.
    setTimeout: (run, ms) => (ms >= 10000 ? setTimeout(run, ms).unref() : setTimeout(run, ms)),
    clearTimeout,
    ...globals,
    ...(globals.setTimeout && ANIMATES_CLOSES && {setTimeout: withRealPolls(globals.setTimeout)}),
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
