"use strict";

const TAB_KEY = "node";
const WINDOW_KEY = "context";
const DATA_KEY = "contexts.v1";
const HOST = "context_tree";
let pending = Promise.resolve();
let nativePort;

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

async function openWindows() {
  const windows = await browser.windows.getAll({windowTypes: ["normal"]});
  return Promise.all(windows.filter(win => !win.incognito).map(async win => ({
    id: win.id,
    focused: win.focused,
    contextId: (await browser.sessions.getWindowValue(win.id, WINDOW_KEY)) ?? null,
  })));
}

async function windowTree(windowId) {
  const win = await browser.windows.get(windowId);
  invariant(!win.incognito, "Private windows are unavailable.");
  const tabs = await browser.tabs.query({windowId});
  const stored = await Promise.all(tabs.map(tab =>
    browser.sessions.getTabValue(tab.id, TAB_KEY)));
  const allIds = new Set();
  const nodes = tabs.map((tab, index) => {
    const value = stored[index];
    const id = value?.id && !allIds.has(value.id) ? value.id : crypto.randomUUID();
    allIds.add(id);
    return {
      id, parentId: value?.parentId ?? null, folded: value?.folded ?? false, label: value?.label ?? null,
    };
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
    if (previous?.id !== node.id || previous.parentId !== node.parentId || previous.folded !== node.folded) {
      await browser.sessions.setTabValue(tab.id, TAB_KEY, node);
    }
  }
  return tabs.map((tab, index) => ({
    ...nodes[index],
    tabId: tab.id,
    title: nodes[index].label || tab.title || tab.url || "New tab",
    url: tab.url,
    pinned: tab.pinned,
    active: tab.active,
    cookieStoreId: tab.cookieStoreId,
  }));
}

function groupUrl() {
  return browser.runtime.getURL("group.html");
}

function canReopen(url) {
  if (typeof url !== "string") return false;
  if (url === "about:blank" || url === "about:newtab" || url.startsWith(groupUrl() + "#")) return true;
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

function contextById(items, id) {
  invariant(Object.hasOwn(items, id), "Context not found.");
  return items[id];
}

async function capture(context, windowId) {
  const tree = await windowTree(windowId);
  const unsupported = tree.filter(tab => !canReopen(tab.url));
  invariant(!unsupported.length, "Close or move Firefox settings and other unsupported pages before saving this context.");
  const snapshot = {
    ...context,
    savedAt: new Date().toISOString(),
    tabs: tree.map(({tabId, ...node}) => node),
  };
  return {snapshot, browserTabs: tree};
}

async function closeCapturedWindow(windowId, original) {
  const current = await browser.tabs.query({windowId});
  const same = current.length === original.length && current.every((tab, i) =>
    tab.id === original[i].tabId && tab.url === original[i].url &&
    tab.pinned === original[i].pinned && tab.active === original[i].active &&
    tab.cookieStoreId === original[i].cookieStoreId);
  invariant(same, "Tabs changed while saving. Both windows are still available. Try again.");
  await browser.windows.remove(windowId);
}

function boundWindow(windows, windowId) {
  const window = windows.find(win => win.id === windowId);
  invariant(window?.contextId, "Name this window before saving or switching it.");
  return window;
}

async function openContext(context, windows, focus = true) {
  const existing = windows.find(win => win.contextId === context.id);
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
      const options = {
        windowId: created.id,
        index: index + 1,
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
      await browser.sessions.setTabValue(tab.id, TAB_KEY, {
        id: node.id, parentId: node.parentId, folded: node.folded, label: node.label ?? null,
      });
      if (node.active) selected = tab.id;
    }
    if (selected !== undefined) await browser.tabs.update(selected, {active: true});
    await browser.tabs.remove(placeholder.id);
    await browser.sessions.setWindowValue(created.id, WINDOW_KEY, context.id);
    return created.id;
  } catch (error) {
    await browser.windows.remove(created.id).catch(() => {});
    throw error;
  }
}

async function park(context, window, items) {
  const {snapshot, browserTabs} = await capture(context, window.id);
  await save(items, snapshot);
  if ((await openWindows()).length === 1) {
    await browser.windows.create({url: "about:blank"});
  }
  await closeCapturedWindow(window.id, browserTabs);
  return snapshot;
}

async function modifyTab(params, changes) {
  const tree = await windowTree(params.windowId);
  const node = tree.find(tab => tab.id === params.tabId);
  invariant(node, "Tab no longer exists.");
  await browser.sessions.setTabValue(node.tabId, TAB_KEY, {
    id: node.id, parentId: node.parentId, folded: node.folded, label: node.label, ...changes(tree, node),
  });
}

async function dispatch({v, method, params = {}} = {}) {
  invariant(v === 1, "Expected API version 1.");
  switch (method) {
    case "tree.get":
      return await windowTree(params.windowId);
    case "context.get": {
      return contextById(await contexts(), params.contextId);
    }
    case "window.list":
      return await openWindows();
    case "context.list": {
      const windows = await openWindows();
      return Object.values(await contexts()).map(({tabs, ...context}) => ({
        ...context,
        tabs: tabs.length,
        windowId: windows.find(win => win.contextId === context.id)?.id ?? null,
      }));
    }
    case "context.import":
      return await importContext(params);
    case "context.bind": {
      const name = typeof params.name === "string" ? params.name.trim() : "";
      invariant(name && name.length <= 80, "Use a name between 1 and 80 characters.");
      const items = await contexts();
      const windows = await openWindows();
      const win = windows.find(item => item.id === params.windowId);
      invariant(win, "Window not found.");
      invariant(!Object.values(items).some(item => item.id !== win.contextId &&
        item.name.toLowerCase() === name.toLowerCase()), "That context name is already in use.");
      const {snapshot} = await capture({id: win.contextId ?? crypto.randomUUID(), name}, win.id);
      await save(items, snapshot);
      await browser.sessions.setWindowValue(win.id, WINDOW_KEY, snapshot.id);
      return {id: snapshot.id, name};
    }
    case "context.save":
    case "context.park":
    case "context.switch": {
      const items = await contexts();
      const windows = await openWindows();
      const win = boundWindow(windows, params.windowId);
      const context = contextById(items, win.contextId);
      if (method === "context.park") {
        return {id: (await park(context, win, items)).id};
      }
      if (method === "context.save") {
        const {snapshot} = await capture(context, win.id);
        await save(items, snapshot);
        return {id: context.id, tabs: snapshot.tabs.length};
      }
      const target = contextById(items, params.contextId);
      const windowId = await openContext(target, windows);
      const {snapshot, browserTabs} = await capture(context, win.id);
      await save(items, snapshot);
      if (windowId !== win.id) await closeCapturedWindow(win.id, browserTabs);
      return {windowId};
    }
    case "context.open": {
      const context = contextById(await contexts(), params.contextId);
      return {windowId: await openContext(context, await openWindows())};
    }
    case "tab.open": {
      const tree = await windowTree(params.windowId);
      invariant(canReopen(params.url), "Use an HTTP, HTTPS or blank tab URL.");
      const parent = tree.find(node => node.id === params.parentId);
      invariant(!params.parentId || parent, "Parent tab not found in this window.");
      const options = {windowId: params.windowId, active: params.active !== false};
      if (params.url !== "about:newtab") options.url = params.url;
      if (parent) options.openerTabId = parent.tabId;
      const tab = await browser.tabs.create(options);
      const id = crypto.randomUUID();
      await browser.sessions.setTabValue(tab.id, TAB_KEY, {id, parentId: parent?.id ?? null, folded: false});
      return {id, tabId: tab.id};
    }
    case "tab.focus": {
      const node = (await windowTree(params.windowId)).find(tab => tab.id === params.tabId);
      invariant(node, "Tab no longer exists.");
      await browser.tabs.update(node.tabId, {active: true});
      return {};
    }
    case "tab.fold":
      invariant(typeof params.folded === "boolean", "Expected a boolean folded value.");
      await modifyTab(params, () => ({folded: params.folded}));
      return {};
    case "tab.reparent":
      await modifyTab(params, (tree, node) => {
        const parentId = params.parentId ?? null;
        const byId = new Map(tree.map(tab => [tab.id, tab]));
        invariant(parentId === null || byId.has(parentId), "Parent tab not found in this window.");
        for (let parent = parentId; parent; parent = byId.get(parent)?.parentId) {
          invariant(parent !== node.id, "A tab cannot be placed under its own branch.");
        }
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
      return {ok: true, result: await dispatch(message)};
    } catch (error) {
      return {ok: false, error: error.message};
    }
  });
}

function connectBridge() {
  if (nativePort) return;
  const port = browser.runtime.connectNative(HOST);
  nativePort = port;
  port.onDisconnect.addListener(() => {
    if (nativePort === port) nativePort = undefined;
  });
  port.onMessage.addListener(async ({id, request: message}) => {
    const reply = await request(message);
    if (nativePort === port) port.postMessage({id, ...reply});
  });
}

browser.runtime.onMessage.addListener(message => {
  if (message?.bridge === "connect") {
    connectBridge();
    return Promise.resolve({ok: true});
  }
  return request(message);
});
connectBridge();
