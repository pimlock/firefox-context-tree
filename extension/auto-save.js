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
// A context has at most one current window: the one it was last opened in, or that the user last saved. Firefox can bring
// back other windows of it, which are older. What the context has saved wins over them, whatever the field: an auto-save
// takes a saved tab's data only from the open tab that they came from (`sourceTabs`). An older window adds the tabs that
// the context does not have, and the names, notes and folding that the user changes in it, unless the current window has
// that tab open too. The rest waits until the user saves or parks that window.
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
// Window ID -> stable IDs of its tabs that closed while it stayed open, also those that the user had dragged to another
// window. They wait here for the next auto-save: if the window closes first, or the background stops, nobody knows
// whether the user meant to close these tabs, and they stay saved.
const closedInWindows = new Map();
// Window session value: [stable ID, time] of saved tabs that the user closed in the window or dragged out of it. 0.32.0 had
// only the IDs. A saved tab that is neither open nor in this list is one that Firefox did not bring back, or that another
// window saved. Firefox stores the list with the window's tabs, so after a crash the two still belong together. Both can
// be from before a tab was opened again, so the context keeps the time of that with the tab, as `reopenedAt`.
const CLOSED_KEY = "closedTabs";
// Window ID -> a promise of {times, isKept}. `times`: stable ID -> time. `isKept`: the window has such a list, so it can be
// relied on.
const userClosedTabs = new Map();
// Window ID -> stable IDs of the saved tabs that an auto-save drops when the user closes them. Closing any other tab
// changes nothing to save.
const droppableTabs = new Map();
// Window ID -> stable IDs of tabs that Firefox moved from it to another window. A tab that is only open elsewhere can be a
// copy, which Firefox makes with the same stable ID.
const movedTabIds = new Map();
// Context ID -> stable ID of a saved tab -> native ID of the open tab that its data come from.
const sourceTabs = new Map();
// Window ID -> {contextId, isCurrent, name, names}. `names` are those of NAMES_KEY, and `name` is the last of them.
const savedWindows = new Map();
// Window session value: the names of the window, at most two. A context stores the name of its current window with the
// `savedAt` it had then, as `window: {name, savedAt}`, in the same write as its tabs. So a window is current if the context
// has one of its names, and nothing else changed the context since.
//
// Firefox can lose the last seconds of a window's values, after a crash or when a window closes, so auto-saves leave the
// name alone. A window gets a new name only when it becomes the current one, or when the user saves it: what Firefox then
// has of it from before counts as older. The new name is stored first, next to the one that still counts, so that the window is
// the current one whichever of the two the context has.
const NAMES_KEY = "contextWindow";
// Native tab ID -> when a tab was last used before the background first recorded a use of it. A window that comes back
// shows its tabs, which says nothing about how old it is.
const earlierUses = new Map();
// The first save after the background starts looks at the windows that are open then.
let isFirstSave = true;
// Native tab ID -> field -> when the user last changed it. Context Tree itself writes these, and nothing else does.
const USER_FIELDS = ["label", "note", "folded"];
const userEdits = new Map();
// Native tab ID -> when Firefox last reported a new address for it.
const addressTimes = new Map();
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
    const isWritten = await saveOpenContexts(windowIds);
    // Without a write it was slow only because the computer is busy, and waiting would leave a new page unsaved for longer.
    if (isWritten) autoSaveRestsUntil = Date.now() + (Date.now() - started) * AUTO_SAVE_REST;
  } catch {
    // For example a full disk. The windows are saved with a later change, or tried again after a while.
    for (const id of windowIds) noteWindowChange(id, true);
  }
}

function closedByUser(windowId) {
  if (!userClosedTabs.has(windowId)) {
    const stored = browser.sessions.getWindowValue(windowId, CLOSED_KEY).catch(() => null);
    const read = items => ({
      times: new Map((items ?? []).map(item => (Array.isArray(item) ? item : [item, 0]))),
      isKept: Array.isArray(items),
    });
    userClosedTabs.set(windowId, stored.then(read));
  }
  return userClosedTabs.get(windowId);
}

function isClosedByUser({times}, {id, reopenedAt}) {
  return times.has(id) && times.get(id) >= (reopenedAt ?? 0);
}

async function storeClosedByUser(windowId, {times}) {
  await browser.sessions.setWindowValue(windowId, CLOSED_KEY, [...times]).catch(() => {});
}

// Tabs that close together are written once.
async function noteClosedByUser(windowId, id) {
  const time = Date.now();
  const closed = await closedByUser(windowId);
  closed.times.set(id, time);
  if (closed.isWriting) return;
  closed.isWriting = true;
  const isBound = await contextIdOf(windowId);
  closed.isWriting = false;
  if (isBound) await storeClosedByUser(windowId, closed);
}

// After a save: only tabs that are still saved count. A window that had no list gets one. Nobody knows about the tabs that
// it lacks by then, so they count as closed.
async function updateClosedByUser(windowId, saved, open) {
  const closed = await closedByUser(windowId);
  const ids = new Set(saved.map(node => node.id));
  const gone = [...closed.times.keys()].filter(id => !ids.has(id));
  if (closed.isKept && !gone.length) return;
  for (const id of gone) closed.times.delete(id);
  if (!closed.isKept) for (const id of ids) if (!open.has(id)) closed.times.set(id, Date.now());
  closed.isKept = true;
  await storeClosedByUser(windowId, closed);
}

// The saved tabs, with the time for those that the user had closed in the window and that are open there again.
async function withReopened(windowId, tabs, open) {
  const closed = await closedByUser(windowId);
  return tabs.map(node =>
    open.has(node.id) && isClosedByUser(closed, node) ? {...node, reopenedAt: Date.now()} : node,
  );
}

async function contextIdOf(windowId) {
  return browser.sessions.getWindowValue(windowId, WINDOW_KEY).catch(() => undefined);
}

// Returns whether it stored anything.
async function saveOpenContexts(windowIds) {
  const isFirst = isFirstSave;
  isFirstSave = false;
  const bound = [];
  for (const {id, incognito} of await browser.windows.getAll({windowTypes: ["normal"]})) {
    if (incognito || !windowIds.includes(id)) continue;
    const contextId = await contextIdOf(id);
    if (contextId) bound.push({windowId: id, contextId});
  }
  if (!bound.length) return false;
  const items = await contexts();
  const savedTimes = new Map(Object.values(items).map(({id, savedAt}) => [id, Date.parse(savedAt) || 0]));
  const live = [];
  let empty = false;
  for (const {windowId, contextId} of bound) {
    if (!Object.hasOwn(items, contextId)) continue;
    if (returningWindows.has(windowId) || !items[contextId].tabs.length) {
      // In an empty context, the user can have pinned or folded the blank tab since, and nothing else saves that. A window
      // that returns to its pages is looked at when they load, which takes too many reads to do it with every auto-save.
      if (items[contextId].tabs.every(isBlankTab)) empty = true;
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
    if (savedWindows.get(windowId)?.contextId !== contextId) await compareWindow(windowId, items[contextId], isFirst);
    try {
      const {tabs, groups} = (await liveContext(windowId)).live;
      if (tabs.length) live.push({windowId, contextId, tabs, groups});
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
      savedTime: savedTimes.get(context.id),
    });
    const here = new Set(window.tabs.map(node => node.id));
    if (savedWindows.get(window.windowId).isCurrent) next.tabs = await withReopened(window.windowId, next.tabs, here);
    const edits = window.tabs.flatMap(({tabId}) => [...(userEdits.get(tabId) ?? [])].map(edit => [tabId, ...edit]));
    handled.push({windowId: window.windowId, closed, edits});
    droppableTabs.set(window.windowId, new Set(next.tabs.flatMap(node => (isDroppable(node) ? [node.id] : []))));
    if (sameSaved(next, context)) continue;
    items[context.id] = next;
    changed = true;
  }
  for (const contextId of new Set(live.map(window => window.contextId))) {
    const marked = withWindow(items[contextId]);
    const [before, now] = [items[contextId].window, marked.window];
    if (before?.name === now?.name && before?.savedAt === now?.savedAt) continue;
    items[contextId] = marked;
    changed = true;
  }
  if (changed) {
    for (const {windowId} of live) {
      // Its tabs disappeared while they were read. The context keeps what it had. The other windows are read again.
      const isOpen = !closingWindows.has(windowId) && (await browser.windows.get(windowId).catch(() => null));
      if (!isOpen) {
        for (const other of live) if (other.windowId !== windowId) noteWindowChange(other.windowId);
        return false;
      }
    }
    await browser.storage.local.set({[DATA_KEY]: items});
  }
  for (const {windowId, closed, edits} of handled) {
    for (const id of closed) closedInWindows.get(windowId)?.delete(id);
    // An edit is saved once, so that it never replaces what another window saves later.
    for (const [tabId, field, time] of edits) {
      if (userEdits.get(tabId)?.get(field) === time) userEdits.get(tabId).delete(field);
    }
  }
  for (const {windowId, contextId, tabs} of live) {
    const saved = new Set(items[contextId].tabs.map(node => node.id));
    for (const id of movedTabIds.get(windowId) ?? []) if (!saved.has(id)) movedTabIds.get(windowId).delete(id);
    await updateClosedByUser(windowId, items[contextId].tabs, new Set(tabs.map(node => node.id)));
  }
  if (empty) await saveReturnedContexts();
  return changed;
}

// Decides whether a window that was not saved before, in this run of the background, is its context's current one.
async function compareWindow(windowId, context, isFirst) {
  const known = await browser.sessions.getWindowValue(windowId, NAMES_KEY).catch(() => null);
  const names = known ?? [];
  const {window} = context;
  const isNamed = Boolean(window) && window.savedAt === context.savedAt;
  let isSame = isNamed && names.includes(window.name);
  // No name tells when 0.30.0 or an earlier version saved the context, or opened this window, also after going back to it.
  if (!known || (!window && names.length)) {
    isSame = (await isOnlyWindow(windowId, context.id)) && (await isUpToDate(windowId, context, isFirst));
  }
  const isCurrent = isSame && !currentWindow(context.id);
  savedWindows.set(windowId, {contextId: context.id, isCurrent, name: names.at(-1), names});
  if (isCurrent && !names.length) await nameWindow(windowId, []);
  // Firefox can bring back a window twice, for example with Restore Previous Session. Only one of them keeps the name. A
  // window without any that is an older one stays that: an empty list says so.
  if (!isCurrent && (isSame || !known)) await browser.sessions.setWindowValue(windowId, NAMES_KEY, []).catch(() => {});
}

async function isOnlyWindow(windowId, contextId) {
  for (const {id, incognito} of await browser.windows.getAll({windowTypes: ["normal"]})) {
    if (id !== windowId && !incognito && (await contextIdOf(id)) === contextId) return false;
  }
  return true;
}

// Whether a window is as late as its context, when neither has a name that tells. It is older if the context was opened
// and saved in another window after it closed, which leaves a saved tab that was used later than in this window. While a
// window is closed, the user can also name a saved tab or change its note. So in a window that was not open when the
// background started, those must be as they are saved.
async function isUpToDate(windowId, context, isFirst) {
  if (!context.tabs?.length) return isFirst;
  const open = new Map(
    (await windowTree(windowId)).map(node => {
      const lastUsedAt = (earlierUses.has(node.tabId) ? earlierUses.get(node.tabId) : node.lastUsedAt) ?? 0;
      return [node.id, {...node, lastUsedAt}];
    }),
  );
  const latest = Math.max(0, ...[...open.values()].map(node => node.lastUsedAt));
  return context.tabs.every(saved => {
    const node = open.get(saved.id);
    if ((saved.lastUsedAt ?? 0) > (node?.lastUsedAt ?? latest)) return false;
    return isFirst || !node || ["label", "note"].every(field => !saved[field] || saved[field] === node[field]);
  });
}

// Whether only the new tabs of the window are saved, because its context was saved after it. Reads and changes nothing, so
// it also tells this before a save has looked at the window.
async function isOlderWindow(windowId, context) {
  // Without a name, as when an earlier version saved the context, nothing tells which of the two is older.
  const {window} = context;
  if (!context.tabs.length || !window) return false;
  const known = savedWindows.get(windowId);
  const isKnown = known?.contextId === context.id;
  const names = isKnown ? known.names : await browser.sessions.getWindowValue(windowId, NAMES_KEY).catch(() => null);
  // 0.30.0 can have opened the window, after going back to it. It then has no name, and can be the newer one.
  if (!names?.length) return false;
  if (isKnown) return !known.isCurrent;
  return window.savedAt !== context.savedAt || !names.includes(window.name) || Boolean(currentWindow(context.id));
}

// The saved tabs that parking the window would take out of its context although the user didn't close them. In a window that
// isn't the current one, that is every saved tab that isn't open in it. In the current one, it is a tab that Firefox did
// not bring back after a crash, or that another window saved. An empty tab, or one that is open elsewhere, is no loss there.
// Reads and changes nothing. Before a save has looked at the window, this can miss tabs.
async function tabsParkingDrops(windowId, context) {
  if (!context?.tabs?.length || returningWindows.has(windowId)) return [];
  const known = savedWindows.get(windowId);
  const isKnown = known?.contextId === context.id;
  if (!isKnown && !(await isOlderWindow(windowId, context))) return [];
  const tabs = (await browser.tabs.query({windowId})).filter(tab => !removedTabIds.has(tab.id));
  const here = new Set((await readTabNodes(tabs)).map(node => node?.id));
  let lost = context.tabs.filter(node => !here.has(node.id) && !isEmptyTab(node));
  if (!lost.length) return lost;
  // The context keeps those (`withTabsElsewhere`).
  const others = await otherWindows(windowId, context.id);
  const elsewhere = await tabsOf(others);
  lost = lost.filter(({id}) => !elsewhere.has(id));
  if (!isKnown || !known.isCurrent) return lost;
  // Without a list, nobody knows. 0.31.0 also kept a tab that the user dragged to another window and closed there.
  const closed = await closedByUser(windowId);
  if (!closed.isKept) return [];
  const open = await openTabNodeIds();
  // The user can also have closed a tab in another window of the context, where no save has noticed it yet.
  const lists = [closed, ...(await Promise.all(others.map(closedByUser)))];
  return lost.filter(node => !lists.some(list => isClosedByUser(list, node)) && !open.has(node.id));
}

async function parkingDropTitles(windowId, context) {
  return (await tabsParkingDrops(windowId, context)).map(({id, title, url}) => ({id, title: title || url}));
}

// What a page says about archiving an open context that has several windows, or undefined. Reads and changes nothing.
async function archivePlan(windows, context, windowId) {
  const own = windows.filter(win => win.contextId === context.id);
  if (own.length < 2) return undefined;
  const isCurrent = ({id}) => savedWindows.get(id)?.contextId === context.id && savedWindows.get(id).isCurrent;
  const main = own.find(isCurrent) ?? own.find(win => win.id === windowId) ?? own[0];
  return {windows: own.length, windowId: main.id, drops: await parkingDropTitles(main.id, context)};
}

// The IDs of the context's other open windows.
async function otherWindows(windowId, contextId) {
  return (await openWindows()).flatMap(win => (win.id !== windowId && win.contextId === contextId ? [win.id] : []));
}

// Stable IDs of the tabs that these windows show.
async function tabsOf(windowIds) {
  return windowIds.length ? openTabNodeIds(new Set(windowIds)) : new Set();
}

// What the user saves of a window, `snapshot`, together with the context's saved tabs that another open window of it still
// shows. They stay as they were saved, at their places.
async function withTabsElsewhere(windowId, context, snapshot) {
  if (!context.tabs?.length) return snapshot;
  const here = new Set(snapshot.tabs.map(node => node.id));
  const elsewhere = await tabsOf(await otherWindows(windowId, context.id));
  const kept = new Set(context.tabs.flatMap(({id}) => (elsewhere.has(id) && !here.has(id) ? [id] : [])));
  if (!kept.size) return snapshot;
  const gone = new Set(context.tabs.flatMap(({id}) => (kept.has(id) ? [] : [id])));
  // The window can have the context's groups under other IDs, and its own selected tab counts.
  const known = followGroups(context.tabs, new Map(snapshot.tabs.map(node => [node.id, node])));
  const merged = withoutTabIds(withMissingTabs(snapshot.tabs, known, gone, kept));
  const activeId = (merged.find(node => node.active && here.has(node.id)) ?? merged.find(node => node.active))?.id;
  const tabs = merged.map(node => ({...node, active: node.id === activeId}));
  const groups = groupsOf(tabs, [...(snapshot.groups ?? []), ...(context.groups ?? [])]);
  const {groups: _, ...rest} = snapshot;
  return {...rest, ...(groups.length && {groups}), tabs};
}

// Throws unless the user agreed to lose each of those tabs: `agreed` holds the stable IDs of the ones that were shown.
async function checkParkingDrops(windowId, context, agreed = []) {
  if (!context?.tabs?.length || returningWindows.has(windowId)) return;
  await isCurrentWindow(windowId, context);
  const lost = (await tabsParkingDrops(windowId, context)).filter(({id}) => !agreed.includes(id));
  invariant(!lost.length, "savedTabsNotOpen", String(lost.length));
}

// Also looks at a window that no save has looked at yet.
async function isCurrentWindow(windowId, context) {
  if (savedWindows.get(windowId)?.contextId !== context.id) await compareWindow(windowId, context, isFirstSave);
  return savedWindows.get(windowId).isCurrent;
}

function currentWindow(contextId) {
  return [...savedWindows.values()].find(window => window.contextId === contextId && window.isCurrent);
}

async function nameWindow(windowId, names) {
  const name = crypto.randomUUID();
  Object.assign(savedWindows.get(windowId), {name, names: [...names, name]});
  await browser.sessions.setWindowValue(windowId, NAMES_KEY, [...names, name]).catch(() => {});
}

// The context with the name of its current window, for the write that saves it. Without an open one it keeps the last
// name, which no longer counts once `savedAt` changes.
function withWindow(context) {
  const name = currentWindow(context.id)?.name;
  return name ? {...context, window: {name, savedAt: context.savedAt}} : context;
}

// The window becomes the context's current one: the context was opened in it (`isOpened`), or is being saved with its
// `tabs` ({id, tabId}) as they are. `isAuto`: the user did not ask for that save.
async function followWindow(windowId, context, tabs, {isOpened = false, isAuto = false} = {}) {
  if (!isOpened && savedWindows.get(windowId)?.contextId !== context.id) {
    await compareWindow(windowId, context, isFirstSave);
  }
  const before = savedWindows.get(windowId);
  const wasCurrent = before?.contextId === context.id && before.isCurrent;
  let {name, names = []} = before ?? {};
  if (!wasCurrent || !isAuto || !name) {
    // The name that still counts is the one the context has. After a save that failed, the window's last one is newer.
    const isSaved = context.window && context.window.savedAt === context.savedAt;
    // It is another window's when this one became the current one only in such a save.
    const isOwn = isOpened || names.includes(context.window?.name);
    const counting = isSaved ? isOwn && context.window.name : name;
    name = crypto.randomUUID();
    names = (isOpened || wasCurrent) && counting ? [counting, name] : [name];
    // Fails when the window has closed meanwhile, and then nothing is saved. The context would otherwise have a name that
    // the window doesn't, so that the window would count as older when it comes back.
    await browser.sessions.setWindowValue(windowId, NAMES_KEY, names);
  }
  for (const window of savedWindows.values()) if (window.contextId === context.id) window.isCurrent = false;
  savedWindows.set(windowId, {contextId: context.id, isCurrent: true, name, names});
  for (const {id, tabId} of tabs) sourcesOf(context.id).set(id, tabId);
  if (!returningWindows.has(windowId)) noteWindowChange(windowId);
}

function sourcesOf(contextId) {
  if (!sourceTabs.has(contextId)) sourceTabs.set(contextId, new Map());
  return sourceTabs.get(contextId);
}

// Another tab takes the place of a tab, with its stable ID.
function replaceSource(id, tabId, newTabId) {
  for (const sources of sourceTabs.values()) if (sources.get(id) === tabId) sources.set(id, newTabId);
}

// Whether the context that the window belongs to has the tab's data from this very tab.
function isSource(windowId, id, tabId) {
  return id !== undefined && sourceTabs.get(savedWindows.get(windowId)?.contextId)?.get(id) === tabId;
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
    if (saved?.reopenedAt) node.reopenedAt = saved.reopenedAt;
    const marked = saved
      ? saved.autoSaved === true || (isEmptyTab(saved) && !isBlankTab(node))
      : !savedByUser.has(node.id);
    return marked ? {...node, autoSaved: true} : node;
  });
}

// The context with the tabs of its window, and with the saved tabs that aren't open there, except those that are saved
// in another context (`isElsewhere`) and droppable ones that the user closed (`isClosed`).
async function withLiveTabs(context, window, {isElsewhere, isClosed, savedByUser, savedTime, changed = {}}) {
  const {windowId, tabs: tree, groups} = window;
  const {isCurrent} = savedWindows.get(windowId);
  const sources = sourcesOf(context.id);
  const saved = new Map(context.tabs.map(node => [node.id, node]));
  for (const {id, tabId} of tree) if (!saved.has(id) || (isCurrent && !sources.has(id))) sources.set(id, tabId);
  const here = new Set(tree.map(node => node.id));
  const gone = new Set();
  for (const node of context.tabs) {
    if (here.has(node.id)) continue;
    if ((isDroppable(node) && (await isClosed(node.id))) || (await isElsewhere(node.id))) gone.add(node.id);
  }
  const live = storedTabs(
    tree,
    context.tabs.filter(node => here.has(node.id)),
  ).map(node => {
    const source = sources.get(node.id);
    if (source === node.tabId) return node;
    const known = {...saved.get(node.id), tabId: node.tabId};
    for (const field of changed[node.id] ?? []) known[field] = node[field];
    // While the tab is also open where its data come from, that one counts.
    return source === undefined ? withUserEdits(known, node, savedTime) : known;
  });
  const merged = isCurrent ? currentTree(context, windowId, live, gone) : olderTree(context, tree, live, gone);
  const tabs = markAutoSaved(withoutTabIds(merged), context.tabs, savedByUser);
  const known = isCurrent ? [...(context.groups ?? []), ...groups] : [...groups, ...(context.groups ?? [])];
  const kept = groupsOf(tabs, known);
  const {groups: _, ...rest} = context;
  return {...rest, ...(kept.length && {groups: kept}), savedAt: new Date().toISOString(), tabs};
}

// The context after a move, or a change by a tool, in its window, as it should be saved: only that change, next to what an
// auto-save would do. So saved tabs that aren't open stay, and an older window changes nothing else. `removed` holds the
// tabs ({id, tabId}) that left the window, `added` the stable IDs of those that came to it, and `changed` the changed
// fields by stable ID.
async function captureChange(context, windowId, {removed = [], added = [], changed} = {}) {
  if (!context.tabs.length || returningWindows.has(windowId)) return (await capture(context, windowId)).snapshot;
  if (savedWindows.get(windowId)?.contextId !== context.id) await compareWindow(windowId, context, isFirstSave);
  const {tree, live} = await liveContext(windowId);
  // A tab that the context has from another open tab with the same ID, in its current window, doesn't leave it.
  const sources = sourcesOf(context.id);
  const leaves = ({id, tabId}) => !sources.has(id) || sources.get(id) === tabId;
  const gone = new Set(removed.filter(leaves).map(node => node.id));
  const came = new Set(added);
  for (const {id, tabId} of tree) if (came.has(id)) sources.set(id, tabId);
  let snapshot;
  if (live.tabs.length) {
    snapshot = await withLiveTabs(
      context,
      {windowId, ...live},
      {
        isElsewhere: async id => gone.has(id),
        isClosed: async () => false,
        savedByUser: came,
        savedTime: Date.parse(context.savedAt) || 0,
        changed,
      },
    );
    snapshot.tabs = snapshot.tabs.map(({autoSaved, ...node}) =>
      autoSaved && !came.has(node.id) ? {...node, autoSaved} : node,
    );
  } else {
    const tabs = pruneTree(context.tabs, id => !gone.has(id));
    snapshot = {...context, tabs, savedAt: new Date().toISOString()};
  }
  if (savedWindows.get(windowId).isCurrent) await followWindow(windowId, context, tree);
  return snapshot;
}

// The tabs of a window that some are about to leave. In an older window, they get the name, note and folding that the
// context has for them. A tab that is also open where the context's data come from keeps its own.
async function withNewerFields(tabs, context, windowId) {
  if (savedWindows.get(windowId)?.contextId !== context.id) await compareWindow(windowId, context, isFirstSave);
  const sources = sourcesOf(context.id);
  if (savedWindows.get(windowId).isCurrent) return tabs;
  const saved = new Map(context.tabs.map(node => [node.id, node]));
  return tabs.map(node => {
    if (!saved.has(node.id) || sources.has(node.id)) return node;
    const {label, note, folded} = withUserEdits(saved.get(node.id), node, Date.parse(context.savedAt) || 0);
    return {...node, label: label ?? null, note: note ?? "", folded: folded === true};
  });
}

// The saved tab with what the user changed in this other tab of the same ID since the context was saved.
function withUserEdits(known, node, savedTime) {
  const next = {...known};
  for (const [field, time] of userEdits.get(node.tabId) ?? []) if (time >= savedTime) next[field] = node[field];
  return {...next, title: next.label || (known.label ? savedPageTitle(known) || known.url : known.title)};
}

// The current window's tabs in their order, with the saved ones that aren't open at their places.
function currentTree(context, windowId, live, gone) {
  const isNew = newWindows.get(windowId);
  const here = new Set(live.map(node => node.id));
  const merged = returnedTree(live, context.tabs, {
    gone,
    unopened: new Set(context.tabs.flatMap(({id}) => (here.has(id) ? [] : [id]))),
    settled: () => true,
    groupSettled: () => !isNew,
  });
  if (isNew) return merged;
  const activeId = (live.find(node => node.active) ?? live[0]).id;
  return merged.map(node => ({...node, active: node.id === activeId}));
}

// The saved tabs in their order, with the older window's own tabs next to the tabs they are beside there.
function olderTree(context, tree, live, gone) {
  const liveById = new Map(live.map(node => [node.id, node]));
  const saved = new Map(context.tabs.map(node => [node.id, node]));
  // The window can have the context's groups under other IDs.
  const groupIds = new Map();
  for (const {id, groupId} of tree) {
    const known = saved.get(id)?.groupId;
    if (groupId && known) groupIds.set(groupId, known);
  }
  const own = node => ({
    ...node,
    active: saved.get(node.id)?.active === true,
    ...(groupIds.has(node.groupId) && {groupId: groupIds.get(node.groupId)}),
  });
  const kept = context.tabs.map(node => (liveById.has(node.id) ? own(liveById.get(node.id)) : node));
  const added = live.filter(node => !saved.has(node.id)).map(own);
  const merged = restoredTree(
    {order: live, tabs: added, links: []},
    pruneTree(kept, id => !gone.has(id)),
  );
  const activeId = (merged.find(node => node.active) ?? merged[0]).id;
  const linked = merged.map(node => ({...node, active: node.id === activeId}));
  return [...linked.filter(node => node.pinned), ...linked.filter(node => !node.pinned)];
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

watchTabNodes((tabId, windowId, changed) => {
  for (const field of USER_FIELDS) {
    if (!changed.includes(field)) continue;
    if (!userEdits.has(tabId)) userEdits.set(tabId, new Map());
    userEdits.get(tabId).set(field, Date.now());
  }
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
    if (changes.url) {
      // A page can change its own address all the time, such as a map or a long article.
      const last = addressTimes.get(tabId);
      addressTimes.set(tabId, Date.now());
      if (tab.status === "complete" && Date.now() - last < AUTO_SAVE_BURST_MS) {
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
  const id = cachedTabNode(tabId)?.id;
  if (isSource(oldWindowId, id, tabId)) {
    if (!movedTabIds.has(oldWindowId)) movedTabIds.set(oldWindowId, new Set());
    movedTabIds.get(oldWindowId).add(id);
  }
  if (id) void noteClosedByUser(oldWindowId, id);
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
  earlierUses.delete(tabId);
  userEdits.delete(tabId);
  addressTimes.delete(tabId);
  const id = cachedTabNode(tabId)?.id;
  // The window whose context has the tab's data: its own, or the one that the user dragged it out of.
  const from = isSource(windowId, id, tabId)
    ? windowId
    : [...movedTabIds.keys()].find(other => movedTabIds.get(other).has(id) && isSource(other, id, tabId));
  for (const sources of sourceTabs.values()) if (sources.get(id) === tabId) sources.delete(id);
  if (id && !isWindowClosing) void noteClosedByUser(windowId, id);
  if (isWindowClosing) {
    closingWindows.add(windowId);
    changedWindows.delete(windowId);
    savedWindows.delete(windowId);
    closedInWindows.delete(windowId);
    return;
  }
  if (from === undefined) return;
  if (!closedInWindows.has(from)) closedInWindows.set(from, new Set());
  closedInWindows.get(from).add(id);
  if (droppableTabs.get(from)?.has(id)) noteWindowChange(from);
});
browser.windows.onRemoved.addListener(windowId => {
  closingWindows.delete(windowId);
  changedWindows.delete(windowId);
  newWindows.delete(windowId);
  closedInWindows.delete(windowId);
  userClosedTabs.delete(windowId);
  droppableTabs.delete(windowId);
  movedTabIds.delete(windowId);
  savedWindows.delete(windowId);
});
// Changes that a background that stopped did not save.
browser.windows.getAll({windowTypes: ["normal"]}).then(
  windows => {
    for (const {id, incognito} of windows) if (!incognito) noteWindowChange(id);
  },
  () => {},
);
