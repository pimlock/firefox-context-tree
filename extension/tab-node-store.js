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
//   (moveTabNode): only this extension writes the value, and Firefox cannot always read it during the move.
//
// Every accepted write is announced to the extension's pages as {tabNodeChanged: tabId}, so a page
// showing the tab (the sidebar) refreshes whichever page or client made the change.
//
// A tab without a usable stored stable ID keeps the ID first generated for it until a write
// stores an ID or the tab is forgotten, so reads that don't write still agree with each other.

const TAB_KEY = "node";
// tabId -> {version, windowId, value?}. "value" is present only when the entry is a cache hit.
const tabNodeCache = new Map();
// tabId -> stable ID generated for a tab whose session value has none of its own yet.
const assignedTabIds = new Map();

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
  let entry = tabNodeCache.get(tab.id);
  if (entry && Object.hasOwn(entry, "value")) return {...entry.value};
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
  delete entry.value;
  const version = ++entry.version;
  let failure;
  try {
    await browser.sessions.setTabValue(tabId, TAB_KEY, value);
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
}

// The cached metadata of a tab, without asking Firefox: a tab that is closing can no longer be read.
function cachedTabNode(tabId) {
  const entry = tabNodeCache.get(tabId);
  return entry && Object.hasOwn(entry, "value") ? {...entry.value} : undefined;
}

function forgetTabNode(tabId) {
  tabNodeCache.delete(tabId);
  assignedTabIds.delete(tabId);
}

// Firefox reports a tab moved to a new window as attached before it carries the tab's session value over, which
// happens once that window has painted. Until then it answers as if nothing were stored, and a tab read as new then
// would get a new ID and lose its name, note and parent.
function moveTabNode(tabId, {newWindowId}) {
  const entry = tabNodeCache.get(tabId);
  if (entry) entry.windowId = newWindowId;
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
