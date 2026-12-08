"use strict";

const WINDOW_KEY = "context";
const DATA_KEY = "contexts.v1";
const COMMAND_USAGE_KEY = "paletteCommandUsage.v1";
const CONTEXT_USAGE_KEY = "contextUsage.v1";
const HOST = "context_tree";
const CLOSED_TAB_LIMIT = 50;
let pending = Promise.resolve();
let nativePort;
let nativeConnection;
let bridgeConnected = false;
const openingTimes = new Map();
// Native IDs of removed tabs. Firefox fires tabs.onRemoved when a tab starts closing, but
// tabs.query can still list it until the close finishes, while its session value is already
// gone ("Invalid tab ID"). Native tab IDs are not reused within a session.
const removedTabIds = new Set();
const paletteRequests = new Map();

function serialize(action) {
  const work = pending.then(action);
  pending = work.catch(() => {});
  return work;
}

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

async function contexts() {
  const values = await browser.storage.local.get(DATA_KEY);
  return values[DATA_KEY] ?? {};
}

async function save(items, context) {
  await browser.storage.local.set({[DATA_KEY]: {...items, [context.id]: context}});
}

async function usageFor(key) {
  return (await browser.storage.local.get(key))[key] ?? {};
}

async function rememberContextUse(contextId, time) {
  if (!contextId) return;
  const usage = await usageFor(CONTEXT_USAGE_KEY);
  if (time > (usage[contextId] ?? 0)) {
    await browser.storage.local.set({[CONTEXT_USAGE_KEY]: {...usage, [contextId]: time}});
  }
}

async function rememberPaletteCommand(id) {
  invariant(typeof id === "string" && /^[a-z-]{1,32}$/.test(id), "Invalid command ID.");
  const usage = await usageFor(COMMAND_USAGE_KEY);
  const usageEntry = {count: (usage[id]?.count ?? 0) + 1, lastUsedAt: Date.now()};
  await browser.storage.local.set({[COMMAND_USAGE_KEY]: {...usage, [id]: usageEntry}});
  if (id === "search-tabs") await recordAnalytics("search-tabs");
  return usageEntry;
}

async function openWindows() {
  const [windows, items] = await Promise.all([browser.windows.getAll({windowTypes: ["normal"]}), contexts()]);
  return Promise.all(windows.filter(win => !win.incognito).map(async win => {
    const id = await browser.sessions.getWindowValue(win.id, WINDOW_KEY);
    return {id: win.id, focused: win.focused, contextId: id && Object.hasOwn(items, id) ? id : null};
  }));
}

// A tab can close between tabs.query and reading or writing its session value, and a closing
// tab can stay in tabs.query results for a moment. Skip that tab and retry with a fresh list.
async function windowTree(windowId, appearance = false, persist = true) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await readWindowTree(windowId, appearance, persist);
    } catch (error) {
      const match = /^Invalid tab ID: (\d+)/.exec(error?.message ?? "");
      if (attempt >= 3 || !match) throw error;
      removedTabIds.add(Number(match[1]));
    }
  }
}

async function readWindowTree(windowId, appearance, persist) {
  const win = await browser.windows.get(windowId);
  invariant(!win.incognito, "Private windows are unavailable.");
  const tabs = (await browser.tabs.query({windowId})).filter(tab => !removedTabIds.has(tab.id));
  const stored = await readTabNodes(tabs);
  const allIds = new Set();
  const nodes = tabs.map((tab, index) => {
    const value = stored[index];
    const id = value?.id && !allIds.has(value.id) ? value.id : crypto.randomUUID();
    allIds.add(id);
    return tabMetadata({
      id,
      parentId: value?.parentId ?? null,
      folded: value?.folded ?? false,
      label: value?.label,
      note: value?.note,
      openedAt: Object.hasOwn(value ?? {}, "openedAt") ? value.openedAt : openingTimes.get(tab.id),
      lastUsedAt: Object.hasOwn(value ?? {}, "lastUsedAt") ? value.lastUsedAt :
        tab.active || !openingTimes.has(tab.id) ? tab.lastAccessed : null,
    });
  });
  const byNativeId = new Map(tabs.map((tab, i) => [tab.id, nodes[i]]));
  const byId = new Map(nodes.map(node => [node.id, node]));
  function wouldCycle(id, parentId) {
    const seen = new Set([id]);
    for (let current = parentId; current; current = byId.get(current)?.parentId) {
      if (seen.has(current)) return true;
      seen.add(current);
    }
    return false;
  }
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    const node = nodes[i];
    if (!stored[i]) node.parentId = byNativeId.get(tab.openerTabId)?.id ?? null;
    if (!byId.has(node.parentId) || wouldCycle(node.id, node.parentId)) node.parentId = null;
    const previous = stored[i];
    if (persist && (previous?.id !== node.id || previous.parentId !== node.parentId ||
        previous.folded !== node.folded || previous.openedAt !== node.openedAt ||
        previous.lastUsedAt !== node.lastUsedAt || previous.note !== node.note)) {
      await writeTabNode(tab.id, node);
    }
  }
  return tabs.map((tab, index) => ({
    ...nodes[index],
    tabId: tab.id,
    title: nodes[index].label || tab.title || tab.url || "New tab",
    url: tab.url,
    pinned: tab.pinned,
    ...(appearance && {
      favIconUrl: tab.favIconUrl ?? null,
      discarded: tab.discarded,
      group: tab.url?.startsWith(groupUrl() + "#") ?? false,
    }),
    active: tab.active,
    cookieStoreId: tab.cookieStoreId,
  }));
}

function groupUrl() {
  return browser.runtime.getURL("group.html");
}

function canReopen(url) {
  if (typeof url !== "string") return false;
  if (url === "about:blank" || url === "about:newtab") return true;
  try {
    const {protocol, hostname} = new URL(url);
    return !!hostname && ["http:", "https:", "moz-extension:"].includes(protocol);
  } catch {
    return false;
  }
}

function contextById(items, id) {
  invariant(Object.hasOwn(items, id), "Context not found.");
  return items[id];
}

// Reads a context's tab tree from wherever it lives: an open context from its bound window,
// a parked context from its saved tabs. Without a context ID, reads the given window, named or not.
// Returns {items, context, windowId, tabs}; windowId is null exactly when the context is parked.
// persist = false reads the window without writing repaired tab metadata.
async function contextTabTree({contextId, windowId}, persist = true) {
  if (!contextId) {
    invariant(Number.isInteger(windowId), "Expected a context ID or a window ID.");
    return {items: null, context: null, windowId, tabs: await windowTree(windowId, false, persist)};
  }
  const items = await contexts();
  const context = contextById(items, contextId);
  const live = (await openWindows()).find(win => win.contextId === context.id);
  return {items, context, windowId: live?.id ?? null,
    tabs: live ? await windowTree(live.id, false, persist) : context.tabs};
}

function ensureReopenable(tree) {
  const unsupported = tree.filter(tab => !canReopen(tab.url));
  if (unsupported.length) {
    const names = unsupported.slice(0, 3).map(tab => `"${tab.title}"`);
    if (unsupported.length > names.length) names.push(`and ${unsupported.length - names.length} more`);
    throw new Error(`Move or close ${names.join(", ")} before saving. Firefox cannot reopen these pages from Context Tree.`);
  }
}

function saveWarning(skipped, saved) {
  if (!skipped.length) return "";
  if (!saved) return "No tabs to save. Firefox cannot reopen any page in this window. The tabs stay open.";
  const names = skipped.slice(0, 3).map(tab => `“${tab.title}”`).join(", ");
  const more = skipped.length > 3 ? ` and ${skipped.length - 3} more` : "";
  return `Firefox cannot reopen ${names}${more}. These tabs stay open and are skipped when saving.`;
}

async function capture(context, windowId, skipUnsupported = false) {
  const tree = await windowTree(windowId);
  if (!skipUnsupported) ensureReopenable(tree);
  const skipped = tree.filter(tab => !canReopen(tab.url));
  const excluded = new Set(skipped.map(tab => tab.id));
  const keptIds = tree.filter(tab => !excluded.has(tab.id)).map(tab => tab.id);
  const {transferred: kept, remaining} = skipped.length
    ? partitionTree(tree, keptIds, false)
    : {transferred: tree, remaining: []};
  const activeIndex = tree.findIndex(tab => tab.active);
  const selected = tree.slice(Math.max(0, activeIndex)).find(tab => !excluded.has(tab.id)) ??
    tree.slice(0, activeIndex).findLast(tab => !excluded.has(tab.id));
  const snapshot = kept.length ? {
    ...context,
    savedAt: new Date().toISOString(),
    tabs: kept.map(({tabId, ...node}) => ({...node, active: node.id === selected.id})),
  } : null;
  return {
    snapshot, browserTabs: tree, skipped: remaining,
    summary: {saved: !!snapshot, tabs: kept.length, skipped: skipped.map(({id, title}) => ({id, title})),
      warning: saveWarning(skipped, kept.length)},
  };
}

async function closeCapturedWindow(windowId, original, skipped = [], bound = true) {
  const current = await browser.tabs.query({windowId});
  const same = current.length === original.length && current.every((tab, i) =>
    tab.id === original[i].tabId && tab.url === original[i].url &&
    tab.pinned === original[i].pinned && tab.active === original[i].active &&
    tab.cookieStoreId === original[i].cookieStoreId);
  invariant(same, "Tabs changed while saving. Both windows are still available. Try again.");
  if (!skipped.length) {
    await browser.windows.remove(windowId);
    return;
  }

  const keep = new Set(skipped.map(tab => tab.tabId));
  await browser.tabs.remove(original.filter(tab => !keep.has(tab.tabId)).map(tab => tab.tabId));
  const remaining = await browser.tabs.query({windowId});
  invariant(remaining.every(tab => keep.has(tab.id)), "Context saved, but some tabs stayed open. Check the source window.");
  const originalParents = new Map(original.map(tab => [tab.id, tab.parentId]));
  const openIds = new Set(remaining.map(tab => tab.id));
  await applyTreeLinks(skipped.filter(tab => openIds.has(tab.tabId) && originalParents.get(tab.id) !== tab.parentId));
  if (bound) await browser.sessions.removeWindowValue(windowId, WINDOW_KEY);
}

function boundWindow(windows, windowId) {
  const window = windows.find(win => win.id === windowId);
  invariant(window?.contextId, "Name this window before saving or switching it.");
  return window;
}

async function createContextTab(node, windowId, index) {
  const options = {
    windowId,
    index,
    active: false,
    pinned: node.pinned,
  };
  if (node.url !== "about:newtab") options.url = node.url;
  if (!node.active && !node.pinned && /^https?:/.test(node.url)) {
    options.discarded = true;
    options.title = node.title;
  }
  if (node.cookieStoreId) options.cookieStoreId = node.cookieStoreId;
  const tab = await browser.tabs.create(options);
  try {
    await writeTabNode(tab.id, node);
    return tab;
  } catch (error) {
    await browser.tabs.remove(tab.id).catch(() => {});
    throw error;
  }
}

async function openContext(context, windows, focus = true) {
  const existing = context.id && windows.find(win => win.contextId === context.id);
  if (existing) {
    if (focus) await browser.windows.update(existing.id, {focused: true});
    return existing.id;
  }

  for (const tab of context.tabs) {
    invariant(canReopen(tab.url), "The saved context contains an unsupported page.");
  }

  const created = await browser.windows.create({url: "about:blank", focused: focus});
  try {
    const [placeholder] = await browser.tabs.query({windowId: created.id});
    let selected;
    for (const [index, node] of context.tabs.entries()) {
      const tab = await createContextTab(node, created.id, index + 1);
      if (node.active) selected = tab.id;
    }
    if (selected !== undefined) await browser.tabs.update(selected, {active: true});
    await browser.tabs.remove(placeholder.id);
    if (context.id) await browser.sessions.setWindowValue(created.id, WINDOW_KEY, context.id);
    return created.id;
  } catch (error) {
    await browser.windows.remove(created.id).catch(() => {});
    throw error;
  }
}

function namedContext(items, window, input) {
  const name = typeof input === "string" ? input.trim() : "";
  invariant(name && name.length <= 80, "Use a name between 1 and 80 characters.");
  invariant(!Object.values(items).some(item => item.id !== window.contextId &&
    item.name.toLowerCase() === name.toLowerCase()), "That context name is already in use.");
  return {...items[window.contextId], id: window.contextId ?? crypto.randomUUID(), name};
}

async function park(context, window, items) {
  const {snapshot, browserTabs, skipped, summary} = await capture(context, window.id, true);
  if (!snapshot) return {id: window.contextId, ...summary};
  await save(items, snapshot);
  if (skipped.length) {
    await closeCapturedWindow(window.id, browserTabs, skipped, !!window.contextId);
  } else {
    if (window.contextId !== context.id) {
      await browser.sessions.setWindowValue(window.id, WINDOW_KEY, context.id);
    }
    if ((await openWindows()).length === 1) {
      await browser.windows.create({url: "about:blank"});
    }
    await closeCapturedWindow(window.id, browserTabs);
  }
  return {id: snapshot.id, ...summary};
}

async function modifyTab(params, changes) {
  const tree = await windowTree(params.windowId);
  const node = tree.find(tab => tab.id === params.tabId);
  invariant(node, "Tab no longer exists.");
  await writeTabNode(node.tabId, {...node, ...changes(tree, node)});
}

async function liveTabTargets(windowId, tabIds) {
  invariant(Array.isArray(tabIds) && tabIds.length && tabIds.every(id => typeof id === "string"),
    "Expected a list of tab IDs.");
  const byId = new Map((await windowTree(windowId)).map(tab => [tab.id, tab]));
  const targets = [...new Set(tabIds)].map(id => byId.get(id));
  invariant(targets.every(Boolean), "A selected tab no longer exists in this window.");
  return targets;
}

async function duplicateTabs({windowId, tabIds}) {
  const targets = await liveTabTargets(windowId, tabIds);
  for (const [index, source] of targets.entries()) {
    const copy = await browser.tabs.duplicate(source.tabId, {active: index === targets.length - 1});
    try {
      await writeTabNode(copy.id, {
        ...source, id: crypto.randomUUID(), folded: false, lastUsedAt: null,
        openedAt: openingTimes.get(copy.id) ?? Date.now(),
      });
    } catch (error) {
      await browser.tabs.remove(copy.id).catch(() => {});
      throw error;
    }
  }
  return {duplicated: targets.length};
}

async function placeTab({windowId, tabId, targetId, position}) {
  invariant(["before", "after", "inside"].includes(position), "Invalid tab placement.");
  const tree = await windowTree(windowId);
  const byId = new Map(tree.map(tab => [tab.id, tab]));
  const node = byId.get(tabId);
  const target = byId.get(targetId);
  invariant(node && target, "A tab is no longer in this window.");
  validateParent(byId, tabId, targetId);
  const parentId = position === "inside" ? targetId : target.parentId;

  if (position !== "inside") {
    const from = tree.indexOf(node);
    const anchor = tree.indexOf(target);
    const index = anchor + Number(position === "after") - Number(from < anchor);
    if (index !== from) await moveNativeTab(node, windowId, index);
  }
  if (node.parentId !== parentId) {
    await writeTabNode(node.tabId, {...node, parentId});
  }
  if (position === "inside" && target.folded) {
    await writeTabNode(target.tabId, {...target, folded: false});
  }
  return {};
}

async function closeTabs(params) {
  invariant(Array.isArray(params.tabIds) && params.tabIds.every(id => typeof id === "string"),
    "Expected a list of tab IDs.");
  const ids = new Set(params.tabIds);
  const {items, context, windowId: liveId, tabs: tree} = await contextTabTree(params);
  const parked = liveId === null;
  const branchRoots = params.includeDescendants === true ? new Set(ids) :
    new Set(tree.filter(tab => params.includeFoldedBranches === true && tab.folded && ids.has(tab.id))
      .map(tab => tab.id));
  const descendants = descendantIds(tree, branchRoots);
  for (const id of descendants) ids.add(id);
  const targets = tree.filter(tab => ids.has(tab.id));
  if (!targets.length) return {closed: 0};

  if (parked) {
    const {remaining} = partitionTree(tree, [...ids], false);
    const activeId = remaining.find(tab => tab.active)?.id ?? remaining[0]?.id;
    await save(items, {...context, tabs: remaining.map(tab => ({...tab, active: tab.id === activeId})),
      savedAt: new Date().toISOString()});
    return {closed: targets.length};
  }

  const branchTabs = targets.filter(tab => branchRoots.has(tab.id) || descendants.has(tab.id));
  const canUndo = descendants.size && branchTabs.every(tab => canReopen(tab.url));
  const contextId = canUndo && (await browser.sessions.getWindowValue(liveId, WINDOW_KEY));

  await browser.tabs.remove(targets.map(tab => tab.tabId));
  const live = await browser.windows.get(liveId).catch(() => null);
  const remaining = new Set(live ? (await browser.tabs.query({windowId: liveId})).map(tab => tab.id) : []);
  const closed = new Set(targets.filter(tab => !remaining.has(tab.tabId)).map(tab => tab.id));
  if (canUndo) {
    const tabs = branchTabs.filter(tab => closed.has(tab.id));
    if (tabs.length) await saveBranchUndo(liveId, contextId, tree, tabs, closed);
  }
  const parents = new Map(tree.map(tab => [tab.id, tab.parentId]));
  for (const tab of pruneTree(tree, id => !closed.has(id))) {
    if (!remaining.has(tab.tabId) || !closed.has(parents.get(tab.id))) continue;
    await writeTabNode(tab.tabId, tab);
  }
  if (context && !remaining.size) {
    await save(await contexts(), {...context, tabs: [], savedAt: new Date().toISOString()});
  }
  return {closed: closed.size};
}

async function unloadTabs({windowId, tabIds}) {
  invariant(Array.isArray(tabIds) && tabIds.every(id => typeof id === "string"), "Expected a list of tab IDs.");
  const selection = new Set(tabIds);
  const tree = await windowTree(windowId, true);
  const targets = tree.filter(tab => selection.has(tab.id) && !tab.active && !tab.discarded);
  if (!targets.length) return {unloaded: 0, skipped: selection.size};

  await browser.tabs.discard(targets.map(tab => tab.tabId));
  const discarded = new Set((await browser.tabs.query({windowId, discarded: true})).map(tab => tab.id));
  const unloaded = targets.filter(tab => discarded.has(tab.tabId)).length;
  return {unloaded, skipped: selection.size - unloaded};
}

async function paletteTabs(windowId, all, recent, includeNotes, includeUnnamed = false) {
  const windows = await openWindows();
  const current = windows.find(win => win.id === windowId);
  invariant(current, "Window not found.");
  const items = await contexts();
  const sources = all
    ? [
      ...windows.filter(win => includeUnnamed || win.contextId || win === current),
      ...Object.values(items).filter(context => !windows.some(win => win.contextId === context.id))
        .map(context => ({contextId: context.id, id: null})),
    ]
    : [current];
  const groups = await Promise.all(sources.map(async ({id, contextId}) => {
    const context = items[contextId];
    const tabs = id === null ? context.tabs : await windowTree(id, true);
    return tabs.map(({id: tabId, parentId, title, url, active, pinned, favIconUrl, lastUsedAt, note, openedAt, discarded}) => ({
      tabId, parentId: parentId ?? null, title, url, active, pinned: pinned === true, favIconUrl: favIconUrl ?? null,
      lastUsedAt, openedAt,
      discarded: id !== null && discarded,
      windowId: id, contextId, contextName: context?.name ?? (id === windowId ? "Current window" : "Unnamed window"),
      ...(includeNotes ? {note: note ?? ""} : {}),
    }));
  }));
  const tabs = groups.flat();
  if (!recent) return tabs;
  return tabs.filter(tab => tab.lastUsedAt > 0).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

async function recentlyClosedTabs() {
  const sessions = await browser.sessions.getRecentlyClosed({});
  return sessions
    .filter(({tab}) => tab?.sessionId && !tab.incognito)
    .sort((a, b) => b.lastModified - a.lastModified)
    .slice(0, CLOSED_TAB_LIMIT)
    .map(({lastModified, tab: {sessionId, title, url}}) => ({
      sessionId, title: title || url || "Untitled tab", url: url ?? null, closedAt: lastModified,
    }));
}

async function restoreClosedTab(sessionId) {
  invariant(typeof sessionId === "string" && sessionId, "Specify a closed tab session ID.");
  const sessions = await browser.sessions.getRecentlyClosed({});
  const matches = sessions.filter(({tab, window}) => tab?.sessionId === sessionId || window?.sessionId === sessionId);
  invariant(matches.length === 1 && matches[0].tab && !matches[0].tab.incognito,
    "This tab is no longer available to restore. Refresh the closed tabs list.");
  const {tab} = await browser.sessions.restore(sessionId);
  await browser.windows.update(tab.windowId, {focused: true});
  return {windowId: tab.windowId};
}

async function revealTab({windowId, contextId, tabId}) {
  const windows = await openWindows();
  const context = contextId ? contextById(await contexts(), contextId) : null;
  const existing = windows.find(win => context ? win.contextId === contextId : win.id === windowId);
  if (!existing) {
    invariant(context?.tabs.some(tab => tab.id === tabId), "Tab no longer exists.");
  }
  const id = existing?.id ?? await openContext(context, windows, false);
  const tab = (await windowTree(id)).find(item => item.id === tabId);
  invariant(tab, "Tab no longer exists.");
  await browser.tabs.update(tab.tabId, {active: true});
  await browser.windows.update(id, {focused: true});
  return {windowId: id};
}

async function tabNote({windowId, contextId, tabId, note}, writing) {
  if (writing) {
    invariant(typeof note === "string" && note.length <= 10000, "Use a note of at most 10,000 characters.");
  }
  const {items, context, windowId: liveId, tabs} = await contextTabTree({contextId, windowId});
  const tab = tabs.find(node => node.id === tabId);
  invariant(tab, "Tab no longer exists.");
  if (!writing) return {note: tab.note ?? ""};
  if (liveId === null) {
    await save(items, {...context, tabs: tabs.map(node => node === tab ? {...node, note} : node)});
  } else {
    await writeTabNode(tab.tabId, {...tab, note});
  }
  return {note};
}

async function dispatch({v, method, params = {}} = {}) {
  invariant(v === 1, "Expected API version 1.");
  switch (method) {
    case "palette.usage":
      return await usageFor(COMMAND_USAGE_KEY);
    case "palette.command-used":
      return await rememberPaletteCommand(params.commandId);
    case "palette.tabs":
      return await paletteTabs(params.windowId, params.all === true || params.recent === true,
        params.recent === true, params.includeNotes === true, params.includeUnnamed === true);
    case "tab.note.get":
    case "tab.note.set":
      invariant(params.contextId || Number.isInteger(params.windowId), "Specify a context or window.");
      return await tabNote(params, method === "tab.note.set");
    case "tab.closed.list":
      return await recentlyClosedTabs();
    case "tab.closed.restore":
      return await restoreClosedTab(params.sessionId);
    case "branch.undo":
      return await undoClosedBranch();
    case "tab.reveal":
      return await revealTab(params);
    case "tree.get":
      return await windowTree(params.windowId, params.appearance === true);
    case "context.get": {
      return contextById(await contexts(), params.contextId);
    }
    case "window.list":
      return await openWindows();
    case "context.list": {
      const [windows, items, usage] = await Promise.all([
        openWindows(), contexts(), usageFor(CONTEXT_USAGE_KEY),
      ]);
      return Object.values(items).map(({tabs, ...context}) => ({
        ...context,
        tabs: tabs.length,
        windowId: windows.find(win => win.contextId === context.id)?.id ?? null,
        lastUsedAt: usage[context.id] ?? tabs.reduce((latest, tab) => Math.max(latest, tab.lastUsedAt ?? 0), 0),
      }));
    }
    case "context.rename": {
      const items = await contexts();
      const context = contextById(items, params.contextId);
      const {name} = namedContext(items, {contextId: context.id}, params.name);
      await save(items, {...context, name});
      return {id: context.id, name};
    }
    case "context.import":
      return await importContext(params);
    case "context.delete": {
      const [items, windows, usage] = await Promise.all([contexts(), openWindows(), usageFor(CONTEXT_USAGE_KEY)]);
      const context = contextById(items, params.contextId);
      invariant(!windows.some(win => win.contextId === context.id), "Save and close the context before deleting it.");
      invariant(context.tabs.length === params.expectedTabs, "The saved tab count changed. Reopen Contexts to review it.");
      delete items[context.id];
      delete usage[context.id];
      await browser.storage.local.set({[DATA_KEY]: items, [CONTEXT_USAGE_KEY]: usage});
      return {id: context.id};
    }
    case "context.save-preview": {
      const tree = await windowTree(params.windowId);
      const skipped = tree.filter(tab => !canReopen(tab.url));
      return {warning: saveWarning(skipped, tree.length - skipped.length)};
    }
    case "context.bind": {
      const items = await contexts();
      const windows = await openWindows();
      const win = windows.find(item => item.id === params.windowId);
      invariant(win, "Window not found.");
      const context = namedContext(items, win, params.name);
      const {snapshot, summary} = await capture(context, win.id, true);
      if (snapshot) {
        await save(items, snapshot);
        await browser.sessions.setWindowValue(win.id, WINDOW_KEY, snapshot.id);
        if (win.focused) await rememberContextUse(snapshot.id, Date.now());
      }
      return {id: snapshot?.id ?? win.contextId, name: snapshot?.name ?? items[win.contextId]?.name, ...summary};
    }
    case "context.park": {
      const items = await contexts();
      const windows = await openWindows();
      const win = windows.find(item => item.id === params.windowId);
      invariant(win, "Window not found.");
      if (params.contextId !== undefined) {
        invariant(win.contextId === params.contextId, "This window no longer belongs to the selected context.");
      }
      if (params.name === undefined) boundWindow(windows, win.id);
      const context = params.name === undefined
        ? contextById(items, win.contextId)
        : namedContext(items, win, params.name);
      return await park(context, win, items);
    }
    case "context.save":
    case "context.switch": {
      const items = await contexts();
      const windows = await openWindows();
      const windowId = params.windowId ?? (method === "context.switch"
        ? (await browser.windows.getLastFocused({windowTypes: ["normal"]})).id
        : undefined);
      const win = boundWindow(windows, windowId);
      const context = contextById(items, win.contextId);
      const {snapshot, browserTabs, skipped, summary} = await capture(context, win.id, true);
      if (method === "context.save") {
        if (snapshot) await save(items, snapshot);
        return {id: context.id, ...summary};
      }
      const target = contextById(items, params.contextId);
      const targetWindowId = await openContext(target, windows);
      if (snapshot) {
        await save(items, snapshot);
        if (targetWindowId !== win.id) await closeCapturedWindow(win.id, browserTabs, skipped);
      }
      return {windowId: targetWindowId, ...summary};
    }
    case "context.open": {
      const context = contextById(await contexts(), params.contextId);
      return {windowId: await openContext(context, await openWindows())};
    }
    case "tab.open": {
      const tree = await windowTree(params.windowId);
      invariant(canReopen(params.url), "Use a web page, Firefox extension page, or blank tab URL.");
      const parent = tree.find(node => node.id === params.parentId);
      invariant(!params.parentId || parent, "Parent tab not found in this window.");
      const options = {windowId: params.windowId, active: params.active !== false};
      if (params.url !== "about:newtab") options.url = params.url;
      if (parent) options.openerTabId = parent.tabId;
      const tab = await browser.tabs.create(options);
      const id = crypto.randomUUID();
      await writeTabNode(tab.id, {
        id, parentId: parent?.id ?? null, folded: false, openedAt: openingTimes.get(tab.id) ?? Date.now(),
      });
      return {id, tabId: tab.id};
    }
    case "tab.close":
      return await closeTabs(params);
    case "tab.duplicate":
      return await duplicateTabs(params);
    case "tab.unload":
      return await unloadTabs(params);
    case "tab.move": {
      const preferences = await browser.storage.local.get("followMovedTabs.v1");
      return await moveTabs(params, preferences["followMovedTabs.v1"] === true);
    }
    case "tab.focus": {
      const node = (await windowTree(params.windowId)).find(tab => tab.id === params.tabId);
      invariant(node, "Tab no longer exists.");
      await browser.tabs.update(node.tabId, {active: true});
      return {};
    }
    case "tab.pin": {
      invariant(typeof params.pinned === "boolean", "Expected a boolean pinned value.");
      const targets = await liveTabTargets(params.windowId, params.tabIds ?? [params.tabId]);
      for (const tab of targets) {
        if (tab.pinned !== params.pinned) await browser.tabs.update(tab.tabId, {pinned: params.pinned});
      }
      return {};
    }
    case "tab.fold":
      invariant(typeof params.folded === "boolean", "Expected a boolean folded value.");
      await modifyTab(params, () => ({folded: params.folded}));
      return {};
    case "tab.place":
      return await placeTab(params);
    case "tab.reparent":
      await modifyTab(params, (tree, node) => {
        const parentId = params.parentId ?? null;
        const byId = new Map(tree.map(tab => [tab.id, tab]));
        validateParent(byId, node.id, parentId);
        return {parentId};
      });
      return {};
    default:
      throw new Error("Unknown method.");
  }
}

function request(message) {
  return serialize(async () => {
    try {
      const result = await dispatch(message);
      await recordAnalytics(message.method);
      return {ok: true, result};
    } catch (error) {
      return {ok: false, error: error.message};
    }
  });
}

const BRIDGE_MANIFEST = `~/Library/Application Support/Mozilla/NativeMessagingHosts/${HOST}.json`;

// Firefox reports a missing manifest and one that does not list this extension's ID with the same
// terse error, so spell out both causes and the fix.
function bridgeError(message) {
  if (!message?.includes("No such native application")) return message;
  return "Firefox could not find a Context Tree host for this extension. Run `uv run bridge/bridge.py install`. "
    + `If it is installed, ${BRIDGE_MANIFEST} must list "${browser.runtime.id}" in allowed_extensions; `
    + "`uv run bridge/bridge.py doctor` checks this.";
}

function connectBridge() {
  if (nativePort) return nativeConnection;

  let port;
  try {
    port = browser.runtime.connectNative(HOST);
  } catch (error) {
    return Promise.resolve({ok: false, error: bridgeError(error.message)});
  }

  nativePort = port;
  nativeConnection = new Promise(resolve => {
    const timeout = setTimeout(() => {
      resolve({ok: false, error: "The local host did not start. Run `uv run bridge/bridge.py install` again."});
      disconnected();
      port.disconnect();
    }, 6000);

    function disconnected() {
      clearTimeout(timeout);
      if (nativePort === port) {
        nativePort = undefined;
        nativeConnection = undefined;
        bridgeConnected = false;
      }
    }

    port.onDisconnect.addListener(() => {
      const error = port.error?.message ?? "The local host disconnected.";
      disconnected();
      resolve({ok: false, error: bridgeError(error)});
    });
    let ready = false;
    port.onMessage.addListener(async message => {
      if (message?.type === "hello" && message.protocol === REVIEW_BRIDGE_PROTOCOL) {
        port.postMessage({type: "review-ready", protocol: REVIEW_BRIDGE_PROTOCOL});
        return;
      }
      if (message?.type === "error" && !ready && typeof message.error === "string") {
        disconnected();
        resolve({ok: false, error: message.error});
        port.disconnect();
        return;
      }
      if (message?.type === "ready") {
        if (message.protocol !== REVIEW_BRIDGE_PROTOCOL) {
          disconnected();
          resolve({ok: false, error: "Update the local host with `uv run bridge/bridge.py install` before connecting."});
          port.disconnect();
          return;
        }
        clearTimeout(timeout);
        ready = true;
        bridgeConnected = true;
        resolve({ok: true});
        return;
      }
      if (!ready || typeof message?.id !== "string") return;
      const reply = await reviewRequest(message.request);
      if (nativePort === port) port.postMessage({id: message.id, ...reply});
    });
  });
  return nativeConnection;
}

browser.tabs.onCreated.addListener(tab => {
  if (tab.incognito || tab.discarded) return;
  openingTimes.set(tab.id, Date.now());
  void serialize(async () => {
    try {
      const current = await browser.tabs.get(tab.id);
      const stored = await readTabNode(current);
      if (!Object.hasOwn(stored ?? {}, "openedAt")) await windowTree(current.windowId);
    } finally {
      openingTimes.delete(tab.id);
    }
  }).catch(() => {});
});

function recordTabUse(windowId, tabId) {
  if (windowId === browser.windows.WINDOW_ID_NONE) return;
  const lastUsedAt = Date.now();
  void serialize(async () => {
    const window = await browser.windows.get(windowId);
    if (window.incognito) return;
    if (tabId === undefined && window.type === "normal") {
      await rememberContextUse(await browser.sessions.getWindowValue(windowId, WINDOW_KEY), lastUsedAt);
    }
    if (!window.focused) return;
    const tab = tabId === undefined ? (await browser.tabs.query({windowId, active: true}))[0] :
      await browser.tabs.get(tabId);
    if (!tab || tab.windowId !== windowId) return;
    let node = await readTabNode(tab);
    if (!node?.id) node = (await windowTree(windowId)).find(item => item.tabId === tab.id);
    if (node && lastUsedAt > (node.lastUsedAt ?? 0)) {
      await writeTabNode(tab.id, {...node, lastUsedAt});
    }
  }).catch(() => {});
}

browser.tabs.onActivated.addListener(({windowId, tabId}) => recordTabUse(windowId, tabId));
browser.windows.onFocusChanged.addListener(windowId => recordTabUse(windowId));

browser.commands.onCommand.addListener((command, tab) => {
  if (command !== "open-command-palette" || tab?.windowId === undefined) return;
  const windowId = tab.windowId;
  const request = {scope: "commands", at: Date.now()};
  paletteRequests.set(windowId, request);
  browser.browserAction.openPopup({windowId}).catch(() => {
    if (paletteRequests.get(windowId) === request) paletteRequests.delete(windowId);
  });
});

browser.windows.onRemoved.addListener(windowId => paletteRequests.delete(windowId));
browser.windows.onRemoved.addListener(forgetWindowTabNodes);
browser.tabs.onRemoved.addListener(tabId => {
  removedTabIds.add(tabId);
  forgetTabNode(tabId);
});
browser.tabs.onAttached.addListener(forgetTabNode);
browser.tabs.onDetached.addListener(forgetTabNode);

browser.runtime.onMessage.addListener((message, sender) => {
  if (sender.url?.split("#")[0] === browser.runtime.getURL("events.html")) {
    if (sender.id !== browser.runtime.id || message?.actionSettings !== "history") {
      return Promise.resolve({ok: false, error: "The action event log is read-only."});
    }
    return actionSettings({actionSettings: "history"}).then(
      result => ({ok: true, result}), error => ({ok: false, error: error.message}));
  }
  if (message?.actionSettings) {
    if (sender.id !== browser.runtime.id || sender.url?.split("#")[0] !== browser.runtime.getURL("options.html")) {
      return Promise.resolve({ok: false, error: "Actions can only be approved in Firefox settings."});
    }
    if (message.actionSettings === "revoke-window") requestActionWindowRevocation(message.windowId);
    if (message.actionSettings === "set-policy" && message.enabled === false) requestActionPolicyRevocation(message.policyId);
    return reviewResult(() => actionSettings(message));
  }
  if (message?.reviewSettings) {
    if (sender.id !== browser.runtime.id || sender.url?.split("#")[0] !== browser.runtime.getURL("options.html")) {
      return Promise.resolve({ok: false, error: "Review access can only be managed in Firefox settings."});
    }
    return reviewResult(() => reviewSettings(message));
  }
  // The sidebar's palette button opens every scope at once.
  if (message?.palette === "request-all") {
    if (sender.id !== browser.runtime.id || sender.url?.split("#")[0] !== browser.runtime.getURL("sidebar.html")) {
      return Promise.resolve(false);
    }
    paletteRequests.set(message.windowId, {scope: "all", at: Date.now()});
    return Promise.resolve(true);
  }
  if (message?.palette === "initial-mode") {
    // The scope a shortcut or the sidebar asked for, or null for the toolbar button (contexts).
    const pending = paletteRequests.get(message.windowId);
    paletteRequests.delete(message.windowId);
    return Promise.resolve(pending && Date.now() - pending.at < 4000 ? pending.scope : null);
  }
  if (message?.bridge === "connect") return connectBridge();
  if (message?.bridge === "status") return Promise.resolve({ok: true, connected: bridgeConnected});
  return request(message);
});
void serialize(recoverActions).then(connectBridge).catch(() => {});
void serialize(loadTabNodes).catch(() => {});
