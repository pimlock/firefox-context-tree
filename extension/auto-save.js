"use strict";

// Saves open contexts by themselves: after a change in a window that is bound to a context, its tabs are saved into it.
//
// A saved tab that isn't open stays saved, in its place, so a window that is closing or coming back, and shows only some
// of its tabs, never leaves the context with less than it had. An auto-save drops a tab only when it moved to another
// context's window and is saved there, or when the user closed it, its window is still open, and nothing but an auto-save
// had saved it. Parking, switching, moving tabs and approved batches save the window as it is (`capture`), and the tabs
// they save stay until the next such save.
//
// A saved tab that only an auto-save had saved has `autoSaved: true`. Without it, as in contexts saved before auto-save
// existed, the tab counts as saved by the user.
//
// Firefox can bring back a window that is older than its context, because the context was changed or opened again since.
// Of a tab in such a window, the context keeps its own address, name and note, until the user changes them there.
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
// Window ID -> stable IDs of tabs that closed while it stayed open. They wait here for the next auto-save: if the window
// closes first, or the background stops, nobody knows whether the user meant to close these tabs, and they stay saved.
const closedInWindows = new Map();
// Window ID -> stable IDs of the saved tabs that an auto-save drops when the user closes them. Closing any other tab
// changes nothing to save.
const droppableTabs = new Map();
// Window ID -> stable IDs of tabs that Firefox moved from it to another window. A tab that is only open elsewhere can be a
// copy, which Firefox makes with the same stable ID.
const movedTabIds = new Map();
// Window session value: the `savedAt` of the context when an auto-save last compared it with the window.
const COMPARED_KEY = "contextSavedAt";
// Window ID -> {contextId, isOlder}: whether the window is older than its context. It is decided once per window, and again
// after another window of the context was saved by the user.
const olderWindows = new Map();
// The first save after the background starts looks at the windows that are open then.
let isFirstSave = true;
// Native tab ID -> which of `url`, `label` and `note` changed since the tab opened.
const editedTabs = new Map();
// Native tab ID -> {url, changedAt} of the last address that Firefox reported for it.
const tabAddresses = new Map();
// Native IDs of tabs with a new address whose title has not come yet.
const untitledTabs = new Set();
let changesSince = null;
let autoSaveDue = Infinity;
let autoSaveRestsUntil = 0;
let autoSaveTimer;
let autoSaveTimerAt = Infinity;

// A minor change is saved after `wait` at the latest.
function noteWindowChange(windowId, minor = false, wait = AUTO_SAVE_MINOR_MS) {
  if (!Number.isInteger(windowId) || windowId < 0 || closingWindows.has(windowId)) return;
  changedWindows.add(windowId);
  const now = Date.now();
  if (minor) {
    autoSaveDue = Math.min(autoSaveDue, now + wait);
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
  const isFirst = isFirstSave;
  isFirstSave = false;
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
    if (!olderWindows.has(windowId)) {
      const compared = await browser.sessions.getWindowValue(windowId, COMPARED_KEY).catch(() => undefined);
      // Windows that were open before this value existed have none. They are the context's.
      const isKnown = compared === items[contextId].savedAt || (isFirst && compared === undefined);
      const isSecond = all.find(window => window.contextId === contextId).windowId !== windowId;
      const isOlder = isSecond || !isKnown;
      olderWindows.set(windowId, {contextId, isOlder});
      // So that it is still older after the background restarts.
      if (isOlder && compared === undefined) {
        await browser.sessions.setWindowValue(windowId, COMPARED_KEY, "older").catch(() => {});
      }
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
      const current = olderWindows.get(windowId).isOlder ? withNewerSaved(own, items[contextId].tabs) : own;
      if (own.length) live.push({windowId, contextId, tabs: current, groups});
    } catch {
      // It closed meanwhile, or it changes too fast to be read.
      noteWindowChange(windowId, true);
    }
  }
  let changed = false;
  const open = openTabFinder();
  const savedByUser = userSavedIds(items);
  const handled = [];
  for (const window of live) {
    const context = items[window.contextId];
    const closed = new Set(closedInWindows.get(window.windowId));
    const next = await withLiveTabs(context, window, {
      isElsewhere: async id =>
        movedTabIds.get(window.windowId)?.has(id) && (await open.savedElsewhere(id, window.contextId, items, live)),
      isClosed: async id => closed.has(id) && !(await open.isOpen(id)),
      savedByUser,
    });
    handled.push({windowId: window.windowId, closed});
    droppableTabs.set(window.windowId, new Set(next.tabs.flatMap(node => (isDroppable(node) ? [node.id] : []))));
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
  for (const {windowId, closed} of handled) for (const id of closed) closedInWindows.get(windowId)?.delete(id);
  for (const {windowId, contextId} of live) {
    const {savedAt, tabs} = items[contextId];
    const saved = new Set(tabs.map(node => node.id));
    for (const id of movedTabIds.get(windowId) ?? []) if (!saved.has(id)) movedTabIds.get(windowId).delete(id);
    // A window that closed meanwhile then counts as older, which changes nothing.
    if (olderWindows.get(windowId)?.isOlder === false) {
      await browser.sessions.setWindowValue(windowId, COMPARED_KEY, savedAt).catch(() => {});
    }
  }
  if (empty) await saveReturnedContexts();
}

// The window's tabs are the context's: it was opened with them, or they are being saved as they are.
function followWindow(windowId, contextId) {
  for (const [id, window] of olderWindows) if (window.contextId === contextId) olderWindows.delete(id);
  olderWindows.set(windowId, {contextId, isOlder: false});
  if (!returningWindows.has(windowId)) noteWindowChange(windowId);
}

// The tabs of a window that is older than its context, with the address, name and note that the context has, except those
// that changed in this window.
function withNewerSaved(tree, savedTabs) {
  const saved = new Map(savedTabs.map(node => [node.id, node]));
  return tree.map(node => {
    const known = saved.get(node.id);
    if (!known) return node;
    const edited = editedTabs.get(node.tabId);
    const next = {...node};
    if (!edited?.has("url") && known.url !== node.url && !NEW_TAB_URLS.has(known.url)) {
      next.url = known.url;
      next.pageTitle = savedPageTitle(known);
    }
    if (!edited?.has("label")) next.label = known.label ?? null;
    if (!edited?.has("note")) next.note = known.note ?? "";
    next.title = next.label || next.pageTitle || next.url;
    return next;
  });
}

// A blank tab that was saved before its site had answered isn't empty: its title is the address.
function isEmptyTab(node) {
  return isBlankTab(node) && !ADDRESS_TITLE.test(node.title ?? "");
}

// Nothing is lost with an empty tab that the user closes, whoever saved it.
function isDroppable(node) {
  return node.autoSaved === true || isEmptyTab(node);
}

function userSavedIds(items) {
  return new Set(
    Object.values(items).flatMap(({tabs}) => tabs.flatMap(node => (node.autoSaved === true ? [] : [node.id]))),
  );
}

// The tabs as an auto-save stores them. A tab keeps the mark it has in `known`, the tabs saved before, latest first. A new
// one is marked, unless it comes from another context where the user saved it. So is a page that opened in a tab that was
// empty when the user saved it.
function markAutoSaved(tabs, known, savedByUser = new Set()) {
  const before = new Map();
  for (const node of known) if (!before.has(node.id)) before.set(node.id, node);
  return tabs.map(({autoSaved: _, ...node}) => {
    const saved = before.get(node.id);
    const marked = saved
      ? saved.autoSaved === true || (isEmptyTab(saved) && !isBlankTab(node))
      : !savedByUser.has(node.id);
    return marked ? {...node, autoSaved: true} : node;
  });
}

// The context with the tabs of its window, and with the saved tabs that aren't open there, except those that are saved
// in another context (`isElsewhere`) and droppable ones that the user closed (`isClosed`).
async function withLiveTabs(context, {windowId, tabs: tree, groups}, {isElsewhere, isClosed, savedByUser}) {
  const here = new Set(tree.map(node => node.id));
  const missing = context.tabs.filter(node => !here.has(node.id));
  const isNew = newWindows.get(windowId);
  const gone = new Set();
  for (const node of missing) {
    if ((isDroppable(node) && (await isClosed(node.id))) || (await isElsewhere(node.id))) gone.add(node.id);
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
  const active = isNew ? merged : merged.map(node => ({...node, active: node.id === activeId}));
  const tabs = markAutoSaved(withoutTabIds(active), context.tabs, savedByUser);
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
    async isOpen(id) {
      read ??= load();
      return (await read).has(id);
    },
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

function noteEdit(tabId, field) {
  if (!editedTabs.has(tabId)) editedTabs.set(tabId, new Set());
  editedTabs.get(tabId).add(field);
}

// The address a tab opens with. A tab that Firefox reopens can show about:blank until its page loads.
function noteAddress({id, url, incognito}) {
  if (!incognito && !BLANK_URL.test(url) && !tabAddresses.has(id)) tabAddresses.set(id, {url, changedAt: 0});
}

watchTabNodes((tabId, windowId, changed) => {
  for (const field of ["label", "note"]) if (changed.includes(field)) noteEdit(tabId, field);
  if (windowId !== undefined) return noteWindowChange(windowId);
  browser.tabs.get(tabId).then(
    tab => noteWindowChange(tab.windowId),
    () => {},
  );
});
browser.tabs.onCreated.addListener(tab => {
  closingWindows.delete(tab.windowId);
  noteAddress(tab);
  if (!tab.incognito) noteWindowChange(tab.windowId);
});
browser.tabs.onUpdated.addListener(
  (tabId, changes, tab) => {
    if (tab.incognito) return;
    if (changes.url && !BLANK_URL.test(changes.url)) {
      const last = tabAddresses.get(tabId);
      const now = Date.now();
      tabAddresses.set(tabId, {url: changes.url, changedAt: now});
      if (last && last.url !== changes.url) noteEdit(tabId, "url");
      // A page can change its own address all the time, such as a map or a long article.
      if (last && tab.status === "complete" && now - last.changedAt < AUTO_SAVE_BURST_MS) {
        return noteWindowChange(tab.windowId, true, AUTO_SAVE_BURST_MS);
      }
      untitledTabs.add(tabId);
    }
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
browser.tabs.onDetached.addListener((tabId, info) => {
  if (!info) return;
  const {oldWindowId} = info;
  if (!movedTabIds.has(oldWindowId)) movedTabIds.set(oldWindowId, new Set());
  movedTabIds.get(oldWindowId).add(cachedTabNode(tabId)?.id);
  noteWindowChange(oldWindowId);
});
browser.tabs.onAttached.addListener((tabId, {newWindowId}) => {
  movedTabIds.get(newWindowId)?.delete(cachedTabNode(tabId)?.id);
  noteWindowChange(newWindowId);
});
browser.tabGroups.onUpdated.addListener(({windowId}) => noteWindowChange(windowId));
browser.tabGroups.onMoved.addListener(({windowId}) => noteWindowChange(windowId));
browser.tabs.onRemoved.addListener((tabId, {windowId, isWindowClosing}) => {
  untitledTabs.delete(tabId);
  editedTabs.delete(tabId);
  tabAddresses.delete(tabId);
  if (isWindowClosing) {
    closingWindows.add(windowId);
    changedWindows.delete(windowId);
    closedInWindows.delete(windowId);
    return;
  }
  const id = cachedTabNode(tabId)?.id;
  if (!id) return;
  if (!closedInWindows.has(windowId)) closedInWindows.set(windowId, new Set());
  closedInWindows.get(windowId).add(id);
  if (droppableTabs.get(windowId)?.has(id)) noteWindowChange(windowId);
});
browser.windows.onRemoved.addListener(windowId => {
  closingWindows.delete(windowId);
  changedWindows.delete(windowId);
  newWindows.delete(windowId);
  closedInWindows.delete(windowId);
  droppableTabs.delete(windowId);
  movedTabIds.delete(windowId);
  olderWindows.delete(windowId);
});
browser.tabs.query({}).then(
  tabs => tabs.forEach(noteAddress),
  () => {},
);
// Changes that a background that stopped did not save.
browser.windows.getAll({windowTypes: ["normal"]}).then(
  windows => {
    for (const {id, incognito} of windows) if (!incognito) noteWindowChange(id);
  },
  () => {},
);
