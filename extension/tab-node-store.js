"use strict";

// Owns each tab's session value: the metadata of its Tab node (stable ID, parent, folding,
// label, note, opening and last-use times). Every read and write of that value goes through
// this module, which keeps a cache keyed by native tab ID so a tree refresh does not ask
// Firefox for every tab again.
//
// Cache rules:
// - A read fills the cache only with a stored value, and only if no write or invalidation
//   for that tab happened while Firefox was answering.
// - A write updates the cache only after Firefox accepted it. A failed write drops the entry,
//   so the next read asks Firefox again.
// - Callers invalidate on tabs.onRemoved and windows.onRemoved. A tab that moves to another window keeps its entry
//   and has its value stored again (startTabNodeMove, finishTabNodeMove): only this extension writes the value, and
//   Firefox can lose it in the move.
//
// Every accepted write is announced to the extension's pages as {tabNodeChanged: tabId}, so a page
// showing the tab (the sidebar) refreshes whichever page or client made the change.
//
// A tab without a usable stored stable ID keeps the ID first generated for it until a write
// stores an ID or the tab is forgotten, so reads that don't write still agree with each other.

const TAB_KEY = "node";
// Second session value, of a tab that closes because a tab in another container takes its place: the ID that it gives to
// that tab.
const REPLACED_KEY = "replacedId";
const MOVE_POLL_MS = 50;
const MOVE_WAIT_MS = 10000;
// Requests wait for a new tab that moves at once, so not for long.
const NEW_TAB_MOVE_WAIT_MS = 2000;
// tabId -> {version, windowId, value?}. "value" is present only when the entry is a cache hit.
const tabNodeCache = new Map();
// tabId -> stable ID generated for a tab whose session value has none of its own yet.
const assignedTabIds = new Map();
// tabId -> promise of a new tab's value. Everyone who reads the tab meanwhile gets the same answer.
const firstReads = new Map();
// Firefox reports a copy of a tab a few milliseconds before it gives it the other tab's value. In measurements, the
// second question found the value nearly always, and the eleventh at the latest.
const COPY_READS = 20;
// IDs of new tabs that can be copies whose value Firefox has not given them yet. It does so once the copied tab's page has
// answered, which can take seconds, and replaces what is stored by then. So what is written for such a tab stays in the
// cache only, until settleNewTab knows.
const undecidedTabs = new Set();
// Those that waited too long. What is written for them is stored too, and Firefox can still replace it with its value.
const overdueTabs = new Set();
// Native ID of a copy that has got its own ID -> native ID of the tab it is a copy of, until the copy's turn comes.
const copySources = new Map();
// tabId -> {oldWindowId, since} of its latest move to another window, until its value is stored again.
const movedTabs = new Map();
let storingMovedTabs = false;
// Called as (tabId, windowId, changed) after a write that changed what a context saves of the tab. The window can be
// unknown. `changed` names the changed fields, and is empty when the tab's earlier value is unknown.
const tabNodeWatchers = [];

function watchTabNodes(watcher) {
  tabNodeWatchers.push(watcher);
}

function tabMetadata({id, parentId, folded, label, openedAt, lastUsedAt, note}) {
  return {
    id,
    parentId,
    folded,
    label: label ?? null,
    openedAt: openedAt ?? null,
    lastUsedAt: lastUsedAt ?? null,
    note: note ?? "",
  };
}

// Returns the stored metadata of a native tab ({id, windowId}), or undefined if none is stored.
async function readTabNode(tab) {
  const entry = tabNodeCache.get(tab.id);
  if (entry && Object.hasOwn(entry, "value")) return {...entry.value};
  if (firstReads.has(tab.id)) {
    await firstReads.get(tab.id);
    const value = cachedTabNode(tab.id);
    if (value) return value;
  }
  return undecidedTabs.has(tab.id) ? undefined : askTabNode(tab);
}

async function askTabNode(tab) {
  let entry = tabNodeCache.get(tab.id);
  if (!entry) {
    entry = {version: 0, windowId: tab.windowId};
    tabNodeCache.set(tab.id, entry);
  }
  const version = entry.version;
  const value = await browser.sessions.getTabValue(tab.id, TAB_KEY);
  if (value && typeof value === "object" && tabNodeCache.get(tab.id) === entry && entry.version === version) {
    entry.value = {...value};
    entry.windowId = tab.windowId;
  }
  return value;
}

// Starts to read a tab that just opened, so that a copy is known as one before anything stores a value of its own for it,
// and before it moves: Firefox answers as if a moving tab had no value.
function readNewTabNode(tab, openedBefore = id => id < tab.id) {
  const isMaybeCopy = tab.url === "about:blank" && tab.openerTabId === undefined && tab.status === "loading";
  if (isMaybeCopy) undecidedTabs.add(tab.id);
  const openedAt = Date.now();
  const beside = isMaybeCopy ? idsBeside(tab) : undefined;
  const ask = async () => {
    for (let asked = 0; asked < (isMaybeCopy ? COPY_READS : 1); asked++) if (await askTabNode(tab)) return;
    if (!isMaybeCopy) return;
    // Firefox reports the start of a move before it answers this.
    await browser.tabs.get(tab.id);
    if (!movedTabs.has(tab.id)) return;
    for (let waited = 0; movedTabs.has(tab.id) && waited < NEW_TAB_MOVE_WAIT_MS; waited += MOVE_POLL_MS) {
      await new Promise(resolve => setTimeout(resolve, MOVE_POLL_MS));
    }
    await askTabNode(tab);
  };
  const read = (async () => {
    await ask().catch(() => {});
    // A write has been before it otherwise, and settleNewTab brings the two together.
    if (!isFirefoxValue(tab.id)) return;
    undecidedTabs.delete(tab.id);
    // A copy gets its own ID at once. By the time its turn in the queue comes, the other tab can have moved, closed or
    // come back, and the copy can have been copied.
    const source = isMaybeCopy ? sameNodeBeside(tab.id, beside, openedBefore) : undefined;
    if (source === undefined) return;
    copySources.set(tab.id, source);
    await writeTabNode(tab.id, copiedNode(cachedTabNode(tab.id), openedAt));
  })()
    .catch(() => {})
    .finally(() => firstReads.delete(tab.id));
  firstReads.set(tab.id, read);
}

// The other tabs in the window of a tab that opens: native ID -> stable ID, as far as the cache knows.
function idsBeside(tab) {
  const others = [...tabNodeCache].filter(([id, {windowId}]) => id !== tab.id && windowId === tab.windowId);
  return new Map(others.map(([id, {value}]) => [id, value?.id]));
}

// The older tab that has the same stable ID and was `beside` the tab when that opened. It can have moved or closed before
// Firefox answered. A tab of a window that came back can have the ID of one in another window, and is no copy of it.
function sameNodeBeside(tabId, beside, openedBefore) {
  const {id: own} = cachedTabNode(tabId);
  if (!own) return;
  for (const [other, id] of beside) {
    if (id !== own && cachedTabNode(other)?.id !== own) continue;
    // A copy whose turn has not come opened just now too, but its ID is its own.
    if (openedBefore(other) || copySources.has(other)) return other;
  }
}

// Whether the cached value is the one that Firefox gave, with no write since the tab opened.
function isFirefoxValue(tabId) {
  const entry = tabNodeCache.get(tabId);
  return entry?.version === 0 && Object.hasOwn(entry, "value");
}

function readTabNodes(tabs) {
  return Promise.all(tabs.map(readTabNode));
}

// Returns the generated stable ID of a tab that has no stored one, unless another tab already uses it.
function assignedTabId(tabId, taken) {
  let id = assignedTabIds.get(tabId);
  if (!id || taken.has(id)) {
    id = crypto.randomUUID();
    assignedTabIds.set(tabId, id);
  }
  return id;
}

// Stores tabMetadata(fields) as the tab's session value. Throws, and forgets the tab, if Firefox rejects it.
async function writeTabNode(tabId, fields) {
  const value = tabMetadata(fields);
  let entry = tabNodeCache.get(tabId);
  if (!entry) {
    entry = {version: 0};
    tabNodeCache.set(tabId, entry);
  }
  const previous = entry.value;
  delete entry.value;
  const version = ++entry.version;
  let failure;
  try {
    if (!undecidedTabs.has(tabId)) await browser.sessions.setTabValue(tabId, TAB_KEY, value);
  } catch (error) {
    failure = error;
  }
  const latest = tabNodeCache.get(tabId) === entry && entry.version === version;
  entry.version++;
  if (failure) {
    delete entry.value;
    throw failure;
  }
  if (assignedTabIds.get(tabId) === value.id) assignedTabIds.delete(tabId);
  if (latest) entry.value = {...value};
  browser.runtime.sendMessage({tabNodeChanged: tabId}).catch(() => {});
  const changed = ["id", "parentId", "folded", "label", "note"].filter(key => previous && previous[key] !== value[key]);
  if (previous && !changed.length) return;
  for (const watcher of tabNodeWatchers) watcher(tabId, entry.windowId, changed);
}

function readReplacedId(tabId) {
  return browser.sessions.getTabValue(tabId, REPLACED_KEY);
}

async function writeReplacedId(tabId, id) {
  if (id) await browser.sessions.setTabValue(tabId, REPLACED_KEY, id);
  else await browser.sessions.removeTabValue(tabId, REPLACED_KEY);
}

// What Firefox has for the tab now, past the cache.
function askStoredNode(tabId) {
  return browser.sessions.getTabValue(tabId, TAB_KEY);
}

// Replaces what Firefox has for an undecided tab, and leaves the cache alone, which a change in the queue may be reading.
function replaceStoredNode(tabId, fields) {
  return browser.sessions.setTabValue(tabId, TAB_KEY, tabMetadata(fields));
}

// The metadata of a copy that Firefox made of a tab, which starts with the tab's own. It opened now, and nobody has seen
// it or folded its branch.
function copiedNode(node, openedAt) {
  return {...node, id: crypto.randomUUID(), folded: false, openedAt, lastUsedAt: null};
}

function isStoredElsewhere(tabId, id) {
  for (const [other, {value}] of tabNodeCache) if (other !== tabId && value?.id === id) return true;
  return false;
}

// The cached metadata of a tab, without asking Firefox: a tab that is closing can no longer be read.
function cachedTabNode(tabId) {
  const entry = tabNodeCache.get(tabId);
  return entry && Object.hasOwn(entry, "value") ? {...entry.value} : undefined;
}

// The native ID of the open tab with this stable ID, as far as the cache knows.
function cachedTabWithId(id) {
  for (const [tabId, {value}] of tabNodeCache) if (value && value.id === id) return tabId;
}

function forgetTabNode(tabId) {
  undecidedTabs.delete(tabId);
  overdueTabs.delete(tabId);
  copySources.delete(tabId);
  tabNodeCache.delete(tabId);
  assignedTabIds.delete(tabId);
  movedTabs.delete(tabId);
}

// Firefox does not keep a tab's session value safe while the tab moves to another window. A loaded tab in a new window
// is reported as attached before Firefox carries the value over, once that window has painted, and the old value then
// replaces what was written meanwhile. An unloaded tab loses its value for good, at that same moment or, in a window
// that was already open, at once. So the cached value is kept, and stored again when the move is over.
function startTabNodeMove(tabId, oldWindowId) {
  movedTabs.set(tabId, {oldWindowId, since: Date.now()});
}

async function finishTabNodeMove(tabId, newWindowId) {
  const entry = tabNodeCache.get(tabId);
  if (entry) entry.windowId = newWindowId;
  if (storingMovedTabs) return;
  storingMovedTabs = true;
  try {
    while (movedTabs.size) {
      const over = await finishedMoves();
      for (const id of over) movedTabs.delete(id);
      for (const id of over) if (undecidedTabs.has(id) || overdueTabs.has(id)) void askNewTabValue(id).catch(() => {});
      // In the queue no other write is under way, so the cache has the newest value.
      if (over.length) await serialize(() => Promise.all(over.map(storeCachedTabNode)));
      else await new Promise(resolve => setTimeout(resolve, MOVE_POLL_MS));
    }
  } finally {
    storingMovedTabs = false;
  }
}

// The tabs whose move is over: until then, Firefox lists a tab in the window it leaves too.
async function finishedMoves() {
  const moves = [...movedTabs];
  const windowIds = [...new Set(moves.map(([, move]) => move.oldWindowId))];
  const listed = new Map(
    await Promise.all(
      windowIds.map(async windowId => {
        const tabs = await browser.tabs.query({windowId}).catch(() => []);
        return [windowId, new Set(tabs.map(tab => tab.id))];
      }),
    ),
  );
  return moves
    .filter(
      ([tabId, move]) =>
        // A tab that has moved again meanwhile waits for that move.
        movedTabs.get(tabId) === move &&
        (!listed.get(move.oldWindowId).has(tabId) || Date.now() - move.since > MOVE_WAIT_MS),
    )
    .map(([tabId]) => tabId);
}

// The tab can be closed already, or be moving again, which stores the value later.
async function storeCachedTabNode(tabId) {
  if (isUndecided(tabId)) await settleNewTab(tabId);
  if (undecidedTabs.has(tabId)) return;
  const value = cachedTabNode(tabId);
  if (value) await browser.sessions.setTabValue(tabId, TAB_KEY, value).catch(() => {});
}

function forgetWindowTabNodes(windowId) {
  for (const [tabId, entry] of tabNodeCache) {
    if (entry.windowId === windowId) tabNodeCache.delete(tabId);
  }
}

// Fills the cache from every open non-private tab's session value. Run once at background start.
async function loadTabNodes() {
  const tabs = await browser.tabs.query({});
  await readTabNodes(tabs.filter(tab => !tab.incognito));
}
