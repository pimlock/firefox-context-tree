"use strict";

// Saves open contexts by themselves: after a change in a window that is bound to a context, its tabs are saved into it.
//
// An auto-save only adds and updates. A saved tab that isn't open stays saved, in its place, unless it is open in
// another context's window and saved there. So a window that is closing or coming back, and shows only some of its tabs,
// never leaves the context with less than it had. Parking, switching, moving tabs and approved batches save the
// window as it is (`capture`).
//
// A window whose context has no saved tabs is saved by returned-windows.js. Requests, parking and moving run in the
// background's queue, and so does an auto-save, which therefore never sees one of them half-way.

// A burst of changes is saved once, when it has been quiet for this long, or has lasted for AUTO_SAVE_BURST_MS.
const AUTO_SAVE_QUIET_MS = 500;
const AUTO_SAVE_BURST_MS = 5000;
// A page can change its title all the time, and the user can switch tabs all the time. Alone, such changes wait this
// long, as Firefox's own session store does.
const AUTO_SAVE_MINOR_MS = 15000;

// Every write stores all contexts, which takes about half a second for 12,000 tabs. After a slow save the next one waits
// this many times as long, up to AUTO_SAVE_BURST_MS, so that saving never takes up the background's time.
const AUTO_SAVE_REST = 10;

const changedWindows = new Set();
// Windows whose tabs are closing with them, until Firefox reports that the window is gone.
const closingWindows = new Set();
// Window ID -> whether it is still new, for windows bound to a context. Firefox or Context Tree can still be putting a
// new window's tabs and groups back, and after the background starts that can be so for every window. It is new for
// RETURNED_WINDOW_WAIT_MS after it is first saved.
const newWindows = new Map();
// Native IDs of tabs with a new address whose title has not come yet.
const untitledTabs = new Set();
let changesSince = null;
let autoSaveDue = Infinity;
let autoSaveRestsUntil = 0;
let autoSaveTimer;
let autoSaveTimerAt = Infinity;

function noteWindowChange(windowId, minor = false) {
  if (!Number.isInteger(windowId) || windowId < 0 || closingWindows.has(windowId)) return;
  changedWindows.add(windowId);
  const now = Date.now();
  if (minor) {
    autoSaveDue = Math.min(autoSaveDue, now + AUTO_SAVE_MINOR_MS);
  } else {
    changesSince ??= now;
    const due = Math.min(now + AUTO_SAVE_QUIET_MS, changesSince + AUTO_SAVE_BURST_MS);
    autoSaveDue = Math.max(due, Math.min(autoSaveRestsUntil, now + AUTO_SAVE_BURST_MS));
  }
  scheduleAutoSave();
}

// A later change does not set the timer again. When the timer ends, it waits for the rest.
function scheduleAutoSave() {
  if (autoSaveTimerAt <= autoSaveDue) return;
  clearTimeout(autoSaveTimer);
  const due = autoSaveDue;
  autoSaveTimerAt = due;
  autoSaveTimer = setTimeout(
    () => {
      autoSaveTimerAt = Infinity;
      void serialize(() => saveChangedWindows(due)).catch(() => {});
    },
    Math.max(0, due - Date.now()),
  );
}

async function saveChangedWindows(due) {
  if (autoSaveDue > due) return scheduleAutoSave();
  const windowIds = [...changedWindows];
  changedWindows.clear();
  changesSince = null;
  autoSaveDue = Infinity;
  const started = Date.now();
  try {
    await saveOpenContexts(windowIds);
    autoSaveRestsUntil = Date.now() + (Date.now() - started) * AUTO_SAVE_REST;
  } catch {
    // For example a full disk. The windows are saved with a later change, or tried again after a while.
    for (const id of windowIds) noteWindowChange(id, true);
  }
}

async function contextIdOf(windowId) {
  return browser.sessions.getWindowValue(windowId, WINDOW_KEY).catch(() => undefined);
}

async function saveOpenContexts(windowIds) {
  const all = [];
  for (const {id, incognito} of await browser.windows.getAll({windowTypes: ["normal"]})) {
    const contextId = incognito ? null : await contextIdOf(id);
    if (contextId) all.push({windowId: id, contextId});
  }
  const bound = all.filter(({windowId}) => windowIds.includes(windowId));
  if (!bound.length) return;
  const items = await contexts();
  const live = [];
  let empty = false;
  for (const {windowId, contextId} of bound) {
    if (!Object.hasOwn(items, contextId) || returningWindows.has(windowId)) continue;
    if (!items[contextId].tabs.length) {
      empty = true;
      continue;
    }
    if (!newWindows.has(windowId)) {
      newWindows.set(windowId, true);
      setTimeout(() => {
        if (!newWindows.has(windowId)) return;
        newWindows.set(windowId, false);
        noteWindowChange(windowId);
      }, RETURNED_WINDOW_WAIT_MS);
    }
    try {
      const {tabs, groups} = (await liveContext(windowId)).live;
      // A context can be open in two windows with the same tabs, when Firefox reopens one of them. As everywhere else,
      // the first window is then the context's.
      const first = all.slice(
        0,
        all.findIndex(window => window.windowId === windowId),
      );
      const others = new Set(first.filter(window => window.contextId === contextId).map(window => window.windowId));
      const taken = others.size ? await openTabNodeIds(others) : new Set();
      const own = pruneTree(tabs, id => !taken.has(id));
      if (own.length) live.push({windowId, contextId, tabs: own, groups});
    } catch {
      // It closed meanwhile, or it changes too fast to be read.
      noteWindowChange(windowId, true);
    }
  }
  let changed = false;
  const open = openTabFinder();
  for (const window of live) {
    const context = items[window.contextId];
    const next = await withLiveTabs(context, window, id => open.savedElsewhere(id, window.contextId, items, live));
    if (sameSaved(next, context)) continue;
    items[context.id] = next;
    changed = true;
  }
  if (changed) {
    for (const {windowId} of live) {
      // Its tabs disappeared while they were read. The context keeps what it had. The other windows are read again.
      const isOpen = !closingWindows.has(windowId) && (await browser.windows.get(windowId).catch(() => null));
      if (!isOpen) {
        for (const other of live) if (other.windowId !== windowId) noteWindowChange(other.windowId);
        return;
      }
    }
    await browser.storage.local.set({[DATA_KEY]: items});
  }
  if (empty) await saveReturnedContexts();
}

// The context with the tabs of its window, and with the saved tabs that aren't open there, except those that
// `isElsewhere` says are saved in another context.
async function withLiveTabs(context, {windowId, tabs: tree, groups}, isElsewhere) {
  const here = new Set(tree.map(node => node.id));
  const missing = context.tabs.filter(node => !here.has(node.id));
  const isNew = newWindows.get(windowId);
  const gone = new Set();
  for (const node of missing) {
    // Nothing is lost with an empty tab that the user opened and closed.
    if ((!isNew && isBlankTab(node)) || (await isElsewhere(node.id))) gone.add(node.id);
  }
  const live = storedTabs(
    tree,
    context.tabs.filter(node => here.has(node.id)),
  );
  const merged = returnedTree(live, context.tabs, {
    gone,
    unopened: new Set(isNew ? [] : missing.map(node => node.id)),
    settled: () => true,
    groupSettled: () => !isNew,
  });
  // The first tabs saved from a second window of the context go after the others.
  if (missing.length === context.tabs.length) {
    const place = node => (node.pinned ? 0 : 2) + (here.has(node.id) ? 1 : 0);
    merged.sort((a, b) => place(a) - place(b));
  }
  const activeId = (tree.find(node => node.active) ?? tree[0]).id;
  const tabs = withoutTabIds(isNew ? merged : merged.map(node => ({...node, active: node.id === activeId})));
  const known = groupsOf(tabs, [...(context.groups ?? []), ...groups]);
  const {groups: _, ...rest} = context;
  return {...rest, ...(known.length && {groups: known}), savedAt: new Date().toISOString(), tabs};
}

// Tells whether a tab that a context has saved is open in another context's window, and saved in that context now or
// with this save. Windows and tabs are read only when it is first asked.
function openTabFinder() {
  let read;
  const load = async () => {
    const tabs = (await browser.tabs.query({})).filter(tab => !tab.incognito && !removedTabIds.has(tab.id));
    const nodes = await readTabNodes(tabs);
    const contextIds = new Map();
    for (const id of new Set(tabs.map(tab => tab.windowId))) contextIds.set(id, await contextIdOf(id));
    return new Map(tabs.map((tab, index) => [nodes[index]?.id, contextIds.get(tab.windowId)]));
  };
  const saved = new Map();
  return {
    async savedElsewhere(id, contextId, items, live) {
      read ??= load();
      const other = (await read).get(id);
      if (!other || other === contextId || !Object.hasOwn(items, other)) return false;
      if (!saved.has(other)) {
        const windows = live.filter(window => window.contextId === other);
        saved.set(other, new Set([items[other], ...windows].flatMap(({tabs}) => tabs.map(node => node.id))));
      }
      return saved.get(other).has(id);
    },
  };
}

watchTabNodes((tabId, windowId) => {
  if (windowId !== undefined) return noteWindowChange(windowId);
  browser.tabs.get(tabId).then(
    tab => noteWindowChange(tab.windowId),
    () => {},
  );
});
browser.tabs.onCreated.addListener(tab => {
  closingWindows.delete(tab.windowId);
  if (!tab.incognito) noteWindowChange(tab.windowId);
});
browser.tabs.onUpdated.addListener(
  (tabId, changes, tab) => {
    if (tab.incognito) return;
    if (changes.url) untitledTabs.add(tabId);
    const titled = changes.title && !isAddressTitle(changes.title, tab.url) && untitledTabs.delete(tabId);
    const major =
      titled ||
      changes.url ||
      changes.status === "complete" ||
      changes.pinned !== undefined ||
      changes.groupId !== undefined ||
      // Only its icon tells that a page failed to load, and that its title is Firefox's.
      ERROR_PAGE_ICONS.has(changes.favIconUrl);
    if (major || changes.title) noteWindowChange(tab.windowId, !major);
  },
  {properties: ["favIconUrl", "groupId", "pinned", "status", "title", "url"]},
);
browser.tabs.onMoved.addListener((_tabId, {windowId}) => noteWindowChange(windowId));
browser.tabs.onActivated.addListener(({windowId}) => noteWindowChange(windowId, true));
browser.tabs.onDetached.addListener((_tabId, info) => noteWindowChange(info?.oldWindowId));
browser.tabs.onAttached.addListener((_tabId, {newWindowId}) => noteWindowChange(newWindowId));
browser.tabGroups.onUpdated.addListener(({windowId}) => noteWindowChange(windowId));
browser.tabGroups.onMoved.addListener(({windowId}) => noteWindowChange(windowId));
// Closing a tab adds nothing to save: the context keeps it.
browser.tabs.onRemoved.addListener((tabId, {windowId, isWindowClosing}) => {
  untitledTabs.delete(tabId);
  if (!isWindowClosing) return;
  closingWindows.add(windowId);
  changedWindows.delete(windowId);
});
browser.windows.onRemoved.addListener(windowId => {
  closingWindows.delete(windowId);
  changedWindows.delete(windowId);
  newWindows.delete(windowId);
});
// Changes that a background that stopped did not save.
browser.windows.getAll({windowTypes: ["normal"]}).then(
  windows => {
    for (const {id, incognito} of windows) if (!incognito) noteWindowChange(id);
  },
  () => {},
);
