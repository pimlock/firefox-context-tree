"use strict";

const WINDOW_KEY = "context";
const DATA_KEY = "contexts.v1";
const COMMAND_USAGE_KEY = "paletteCommandUsage.v1";
const CONTEXT_USAGE_KEY = "contextUsage.v1";
const HOST = "context_tree";
const CLOSED_TAB_LIMIT = 50;
const CLOSED_PARENTS_KEY = "closedTabParents.v1";
const CLOSED_PARENT_LIMIT = 200;
// Window session value of a window that parking Firefox's last one made, so that Firefox stays open: the stable ID of its
// blank tab.
const SPARE_WINDOW_KEY = "spareWindow";
const NEW_TAB_POSITION_KEY = "newTabPosition.v1";
const OPENED_TAB_URLS = new Set(["about:newtab", "about:blank"]);
// Pages that hold nothing of the user's: those of a new tab, and Firefox's start page, also when the homepage is blank.
const NEW_TAB_URLS = new Set([...OPENED_TAB_URLS, "about:home", "chrome://browser/content/blanktab.html"]);
const WINDOW_CLOSE_WAIT_MS = 5000;
const GROUP_RENAME_WAIT_MS = 2000;
const GROUP_RENAME_POLL_MS = 20;
let pending = Promise.resolve();
let nativePort;
let nativeConnection;
let bridgeConnected = false;
const openingTimes = new Map();
const activeTabs = new Map();
// Windows that stayed open after a park saved their tabs: window ID -> context name. The palette shows the notice the
// next time it opens in that window.
const stillOpenNotices = new Map();
// Native IDs of removed tabs. Firefox fires tabs.onRemoved when a tab starts closing, but
// tabs.query can still list it until the close finishes, while its session value is already
// gone ("Invalid tab ID"). Native tab IDs are not reused within a session.
const removedTabIds = new Set();
// Stable ID of a closed tab -> its parent when it closed, oldest first. A tab whose parent is closed shows under the
// nearest open ancestor, and its stored parent stays, so it goes back under the parent if Firefox reopens it.
const closedParents = new Map();
const closedParentsLoaded = browser.storage.local
  .get(CLOSED_PARENTS_KEY)
  .then(values => {
    const newer = [...closedParents];
    closedParents.clear();
    for (const [id, parentId] of [...(values[CLOSED_PARENTS_KEY] ?? []), ...newer]) {
      closedParents.delete(id);
      closedParents.set(id, parentId);
    }
  })
  .catch(() => {});
// How long after its creation an unloaded tab is still taken for a new one when Firefox reports it.
const NEW_UNLOADED_TAB_MS = 5000;
const SHORTCUT_SCOPES = new Map([
  ["open-command-palette", "commands"],
  ["search-tabs", "tabs"],
]);

function serialize(action) {
  const work = pending.then(action);
  pending = work.catch(() => {});
  return work;
}

async function contexts() {
  const values = await browser.storage.local.get(DATA_KEY);
  return withSettledTrees(values[DATA_KEY] ?? {});
}

// An earlier version could save a loop of parents, or a pinned tab under an unpinned one. The next save of the context
// stores it without.
function withSettledTrees(items) {
  for (const context of Object.values(items)) if (context.tabs) context.tabs = settlePinned(context.tabs);
  return items;
}

async function save(items, context) {
  await browser.storage.local.set({[DATA_KEY]: withSettledTrees({...items, [context.id]: withWindow(context)})});
}

async function usageFor(key) {
  return (await browser.storage.local.get(key))[key] ?? {};
}

async function rememberContextUse(contextId, time) {
  if (!contextId) return;
  const usage = await usageFor(CONTEXT_USAGE_KEY);
  // A time in the future is from before the clock was changed.
  if (time > (usage[contextId] ?? 0) || usage[contextId] > Date.now()) {
    await browser.storage.local.set({[CONTEXT_USAGE_KEY]: {...usage, [contextId]: time}});
  }
}

async function rememberPaletteCommand(id) {
  invariant(typeof id === "string" && /^[a-z-]{1,32}$/.test(id), "invalidCommandId");
  const usage = await usageFor(COMMAND_USAGE_KEY);
  const usageEntry = {count: (usage[id]?.count ?? 0) + 1, lastUsedAt: Date.now()};
  await browser.storage.local.set({[COMMAND_USAGE_KEY]: {...usage, [id]: usageEntry}});
  if (id === "search-tabs") await recordAnalytics("search-tabs");
  return usageEntry;
}

async function openWindows() {
  const [windows, items] = await Promise.all([browser.windows.getAll({windowTypes: ["normal"]}), contexts()]);
  return Promise.all(
    windows
      .filter(win => !win.incognito)
      .map(async win => {
        const id = await browser.sessions.getWindowValue(win.id, WINDOW_KEY);
        return {id: win.id, focused: win.focused, contextId: id && Object.hasOwn(items, id) ? id : null};
      }),
  );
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

let closedParentsSaveQueued = false;

function rememberClosedParent(id, parentId) {
  closedParents.delete(id);
  closedParents.set(id, parentId ?? null);
  if (closedParentsSaveQueued) return;
  closedParentsSaveQueued = true;
  void serialize(() => {
    closedParentsSaveQueued = false;
    return saveClosedParents();
  }).catch(() => {});
}

// Keeps the closed parents that an open tab's stored parent leads to, and the most recent others, which closed tabs
// that Firefox can reopen may still lead to.
async function saveClosedParents() {
  await closedParentsLoaded;
  const tabs = (await browser.tabs.query({})).filter(tab => !tab.incognito && !removedTabIds.has(tab.id));
  const kept = new Set();
  for (const value of await readTabNodes(tabs)) {
    for (let id = value?.parentId; closedParents.has(id) && !kept.has(id); id = closedParents.get(id)) kept.add(id);
  }
  const others = [...closedParents.keys()].filter(id => !kept.has(id));
  for (const id of others.slice(0, Math.max(0, others.length - CLOSED_PARENT_LIMIT))) closedParents.delete(id);
  await browser.storage.local.set({[CLOSED_PARENTS_KEY]: [...closedParents]});
}

// Native IDs of open tabs that were closed before and have been placed since, while another tab still needs the closed one.
const placedTabs = new Set();

// A closed tab that is back goes where the tree shows it, also when its parent has moved since, and gets its children
// back; it takes them along in Firefox's tab strip too, so that the strip keeps the tree's order. Each closed tab is
// handled once, when it is first seen open again.
async function placeReopenedParents() {
  await closedParentsLoaded;
  if (!closedParents.size) return;
  const tabs = (await browser.tabs.query({})).filter(tab => !tab.incognito && !removedTabIds.has(tab.id));
  const nodes = await readTabNodes(tabs);
  const back = tabs.filter((tab, i) => closedParents.has(nodes[i]?.id) && !placedTabs.has(tab.id));
  if (!back.length) return;
  const needed = closedParentsNeeded(tabs, nodes);
  for (const windowId of new Set(back.map(tab => tab.windowId))) {
    const isBack = new Set(back.map(tab => tab.id));
    const reopened = (await windowTree(windowId)).filter(node => isBack.has(node.tabId));
    for (const node of reopened) {
      const isNeeded = needed.has(node.id);
      if (isNeeded) placedTabs.add(node.tabId);
      else closedParents.delete(node.id);
      // Another window's copy of the tab says nothing about the parent that it got in this one.
      const change = movedClosedTabs.get(node.id);
      if (!change || (isNeeded && change.windowId !== windowId)) continue;
      movedClosedTabs.delete(node.id);
      await writeTabNode(node.tabId, {...node, parentId: change.parentId});
    }
    // A window that Firefox does not change must not stop the others.
    if (reopened.length) await gatherBranches(windowId, new Set(reopened.map(node => node.id))).catch(() => {});
  }
  await saveClosedParents();
}

// The closed tabs that a tab is stored below and that are not open in its own window. An older window can have its own
// copy of them, which says nothing about this one.
function closedParentsNeeded(tabs, nodes) {
  const needed = new Set();
  const windows = Map.groupBy([...tabs.keys()], index => tabs[index].windowId);
  for (const indexes of windows.values()) {
    const stored = new Map(
      indexes.flatMap(index => (nodes[index]?.id ? [[nodes[index].id, nodes[index].parentId]] : [])),
    );
    for (const id of stored.keys()) {
      for (const above of storedAbove(id, stored)) if (!stored.has(above)) needed.add(above);
    }
  }
  return needed;
}

// Moves the tabs with their branches in Firefox's tab strip to where the tree shows them.
async function gatherBranches(windowId, ids) {
  const tree = await windowTree(windowId);
  const moving = withSplits(tree, ids);
  const desired = gatherOrder(tree, new Set(tree.filter(tab => ids.has(tab.id)).map(tab => tab.id)));
  if (!desired.some((tab, index) => tab !== tree[index])) return;
  await reorderTabs(
    windowId,
    tree,
    desired,
    tree.filter(tab => moving.has(tab.id)),
  );
}

// Tabs whose place in the tree changed without a command of Context Tree: pinned or unpinned in Firefox, or stored below
// a tab that left its place, usually because it closed. Window ID -> their native IDs, and the IDs of the tabs that left.
// Many of them wait for one check.
const strays = new Map();

function gatherStrays(windowId, {tabId, leftId}) {
  let waiting = strays.get(windowId);
  if (!waiting) {
    waiting = {tabIds: new Set(), leftIds: new Set()};
    strays.set(windowId, waiting);
    void serialize(async () => {
      strays.delete(windowId);
      const tree = await windowTree(windowId);
      const stored = await readTabNodes(tree.map(tab => ({id: tab.tabId, windowId})));
      const parents = new Map(tree.map((tab, index) => [tab.id, stored[index]?.parentId]));
      const ids = tree.filter(
        tab => waiting.tabIds.has(tab.tabId) || !waiting.leftIds.isDisjointFrom(storedAbove(tab.id, parents)),
      );
      if (!ids.length) return;
      await gatherBranches(windowId, new Set(ids.map(tab => tab.id)));
      // They can have another parent now, also when none of them had to move.
      noteWindowChange(windowId);
    }).catch(() => {});
  }
  if (tabId !== undefined) waiting.tabIds.add(tabId);
  if (leftId !== undefined) waiting.leftIds.add(leftId);
}

// Closed tabs whose stored parent changed after they closed. Closed ID -> its parent, and the window where it changed.
const movedClosedTabs = new Map();

// Every tab that the stored parents lead to from `id` up, open or closed.
function storedAbove(id, stored) {
  const above = new Set();
  for (let current = id; current && !above.has(current); ) {
    above.add(current);
    current = stored.has(current) ? stored.get(current) : closedParents.get(current);
  }
  return above;
}

// A tab can be stored under one of the `moved` tabs that a group's edge hides, and show under an ancestor of it. When the
// moved tab gets another parent, every other tab keeps the place it had in the tree `before`: a tab that moved along its
// parent among the moved tabs, and one that stayed its nearest ancestor that stayed, unless it now shows under a moved
// tab. When it is stored under a closed tab, that one gets the parent instead, if this is right for every tab below it,
// so that it takes its children back when it reopens.
async function keepShownParents(windowId, before, moved) {
  const shown = new Map(before.map(tab => [tab.id, tab.parentId]));
  const parents = new Map(
    before.map(({id, parentId}) => {
      let parent = parentId;
      if (!moved.has(id)) while (moved.has(parent)) parent = shown.get(parent);
      return [id, parent ?? null];
    }),
  );
  // Giving one tab its parent back can take another one from the tabs that are stored below it.
  for (let round = 0; round < 5; round++) if (!(await restoreParents(windowId, parents, moved))) return;
}

// One round of keepShownParents. Returns whether it changed something.
async function restoreParents(windowId, parents, moved) {
  // The move can make a loop of stored parents. The first read breaks it, and the second one shows what that changed.
  await windowTree(windowId);
  const tree = await windowTree(windowId);
  const staying = tree.filter(tab => {
    const parentId = parents.get(tab.id);
    if (parentId === undefined || tab.parentId === parentId) return false;
    return moved.has(tab.id) ? moved.has(parentId) : !moved.has(tab.parentId);
  });
  if (!staying.length) return false;
  const stored = await readTabNodes(tree.map(tab => ({id: tab.tabId, windowId})));
  // The closed tabs right above each tab, from its stored parent up.
  const closedAbove = new Map(
    tree.map((tab, index) => {
      const above = new Set();
      let id = stored[index]?.parentId;
      // A tab that is open again can still be in closedParents for a moment.
      while (closedParents.has(id) && !parents.has(id) && !above.has(id)) {
        above.add(id);
        id = closedParents.get(id);
      }
      return [tab.id, above];
    }),
  );
  for (const tab of staying) {
    const parentId = parents.get(tab.id);
    const top = [...closedAbove.get(tab.id)].at(-1);
    const below = tree.filter(other => closedAbove.get(other.id).has(top));
    if (moved.has(closedParents.get(top)) && below.every(other => parents.get(other.id) === parentId)) {
      rememberClosedParent(top, parentId);
      movedClosedTabs.set(top, {windowId, parentId});
    } else if (closedParents.get(top) !== parentId) {
      await writeOpenTabNode({...tab, parentId});
    }
  }
  return true;
}

async function readWindowTree(windowId, appearance, persist) {
  await closedParentsLoaded;
  const win = await browser.windows.get(windowId);
  invariant(!win.incognito, "privateWindow");
  const tabs = (await browser.tabs.query({windowId})).filter(tab => !removedTabIds.has(tab.id));
  noteTabOrder(windowId, tabs);
  const stored = await readTabNodes(tabs);
  // Stable ID -> native ID of the tab that has it.
  const allIds = new Map();
  // Stable ID -> native ID of the tab that had it first. A copy, or a reopened tab, can be anywhere in the strip.
  const owners = new Map();
  tabs.forEach(({id}, index) => {
    const own = stored[index]?.id;
    if (own) owners.set(own, Math.min(id, owners.get(own) ?? id));
  });
  const nodes = tabs.map((tab, index) => {
    let value = stored[index];
    const isOwn = value?.id && owners.get(value.id) === tab.id;
    // A copy that Firefox made just now. Two tabs with one ID can also come back together with their window.
    if (value?.id && !isOwn && openingTimes.has(tab.id) && !openingTimes.has(owners.get(value.id))) {
      value = copiedNode(value, openingTimes.get(tab.id));
    }
    const id = isOwn ? value.id : assignedTabId(tab.id, allIds);
    allIds.set(id, tab.id);
    return tabMetadata({
      id,
      parentId: value?.parentId ?? null,
      folded: value?.folded ?? false,
      label: value?.label,
      note: value?.note,
      openedAt: Object.hasOwn(value ?? {}, "openedAt") ? value.openedAt : openingTimes.get(tab.id),
      lastUsedAt: Object.hasOwn(value ?? {}, "lastUsedAt")
        ? value.lastUsedAt
        : tab.active || !openingTimes.has(tab.id)
          ? tab.lastAccessed
          : null,
    });
  });
  const byNativeId = new Map(tabs.map((tab, i) => [tab.id, nodes[i]]));
  const byId = new Map(nodes.map(node => [node.id, node]));
  const groupIds = new Map(tabs.map((tab, i) => [nodes[i].id, tab.groupId > 0 ? tab.groupId : null]));
  const pinnedIds = new Set(tabs.flatMap((tab, i) => (tab.pinned ? [nodes[i].id] : [])));
  // The parent the tree shows: the stored one, or its nearest ancestor that is open, in the same Firefox tab group, and
  // pinned when the tab is. A tab that leaves the group, is unpinned, or whose closed parent comes back, rejoins the
  // stored one.
  function shownParent(node) {
    const seen = new Set();
    let current = node?.parentId;
    const fits = id =>
      byId.has(id) && groupIds.get(id) === groupIds.get(node.id) && (pinnedIds.has(id) || !pinnedIds.has(node.id));
    while (current && !fits(current)) {
      if (seen.has(current)) return null;
      seen.add(current);
      current = byId.has(current) ? byId.get(current).parentId : closedParents.get(current);
    }
    return current ?? null;
  }
  function wouldCycle(id, parentId) {
    const seen = new Set([id]);
    for (let current = parentId; current; current = shownParent(byId.get(current))) {
      if (seen.has(current)) return true;
      seen.add(current);
    }
    return false;
  }
  tabs.forEach((tab, i) => {
    if (!stored[i]) nodes[i].parentId = byNativeId.get(tab.openerTabId)?.id ?? null;
  });
  // A parent missing from the window stays stored: a closed parent comes back with the same ID when Firefox
  // reopens it or Undo close branch restores it, and its children rejoin it.
  const parents = nodes.map(shownParent);
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    const node = nodes[i];
    if (parents[i] && wouldCycle(node.id, parents[i])) {
      node.parentId = null;
      parents[i] = null;
      // The tabs that were stored below it may now show elsewhere.
      if (persist) gatherStrays(windowId, {tabId: tab.id, leftId: node.id});
    }
    const previous = stored[i];
    if (
      persist &&
      (previous?.id !== node.id ||
        previous.parentId !== node.parentId ||
        previous.folded !== node.folded ||
        previous.openedAt !== node.openedAt ||
        previous.lastUsedAt !== node.lastUsedAt ||
        previous.note !== node.note)
    ) {
      await writeTabNode(tab.id, node);
    }
  }
  const tree = tabs.map((tab, index) => {
    learnPageTitle(tab);
    const url = treeUrl(tab.url);
    const placeholder = placeholderTarget(tab.url);
    // A placeholder without a title stands for a tab titled with its URL, also before the placeholder page loads.
    const shownTitle =
      groupPageName(tab.url) || placeholder?.title || placeholder?.url || tab.title || url || "New tab";
    // An unloaded tab opened before its page title was known is titled with its exact URL. The shortened address
    // that Firefox gives a page that loaded without a title counts as that page's title.
    const pageTitle = tab.discarded && isUrlTitle(shownTitle, url) ? null : shownTitle;
    return {
      ...nodes[index],
      parentId: parents[index],
      tabId: tab.id,
      title: nodes[index].label || pageTitle || url,
      pageTitle,
      url,
      pinned: tab.pinned,
      ...(appearance && {
        favIconUrl: tab.favIconUrl ?? null,
        discarded: tab.discarded,
        muted: tab.mutedInfo?.muted === true,
        audible: tab.audible === true,
        group: isGroupPage(tab.url),
      }),
      active: tab.active,
      cookieStoreId: tab.cookieStoreId,
      ...(tab.groupId > 0 && {groupId: tab.groupId}),
      // Firefox before 149 has no split views.
      ...(tab.splitViewId > 0 && {splitId: tab.splitViewId}),
    };
  });
  await learnSavedTitles(tree);
  // A tab that Firefox duplicated has the stored ID of the other one until it gets its own.
  tree.forEach(({id, tabId}, index) => {
    const from = stored[index]?.id;
    if (from && from !== id) copyPageTitle(tree.find(node => node.id === from)?.tabId, tabId);
  });
  return appearance ? withEarlierTitles(tree) : tree;
}

// Whether a title is only the tab's URL, in any spelling that leads to the same address.
function isUrlTitle(title, url) {
  return title === url || (URL.canParse(title) && URL.canParse(url) && new URL(title).href === new URL(url).href);
}

// The page title of a saved tab, whose `title` is its name when it has one, or null when it is unknown. Tabs saved
// before names existed and some imported tabs have no `pageTitle`. Their `title` is the page title, unless it equals
// the label: older saved tabs stored the label as the title, and Sidebery imports a custom title as both. A title
// that is only the URL counts as unknown. Callers fall back to the URL, never to `title`, which can be the name.
function savedPageTitle(node) {
  const title =
    groupPageName(node.url) || node.pageTitle || (node.label && node.title === node.label ? null : node.title);
  return title && !isUrlTitle(title, node.url) ? title : null;
}

function groupUrl() {
  return browser.runtime.getURL("group.html");
}

function isGroupPage(url) {
  return typeof url === "string" && url.startsWith(groupUrl() + "#");
}

// A name cut in the middle of an emoji has half a character, which cannot be encoded as it is.
function groupPageUrl(name) {
  return `${groupUrl()}#${encodeURIComponent(name.toWellFormed())}`;
}

// The name in a group page's URL, which the page shows as its heading and title, or null when there is none.
function groupPageName(url) {
  if (!isGroupPage(url)) return null;
  try {
    return decodeURIComponent(url.slice(groupUrl().length + 1)) || null;
  } catch {
    return null;
  }
}

// Gives an open group page its new name without a new entry in the tab's history. Firefox shows about:blank for a
// moment when the tab was unloaded, so this waits for the new URL: a park right after it then saves that one.
async function renameGroupTab(tabId, name) {
  await browser.tabs.update(tabId, {url: groupPageUrl(name), loadReplace: true});
  for (let waited = 0; groupPageName((await browser.tabs.get(tabId)).url) !== name; waited += GROUP_RENAME_POLL_MS) {
    if (waited >= GROUP_RENAME_WAIT_MS) return false;
    await new Promise(resolve => setTimeout(resolve, GROUP_RENAME_POLL_MS));
  }
  return true;
}

function canReopen(url) {
  if (typeof url !== "string") return false;
  if (url === "about:blank" || url === "about:newtab") return true;
  try {
    const {protocol, hostname} = new URL(url);
    if (!hostname) return false;
    if (["http:", "https:"].includes(protocol)) return true;
    // Opened from here, a page of any extension runs, also one that websites cannot open. Firefox gives each extension a
    // random address, which an imported context cannot know. In Chrome the address is public, so only own pages open.
    const own = new URL(placeholderPage());
    return protocol === own.protocol && (protocol === "moz-extension:" || hostname === own.hostname);
  } catch {
    return false;
  }
}

// What a saved address of Settings can name: its pages. The palette and other pages also link to parts of the Tools page.
// Such a tab opens again at that page, and not at the control.
const SETTINGS_PAGES = new Set(["#home", "#appearance", "#tabs", "#search", "#shortcuts", "#tools", "#welcome"]);
const TOOLS_LINKS = new Set([
  "#action-heading",
  "#approval-screen",
  "#approve-everything",
  "#clients-heading",
  "#data-consent",
  "#data-consent-allow",
]);

// The address at which a saved or imported tab with a page of Context Tree opens again: that page, with a fragment only
// for a page of Settings, the name of a group page and the site in Your tabs, which these pages only show. Any other
// address stays as it is.
function ownPageUrl(url) {
  const {protocol, hostname, pathname, hash} = new URL(url);
  const own = new URL(placeholderPage());
  if (protocol !== own.protocol || hostname !== own.hostname) return url;
  let kept = "";
  if (pathname === "/group.html" || pathname === "/tabs.html") kept = hash;
  else if (pathname === "/options.html") kept = SETTINGS_PAGES.has(hash) ? hash : TOOLS_LINKS.has(hash) ? "#tools" : "";
  return `${browser.runtime.getURL("")}${pathname.replace(/^\/+/, "")}${kept}`;
}

function placeholderPage() {
  return browser.runtime.getURL("placeholder.html");
}

// Firefox refuses to open privileged pages such as about:preferences or file:// URLs from an
// extension, so those tabs reopen as a placeholder page that carries the original URL and title.
function openableUrl(node) {
  if (canReopen(node.url)) return ownPageUrl(node.url);
  return `${placeholderPage()}#${new URLSearchParams({url: node.url ?? "", title: savedPageTitle(node) ?? ""})}`;
}

function placeholderTarget(url) {
  const prefix = placeholderPage() + "#";
  if (typeof url !== "string" || !url.startsWith(prefix)) return null;
  const params = new URLSearchParams(url.slice(prefix.length));
  return {url: params.get("url") ?? "", title: params.get("title") ?? ""};
}

function treeUrl(url) {
  return placeholderTarget(url)?.url ?? url;
}

function contextById(items, id) {
  invariant(Object.hasOwn(items, id), "contextNotFound");
  return items[id];
}

// Reads a context's tab tree from wherever it lives: an open context from its bound window,
// a parked context from its saved tabs. Without a context ID, reads the given window, named or not.
// Returns {items, context, windowId, tabs}; windowId is null exactly when the context is parked.
// persist = false reads the window without writing repaired tab metadata.
async function contextTabTree({contextId, windowId}, persist = true) {
  if (!contextId) {
    invariant(Number.isInteger(windowId), "contextOrWindowId");
    return {items: null, context: null, windowId, tabs: await windowTree(windowId, false, persist)};
  }
  const items = await contexts();
  const context = contextById(items, contextId);
  const live = (await openWindows()).find(win => win.contextId === context.id);
  return {
    items,
    context,
    windowId: live?.id ?? null,
    tabs: live ? await windowTree(live.id, false, persist) : context.tabs,
  };
}

// A window's tabs and groups as its context should hold them: without the unused blank tab of an empty context, and with
// one active tab. `tree` is every tab.
async function liveContext(windowId) {
  const tree = await windowTree(windowId);
  const unused = await unusedBlankTab(windowId, tree);
  const used = unused ? pruneTree(tree, id => id !== unused.id) : tree;
  const activeId = (used.find(tab => tab.active) ?? used[0])?.id;
  const live = {
    tabs: used.map(tab => ({...tab, active: tab.id === activeId})),
    groups: used.some(tab => tab.groupId) ? await windowGroups(windowId) : [],
  };
  return {tree, live};
}

// The context with its window's tabs, as saved by the user: without the mark of auto-saved tabs (see auto-save.js).
async function capture(context, windowId, {isAuto = false} = {}) {
  const {tree, live} = await liveContext(windowId);
  const {tabs: marked, groups} = await completeReturnedTree(windowId, context, live);
  const tabs = marked.map(({autoSaved: _, ...node}) => node);
  const {groups: _, ...rest} = context;
  let snapshot = {
    ...rest,
    ...(groups.length && {groups}),
    savedAt: new Date().toISOString(),
    tabs,
  };
  if (!isAuto) snapshot = await withTabsElsewhere(windowId, context, snapshot);
  await followWindow(windowId, context, tree, {isAuto});
  return {snapshot, browserTabs: tree, summary: {saved: true, tabs: snapshot.tabs.length}};
}

async function closeCapturedWindow(windowId, original, {name}, {isArchive = false} = {}) {
  // Firefox still lists a tab that was already closing when the tabs were saved.
  const current = (await browser.tabs.query({windowId})).filter(tab => !removedTabIds.has(tab.id));
  const same =
    current.length === original.length &&
    current.every(
      (tab, i) =>
        tab.id === original[i].tabId &&
        // A tab whose address was known all along may have started to load in the meantime.
        [original[i].url, withKnownAddresses([original[i]])[0].url].includes(treeUrl(tab.url)) &&
        tab.pinned === original[i].pinned &&
        tab.active === original[i].active &&
        tab.cookieStoreId === original[i].cookieStoreId,
    );
  invariant(same, "tabsChangedWhileSaving");
  // The palette in this window closes, so it does not cover the page's leave prompt.
  browser.runtime.sendMessage({windowClosing: windowId}).catch(() => {});
  const groups = await dissolveGroups(windowId, original);
  await rememberClosedGroups(groups, original);
  const regroup = async () => {
    if (!groups.length) return;
    await applyGroups(windowId, original, groups).catch(() => {});
    await forgetClosedGroupTabs(new Set(original.map(tab => tab.id))).catch(() => {});
  };
  // While a page's leave prompt is open, windows.remove waits for the answer, and after "Stay on page" it never
  // settles. Requests run one at a time, so the wait is bounded. A later "Leave" still closes the window, and the
  // context, already saved, is then parked.
  let timer;
  const closed = await Promise.race([
    browser.windows.remove(windowId).then(
      () => true,
      async error => {
        await regroup();
        throw error;
      },
    ),
    new Promise(resolve => {
      timer = setTimeout(() => resolve(false), WINDOW_CLOSE_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!closed) {
    await regroup();
    const notice = {name, ...(isArchive && {isArchive})};
    stillOpenNotices.set(windowId, notice);
    browser.runtime.sendMessage({windowStillOpen: windowId, ...notice}).catch(() => {});
  }
  if (isArchive) invariant(closed, "windowNotArchived", tabNames(original.filter(tab => tab.active)));
  invariant(closed, "windowNotClosed");
}

function boundWindow(windows, windowId) {
  const window = windows.find(win => win.id === windowId);
  invariant(window?.contextId, "unnamedWindow");
  return window;
}

async function createContextTab(node, windowId, index) {
  const options = {
    windowId,
    index,
    active: false,
    pinned: node.pinned,
  };
  if (node.url !== "about:newtab") options.url = openableUrl(node);
  if (!node.active && !node.pinned && /^https?:/.test(node.url)) {
    options.discarded = true;
    // A page title that is not known yet shows the URL until the page loads, so it is never taken for the name.
    options.title = savedPageTitle(node) ?? node.url;
  }
  if (node.cookieStoreId) options.cookieStoreId = node.cookieStoreId;
  const tab = await createInContainer(options);
  // The page may fail to load before Firefox knows its title.
  seedPageTitle(tab.id, node.url, savedPageTitle(node));
  try {
    await writeTabNode(tab.id, node);
    return tab;
  } catch (error) {
    await browser.tabs.remove(tab.id).catch(() => {});
    throw error;
  }
}

// Opens a context's saved tabs in a new window, or a blank tab when it has none. `keepFocus` leaves the window that is in
// front there. Without it, a new window comes to the front, whatever `focus` is.
async function openContext(context, windows, focus = true, keepFocus = false) {
  const existing = context.id && windows.find(win => win.contextId === context.id);
  if (existing) {
    if (focus) await browser.windows.update(existing.id, {focused: true});
    return existing.id;
  }

  const created = await openBlankWindow(!keepFocus);
  try {
    const opened = [];
    if (context.tabs.length) {
      const [placeholder] = await browser.tabs.query({windowId: created.id});
      let selected;
      const members = [];
      for (const [index, node] of context.tabs.entries()) {
        const tab = await createContextTab(node, created.id, index + 1);
        if (node.active) selected = tab.id;
        members.push({tabId: tab.id, groupId: node.groupId});
        opened.push({id: node.id, tabId: tab.id});
      }
      if (context.groups?.length) await applyGroups(created.id, members, context.groups);
      await forgetClosedGroupTabs(new Set(context.tabs.map(node => node.id)));
      if (selected !== undefined) await browser.tabs.update(selected, {active: true});
      await browser.tabs.remove(placeholder.id);
    }
    if (context.id) {
      await followWindow(created.id, context, opened, {isOpened: true});
      await browser.sessions.setWindowValue(created.id, WINDOW_KEY, context.id);
      const items = await contexts();
      if (Object.hasOwn(items, context.id)) {
        // If this fails, the next auto-save does it. A caller can save what it read before, so it gets the name too.
        await save(items, items[context.id]).catch(() => {});
        context.window = withWindow(items[context.id]).window;
      }
    }
    if (!context.tabs.length) {
      const [blank] = await windowTree(created.id);
      await browser.sessions.setWindowValue(created.id, BLANK_TAB_KEY, blank.id);
    }
    return created.id;
  } catch (error) {
    await browser.windows.remove(created.id).catch(() => {});
    throw error;
  }
}

// Opens a context that the user goes on with. The spare window that parking the last one left behind is not needed then.
async function reopenContext(context, windows, focus) {
  const windowId = await openContext(context, windows, focus);
  for (const win of await openWindows()) {
    if (win.id !== windowId && !win.contextId) await closeUnusedSpare(win.id).catch(() => {});
  }
  return windowId;
}

// Opens the saved tabs that parking the window would lose, in that window: each in its branch, and the others at the end.
async function openMissingTabs(windowId) {
  const win = boundWindow(await openWindows(), windowId);
  const context = contextById(await contexts(), win.contextId);
  await isCurrentWindow(windowId, context);
  const missing = await tabsParkingDrops(windowId, context);
  await closedTabsLeft(windowId);
  const members = [];
  for (const node of missing) {
    const tabs = await browser.tabs.query({windowId});
    const index = node.pinned ? tabs.filter(tab => tab.pinned).length : tabs.length;
    const {id} = await createContextTab({...node, active: false}, windowId, index);
    members.push({tabId: id, groupId: node.groupId});
  }
  if (members.some(({groupId}) => groupId)) await applyGroups(windowId, members, context.groups ?? []);
  await gatherBranches(windowId, new Set(missing.map(node => node.id))).catch(() => {});
  return {opened: missing.length};
}

async function markSpareWindow(windowId) {
  const [tab] = await windowTree(windowId);
  await browser.sessions.setWindowValue(windowId, SPARE_WINDOW_KEY, tab.id);
}

// Closes the window if parking made it and nothing was opened in it since. Tabs that were closed in a window can't be
// reopened once it is gone.
async function closeUnusedSpare(windowId) {
  const blankId = await browser.sessions.getWindowValue(windowId, SPARE_WINDOW_KEY);
  if (!blankId) return;
  const [tab, ...others] = await browser.tabs.query({windowId});
  if (others.length) return;
  const [node] = await windowTree(windowId);
  if (node.id !== blankId || !isUntouchedBlank(tab, node) || (await closedTabSessions(windowId)).length) return;
  await browser.windows.remove(windowId);
}

function namedContext(items, window, input) {
  const name = typeof input === "string" ? input.trim() : "";
  invariant(name && name.length <= 80, "nameLength");
  invariant(
    !Object.values(items).some(item => item.id !== window.contextId && item.name.toLowerCase() === name.toLowerCase()),
    "nameInUse",
  );
  return {...items[window.contextId], id: window.contextId ?? crypto.randomUUID(), name};
}

// Waits for the window's addresses before it is parked or switched away from. The user can close it meanwhile, so an
// auto-save comes first. Returns the contexts, read again after that.
async function contextsAfterWait(windowId, items) {
  let waited = false;
  await waitForAddresses(windowId, undefined, async () => {
    waited = true;
    await saveOpenContexts([windowId]).catch(() => {});
  });
  return waited ? contexts() : items;
}

// Firefox quits without any window, so a blank one opens when the last `count` are about to close.
async function openSpareWindow(count) {
  if ((await openWindows()).length > count) return null;
  const blank = await browser.windows.create({url: "about:blank"});
  await markSpareWindow(blank.id).catch(() => {});
  return blank;
}

async function park(named, window, before, drops) {
  const items = await contextsAfterWait(window.id, before);
  const context = {...named, ...items[named.id], name: named.name};
  await checkParkingDrops(window.id, context, drops);
  const {snapshot, browserTabs, summary} = await capture(context, window.id);
  await save(items, snapshot);
  if (window.contextId !== context.id) {
    await browser.sessions.setWindowValue(window.id, WINDOW_KEY, context.id);
  }
  const blank = await openSpareWindow(1);
  try {
    await closeCapturedWindow(window.id, browserTabs, context);
  } catch (error) {
    // The window may still close when the user answers its page's prompt, so keep Firefox's spare window then.
    if (blank && error.code !== "windowNotClosed") await browser.windows.remove(blank.id).catch(() => {});
    throw error;
  }
  return {id: snapshot.id, ...summary};
}

// The node with its stored parent, which can be a closed tab that is not in the tree (see
// readWindowTree), so that writing other fields does not detach the node from it.
async function withStoredParent(node, windowId) {
  if (removedTabIds.has(node.tabId)) return {...node, parentId: closedParents.get(node.id) ?? node.parentId};
  const stored = await readTabNode({id: node.tabId, windowId});
  return {...node, parentId: stored?.parentId ?? node.parentId};
}

async function modifyTab(params, changes) {
  const tree = await windowTree(params.windowId);
  const node = tree.find(tab => tab.id === params.tabId);
  invariant(node, "tabMissing");
  await writeTabNode(node.tabId, {...(await withStoredParent(node, params.windowId)), ...changes(tree, node)});
}

// Gives the tab the parent that `changes` returns, and moves it there in the strip with its branch.
async function reparentTab({windowId, tabId}, changes) {
  const before = await windowTree(windowId);
  await modifyTab({windowId, tabId}, changes);
  await keepShownParents(windowId, before, new Set([tabId, ...descendantIds(before, [tabId])]));
  await gatherBranches(windowId, new Set([tabId]));
}

async function liveTabTargets(windowId, tabIds, appearance = false) {
  invariant(Array.isArray(tabIds) && tabIds.length && tabIds.every(id => typeof id === "string"), "tabIdList");
  const byId = new Map((await windowTree(windowId, appearance)).map(tab => [tab.id, tab]));
  const targets = [...new Set(tabIds)].map(id => byId.get(id));
  invariant(targets.every(Boolean), "selectedTabMissing");
  return targets;
}

// Where a sibling right after the tab, or with "inside" its last child, goes in Firefox's tab strip: past the tab's whole
// branch, in its group.
function indexAfterBranch(tree, node, position = "after") {
  const end = Math.max(placementIndex(tree, node.id, position), tree.filter(tab => tab.pinned).length);
  return groupSlot(tree, end, node.groupId);
}

async function duplicateTabs({windowId, tabIds}) {
  const targets = await liveTabTargets(windowId, tabIds);
  for (const [position, source] of targets.entries()) {
    await closedTabsLeft(windowId);
    // Firefox keeps the copy in the source's group, and does not pin it.
    const tree = await windowTree(windowId);
    const copy = await browser.tabs.duplicate(source.tabId, {
      active: position === targets.length - 1,
      index: indexAfterBranch(tree, source),
    });
    copyPageTitle(source.tabId, copy.id);
    const id = crypto.randomUUID();
    try {
      await writeTabNode(copy.id, {
        ...source,
        id,
        folded: false,
        lastUsedAt: null,
        openedAt: openingTimes.get(copy.id) ?? Date.now(),
      });
    } catch (error) {
      await browser.tabs.remove(copy.id).catch(() => {});
      throw error;
    }
    if (tree.some(tab => tab.pinned)) await gatherBranches(windowId, new Set([id]));
  }
  return {duplicated: targets.length};
}

// Places a tab with its branch beside a target tab, or beside or inside a Firefox tab group.
async function placeTab({windowId, tabId, targetId, targetGroupId, position}) {
  invariant(["before", "after", "inside"].includes(position), "invalidPlacement");
  if (targetGroupId !== undefined) return placeTabAtGroup({windowId, tabId, targetGroupId, position});
  const tree = await windowTree(windowId);
  const byId = new Map(tree.map(tab => [tab.id, tab]));
  const node = byId.get(tabId);
  const target = byId.get(targetId);
  invariant(node && target, "placementTabMissing");
  validateParent(byId, tabId, targetId);
  if (position === "inside") validatePinnedParent(node, target);
  const parentId = allowedParent(byId, node, position === "inside" ? targetId : target.parentId);

  // Firefox's tab strip follows the tree: the tab moves with its branch to just before the target,
  // or after the target's branch ("after" as its next sibling, "inside" as its last child).
  // The other tab of a split view comes along with its branch, unless the tab goes to that tab or into its branch.
  const both = withSplits(tree, [node.id]);
  const isApart = !both.has(targetId);
  const ids = isApart ? both : new Set([node.id, ...descendantIds(tree, [node.id])]);
  const block = tree.filter(tab => ids.has(tab.id) && tab.pinned === node.pinned);
  const rest = tree.filter(tab => !block.includes(tab));
  const pinned = rest.filter(tab => tab.pinned).length;
  const at = placementIndex(rest, target.id, position);
  // The branch joins the target's Firefox tab group, or leaves its own when the target has none.
  const groupId = node.pinned ? undefined : target.groupId;
  const index = groupSlot(rest, node.pinned ? Math.min(at, pinned) : Math.max(at, pinned), groupId);
  const desired = [...rest.slice(0, index), ...block.map(tab => ({...tab, groupId})), ...rest.slice(index)];
  await reorderTabs(windowId, tree, desired, block);
  // Reordering a tab among the children of its closed parent keeps that parent, so they all go back under it when
  // it reopens.
  const storedParent = (await withStoredParent(node, windowId)).parentId;
  const reordered =
    position !== "inside" &&
    parentId === node.parentId &&
    (await withStoredParent(target, windowId)).parentId === storedParent;
  const reparented = !reordered && storedParent !== parentId;
  if (reparented) await writeMovedParent(windowId, node, parentId);
  const placed = isApart
    ? await placeSplitPartner(windowId, tree, node, reordered ? storedParent : parentId)
    : new Set([node.id, ...descendantIds(tree, [node.id])]);
  if (reparented || node.groupId !== groupId) await keepShownParents(windowId, tree, placed);
  if (position === "inside" && target.folded) {
    await writeOpenTabNode({...(await withStoredParent(target, windowId)), folded: false});
  }
  // In another group, or in none, the tab can find children that a group's edge kept apart from it. The children of
  // pinned tabs come after every pinned tab, in the order of their parents.
  if (node.groupId !== groupId || tree.some(tab => tab.pinned)) await gatherMoved(windowId, node, placed);
  return {};
}

// Stores a tab's node, unless the tab has closed. Returns whether it is open.
async function writeOpenTabNode(node) {
  try {
    await writeTabNode(node.tabId, node);
    return true;
  } catch (error) {
    if (await tabClosed(node)) return false;
    throw error;
  }
}

// Gives a tab that moved its new parent. If it closed meanwhile, it gets the parent when it reopens.
async function writeMovedParent(windowId, node, parentId) {
  if (await writeOpenTabNode({...node, parentId})) return;
  rememberClosedParent(node.id, parentId);
  movedClosedTabs.set(node.id, {windowId, parentId});
}

// Gathers the branch of a tab that moved, or, if that one closed meanwhile, the tabs that moved with it.
async function gatherMoved(windowId, node, placed) {
  await gatherBranches(windowId, (await tabClosed(node)) ? placed : new Set([node.id]));
}

// After a tab moved, gives the other tab of its split view the same stored parent, which can be closed, if both showed
// the same one before. Otherwise that one keeps its own: it only comes along in the strip. Returns the IDs of the tabs
// that changed their place in the tree, with their branches.
async function placeSplitPartner(windowId, tree, node, parentId) {
  const partner = splitPartner(tree, node);
  const isSibling = partner && partner.parentId === node.parentId;
  // A group's edge can hide the stored parent, which would come back when the tab leaves the group.
  if (isSibling && (await withStoredParent(partner, windowId)).parentId !== parentId) {
    await writeMovedParent(windowId, partner, parentId);
  }
  const placed = isSibling ? [node.id, partner.id] : [node.id];
  return new Set([...placed, ...descendantIds(tree, placed)]);
}

async function closeTabs(params) {
  invariant(Array.isArray(params.tabIds) && params.tabIds.every(id => typeof id === "string"), "tabIdList");
  const ids = new Set(params.tabIds);
  const {items, context, windowId: liveId, tabs} = await contextTabTree(params);
  const parked = liveId === null;
  const contextId = parked ? context.id : await browser.sessions.getWindowValue(liveId, WINDOW_KEY);
  const known = parked ? {tabs} : await closingTabs(liveId, tabs, (await contexts())[contextId]);
  const tree = known.tabs;
  const branchRoots =
    params.includeDescendants === true
      ? new Set(ids)
      : new Set(
          tree.filter(tab => params.includeFoldedBranches === true && tab.folded && ids.has(tab.id)).map(tab => tab.id),
        );
  const descendants = descendantIds(tree, branchRoots);
  for (const id of descendants) ids.add(id);
  const targets = tree.filter(tab => ids.has(tab.id));
  if (!targets.length) return {closed: 0};

  if (parked) {
    const {remaining} = partitionTree(tree, [...ids], false);
    const activeId = remaining.find(tab => tab.active)?.id ?? remaining[0]?.id;
    const {groups: saved, ...rest} = context;
    const groups = groupsOf(remaining, saved);
    await save(items, {
      ...rest,
      ...(groups.length && {groups}),
      tabs: remaining.map(tab => ({...tab, active: tab.id === activeId})),
      savedAt: new Date().toISOString(),
    });
    await forgetUnopenedTabs(ids);
    return {closed: targets.length};
  }

  const undoable = params.undoable === true;
  const branchTabs = targets.filter(tab => undoable || branchRoots.has(tab.id) || descendants.has(tab.id));
  const canUndo = undoable || descendants.size > 0;
  const groups = targets.some(tab => tab.groupId) ? [...known.groups, ...(await windowGroups(liveId))] : [];
  const unused = await unusedBlankTab(liveId, tree);
  const recorded = canUndo || params.record === true;
  const earlier = recorded ? new Set((await closedTabSessions(liveId)).map(tab => tab.sessionId)) : null;
  const earlierWindows = canUndo ? new Set(await closedWindowSessions()) : null;
  for (const tab of targets) rememberClosedParent(tab.id, (await withStoredParent(tab, liveId)).parentId);

  const dissolved = targets.some(tab => tab.groupId) ? await dissolveGroups(liveId, targets) : [];
  await browser.tabs.remove(targets.map(tab => tab.tabId));
  const live = await browser.windows.get(liveId).catch(() => null);
  const remaining = new Set(live ? (await browser.tabs.query({windowId: liveId})).map(tab => tab.id) : []);
  const closed = new Set(targets.filter(tab => !remaining.has(tab.tabId)).map(tab => tab.id));
  // Children of a closed pinned tab.
  if (remaining.size && targets.some(tab => tab.pinned)) {
    const {remaining: left} = partitionTree(tree, [...closed], false);
    await gatherBranches(liveId, orphans(tree, left)).catch(() => {});
  }
  await rememberClosedGroups(
    dissolved,
    targets.filter(tab => closed.has(tab.id)),
  );
  // Only closing a branch that is the whole window, which Undo close branch covers, empties the context. After any other
  // close, also of a group, the saved tabs can be the only copy, so they stay.
  const covered = descendants.size > 0 && targets.length === tree.length;
  const empties = Boolean(contextId) && !remaining.size && covered;
  const id = crypto.randomUUID();
  const record = async tabs => {
    const back = tabs.filter(tab => closed.has(tab.id) && tab !== unused);
    const windowsBefore = live ? null : earlierWindows;
    return back.length
      ? closeRecord(id, canUndo, liveId, contextId, tree, back, closed, earlier, windowsBefore, groups, empties)
      : null;
  };
  // Undo also makes Firefox forget the closed window, so it brings back every tab that closed with it.
  const branch = canUndo && (await record(remaining.size ? branchTabs : targets));
  if (branch) await browser.storage.local.set({[BRANCH_UNDO_KEY]: branch});
  // After the records, which follow the group when tabs that stayed make it again.
  if (dissolved.length && closed.size < targets.length) {
    await applyGroups(
      liveId,
      targets.filter(tab => !closed.has(tab.id)),
      dissolved,
    );
  }
  if (empties) {
    const live = tree.filter(tab => tab !== unused);
    await emptyContext(contextId, live, groups, known.gone);
  }
  // The caller keeps this record of everything that closed, and can undo with it.
  return {closed: closed.size, ...(params.record === true && {record: await record(targets)})};
}

async function unloadTabs({windowId, tabIds}) {
  invariant(Array.isArray(tabIds) && tabIds.every(id => typeof id === "string"), "tabIdList");
  const selection = new Set(tabIds);
  const tree = await windowTree(windowId, true);
  const targets = tree.filter(tab => selection.has(tab.id) && !tab.active && !tab.discarded);
  if (!targets.length) return {unloaded: 0, skipped: selection.size};

  await browser.tabs.discard(targets.map(tab => tab.tabId));
  const discarded = new Set((await browser.tabs.query({windowId, discarded: true})).map(tab => tab.id));
  const unloaded = targets.filter(tab => discarded.has(tab.tabId)).length;
  return {unloaded, skipped: selection.size - unloaded};
}

async function reloadTabs({windowId, tabIds}) {
  const targets = await liveTabTargets(windowId, tabIds);
  for (const tab of targets) await browser.tabs.reload(tab.tabId);
  return {reloaded: targets.length};
}

async function muteTabs({windowId, tabIds, muted}) {
  invariant(typeof muted === "boolean", "mutedBoolean");
  const targets = (await liveTabTargets(windowId, tabIds, true)).filter(tab => tab.muted !== muted);
  for (const tab of targets) await browser.tabs.update(tab.tabId, {muted});
  return {changed: targets.length};
}

async function paletteTabs(windowId, all, recent, includeNotes, includeUnnamed = false) {
  const windows = await openWindows();
  const current = windows.find(win => win.id === windowId);
  invariant(current, "windowNotFound");
  const items = await contexts();
  const sources = all
    ? [
        ...windows.filter(win => includeUnnamed || win.contextId || win === current),
        ...Object.values(items)
          .filter(context => !windows.some(win => win.contextId === context.id))
          .map(context => ({contextId: context.id, id: null})),
      ]
    : [current];
  const groups = await Promise.all(
    sources.map(async ({id, contextId}) => {
      const context = items[contextId];
      const tabs = id === null ? context.tabs : await windowTree(id, true);
      return tabs.map(
        ({
          id: tabId,
          parentId,
          title,
          url,
          active,
          pinned,
          favIconUrl,
          lastUsedAt,
          note,
          openedAt,
          discarded,
          muted,
          audible,
          label,
          pageTitle,
          folded,
          groupId,
          splitId,
          cookieStoreId,
          failed,
        }) => ({
          tabId,
          parentId: parentId ?? null,
          title: label || title,
          pageTitle: id === null ? savedPageTitle({title, label, pageTitle, url}) : pageTitle,
          label: label || null,
          url,
          active,
          pinned: pinned === true,
          folded: folded === true,
          group: isGroupPage(url),
          favIconUrl: favIconUrl ?? null,
          lastUsedAt,
          openedAt,
          discarded: id !== null && discarded,
          muted: id !== null && muted,
          audible: id !== null && audible,
          ...(failed && {failed}),
          windowId: id,
          contextId,
          ...(groupId && {groupId}),
          ...(splitId && {splitId}),
          ...(cookieStoreId && {cookieStoreId}),
          contextName: context?.name ?? null,
          ...(includeNotes ? {note: note ?? ""} : {}),
        }),
      );
    }),
  );
  const tabs = groups.flat();
  if (!recent) return tabs;
  return tabs.filter(tab => tab.lastUsedAt > 0).sort((a, b) => compareUses(a.lastUsedAt, b.lastUsedAt));
}

async function recentlyClosedTabs() {
  const sessions = await browser.sessions.getRecentlyClosed({});
  return sessions
    .filter(({tab}) => tab?.sessionId && !tab.incognito)
    .sort((a, b) => b.lastModified - a.lastModified)
    .slice(0, CLOSED_TAB_LIMIT)
    .map(({lastModified, tab: {sessionId, title, url}}) => ({
      sessionId,
      title: title || url || "Untitled tab",
      url: url ?? null,
      closedAt: lastModified,
    }));
}

// Closed windows are skipped: they hold whole contexts, not a tab of this one. Of tabs closed in the same millisecond,
// the one that closed last has the highest session ID: Firefox lists it last, while Chrome, which knows only the
// second, lists it first. In Chrome, any window can reopen a tab whose window is gone, which has window 0. The window's own
// tabs come before those.
async function latestClosedTab(windowId) {
  const closed = (await browser.sessions.getRecentlyClosed({}))
    .filter(({tab}) => tab?.sessionId && !tab.incognito && [windowId, 0].includes(tab.windowId))
    .sort(
      (a, b) =>
        (b.tab.windowId === windowId) - (a.tab.windowId === windowId) ||
        b.lastModified - a.lastModified ||
        b.tab.sessionId - a.tab.sessionId,
    );
  invariant(closed.length, "noClosedTab");
  return {lastModified: closed[0].lastModified, ...closed[0].tab};
}

async function restoreClosedTab(sessionId, windowId) {
  invariant(typeof sessionId === "string" && sessionId, "closedSessionId");
  const sessions = await browser.sessions.getRecentlyClosed({});
  const matches = sessions.filter(({tab, window}) => tab?.sessionId === sessionId || window?.sessionId === sessionId);
  invariant(matches.length === 1 && matches[0].tab && !matches[0].tab.incognito, "closedTabUnavailable");
  const closed = matches[0].tab;
  // Chrome reopens a tab whose window is gone in any window, which can be another context's, so the Chrome build
  // brings it to the one that asked. An auto-save waits for this request, so it never stores the tab in that other context.
  const {tab} = await (closed.windowIsGone && windowId !== undefined
    ? browser.sessions.restore(sessionId, windowId)
    : browser.sessions.restore(sessionId));
  // Firefox gives the tab its node back, Chrome forgets it.
  if (closed.nodeIsLost) await rejoinSavedTab(tab.id, tab.windowId, closed).catch(() => {});
  await browser.windows.update(tab.windowId, {focused: true});
  return {windowId: tab.windowId, tabId: tab.id};
}

// A reopened tab without a node is the saved tab of the window's context with its address and title, if exactly one such
// tab isn't open. It gets its place, name and note back, and is not saved a second time.
async function rejoinSavedTab(tabId, windowId, {url, title}) {
  if ((await readTabNode({id: tabId, windowId}))?.id) return;
  const contextId = await browser.sessions.getWindowValue(windowId, WINDOW_KEY);
  const order = (contextId && (await contexts())[contextId]?.tabs) || [];
  const open = await openTabNodeIds();
  const same = order.filter(node => node.url === url && savedPageTitle(node) === title && !open.has(node.id));
  if (same.length !== 1) return;
  await writeLostNode(tabId, same[0]);
  await placeBack(windowId, {order, tabs: same}, new Set([same[0].id]));
}

// A tab counts as viewed until it closes when it was the current one.
const CURRENT_WHEN_CLOSED_MS = 500;

// Reopens the tab closed last in the window. Firefox shows every tab that it reopens, so when this one was not the
// current one as it closed, the tab the user views is shown again.
async function reopenLatestTab(windowId) {
  const {sessionId, lastModified, lastAccessed} = await latestClosedTab(windowId);
  const [viewed] = await browser.tabs.query({windowId, active: true});
  const {tabId, ...result} = await restoreClosedTab(sessionId, windowId);
  if (viewed && lastModified - lastAccessed > CURRENT_WHEN_CLOSED_MS) await showViewedAgain(viewed, tabId);
  return result;
}

// Shows the tab viewed before the current one, in the same window only, like Firefox's Ctrl+Tab. Two tabs have the same
// time when one was left as the other was shown, so Firefox's own time decides between them.
async function showPreviousTab(windowId) {
  const tree = await windowTree(windowId);
  const native = new Map((await browser.tabs.query({windowId})).map(tab => [tab.id, tab]));
  const accessed = tab => native.get(tab.tabId).lastAccessed ?? 0;
  const order = new Map([...views].map((id, index) => [id, index]));
  const place = tab => order.get(tab.id) ?? -1;
  const [previous] = tree
    .filter(tab => !tab.active && tab.lastUsedAt > 0 && native.has(tab.tabId) && !native.get(tab.tabId).hidden)
    .sort((a, b) => place(b) - place(a) || compareUses(a.lastUsedAt, b.lastUsedAt) || accessed(b) - accessed(a));
  invariant(previous, "noPreviousTab");
  await browser.tabs.update(previous.tabId, {active: true});
  return {};
}

async function revealTab({windowId, contextId, tabId}) {
  const windows = await openWindows();
  const context = contextId ? contextById(await contexts(), contextId) : null;
  const existing = windows.find(win => (context ? win.contextId === contextId : win.id === windowId));
  if (!existing) {
    invariant(
      context?.tabs.some(tab => tab.id === tabId),
      "tabMissing",
    );
  }
  const id = existing?.id ?? (await reopenContext(context, windows, false));
  const tab = (await windowTree(id)).find(item => item.id === tabId);
  invariant(tab, "tabMissing");
  await browser.tabs.update(tab.tabId, {active: true});
  await browser.windows.update(id, {focused: true});
  return {windowId: id};
}

// Reads one tab of an open or parked context and, if `changes` is given, stores its fields changed by it.
async function editTabNode({windowId, contextId, tabId}, changes) {
  const {items, context, windowId: liveId, tabs} = await contextTabTree({contextId, windowId});
  const tab = tabs.find(node => node.id === tabId);
  invariant(tab, "tabMissing");
  if (!changes) return tab;
  const parked = liveId === null;
  const changed = await changes(parked ? tab : withEarlierTitles([tab])[0], parked);
  if (parked) {
    const edited = tabs.map(node => (node === tab ? {...node, ...changed} : node));
    await save(items, {...context, tabs: edited, savedAt: new Date().toISOString()});
  } else {
    await writeTabNode(tab.tabId, {...(await withStoredParent(tab, liveId)), ...changed});
    checkReturnedContexts();
  }
  return tab;
}

async function tabNote(params, writing) {
  const {note} = params;
  if (writing) {
    invariant(typeof note === "string" && note.length <= 10000, "noteLength");
  }
  const tab = await editTabNode(params, writing && (() => ({note})));
  return {note: writing ? note : (tab.note ?? "")};
}

async function contextNote(params, writing) {
  const {note} = params;
  if (writing) {
    invariant(typeof note === "string" && note.length <= 10000, "noteLength");
  }
  const items = await contexts();
  const context = contextById(items, params.contextId);
  if (!writing) return {note: context.note ?? ""};
  const {note: _, ...rest} = context;
  await save(items, note ? {...rest, note} : rest);
  return {note};
}

// A blank name, or the page title itself (the URL while it is unknown), removes the name so the tab follows its page
// title again. A group page's name is its page title, so renaming one changes the page, and it cannot be blank.
async function nameTab(params) {
  invariant(typeof params.name === "string", "tabNameLength");
  let name = params.name.trim().toWellFormed();
  await editTabNode(params, async (tab, parked) => {
    const pageTitle = parked ? savedPageTitle(tab) : tab.pageTitle;
    const isPageTitle = pageTitle ? name === pageTitle : isUrlTitle(name, tab.url);
    // Page titles and imported names can be longer than a new name may be.
    invariant(name.length <= 200 || isPageTitle || name === tab.label, "tabNameLength");
    if (isGroupPage(tab.url)) {
      invariant(name, "groupPageNameRequired");
      if (parked) return {url: groupPageUrl(name), label: null, title: name, pageTitle: name};
      const renamed = groupPageName(tab.url) === name || (await renameGroupTab(tab.tabId, name));
      return {label: renamed ? null : name};
    }
    if (isPageTitle) name = "";
    if (!parked) return {label: name || null};
    // A parked tab has no window to read its page title from, so its saved title follows the name. Without a known
    // page title, a removed name leaves the URL until the tab is opened again.
    return {label: name || null, title: name || pageTitle || tab.url, ...(pageTitle && {pageTitle})};
  });
  return {name};
}

// Every open tab outside private windows, for the "Your tabs" page: where it is, what it shows, and when it opened.
async function openTabOverview() {
  const tabs = (await browser.tabs.query({})).filter(tab => !tab.incognito && !removedTabIds.has(tab.id));
  const stored = await readTabNodes(tabs);
  tabs.forEach(learnPageTitle);
  const pages = tabs.map((tab, index) => ({id: stored[index]?.id, tabId: tab.id, url: tab.url, pageTitle: tab.title}));
  await learnSavedTitles(pages);
  const titles = withEarlierTitles(pages.map(page => ({...page, title: page.pageTitle})));
  return tabs.map((tab, index) => ({
    windowId: tab.windowId,
    url: tab.url,
    title: titles[index].title,
    ...(titles[index].failed && {failed: true}),
    discarded: tab.discarded === true,
    openedAt:
      (Object.hasOwn(stored[index] ?? {}, "openedAt") ? stored[index].openedAt : openingTimes.get(tab.id)) ?? null,
  }));
}

async function followsMovedTabs({follow, targetWindowId}) {
  if (typeof follow === "boolean") return follow;
  const preferences = await browser.storage.local.get("followMovedTabs.v1");
  return targetWindowId === undefined && preferences["followMovedTabs.v1"] === true;
}

async function dispatch({v, method, params = {}} = {}) {
  invariant(v === 1, "apiVersion");
  switch (method) {
    case "palette.usage":
      return await usageFor(COMMAND_USAGE_KEY);
    case "palette.notice": {
      const notice = stillOpenNotices.get(params.windowId);
      stillOpenNotices.delete(params.windowId);
      return notice ?? null;
    }
    case "container.lost":
      return takeLostContainers(params.windowId);
    case "first-run.set":
      return await setFirstRun(params);
    case "palette.command-used":
      return await rememberPaletteCommand(params.commandId);
    case "palette.tabs":
      return await paletteTabs(
        params.windowId,
        params.all === true || params.recent === true,
        params.recent === true,
        params.includeNotes === true,
        params.includeUnnamed === true,
      );
    case "tab.note.get":
    case "tab.note.set":
      invariant(params.contextId || Number.isInteger(params.windowId), "contextOrWindow");
      return await tabNote(params, method === "tab.note.set");
    case "tab.name.set":
      invariant(params.contextId || Number.isInteger(params.windowId), "contextOrWindow");
      return await nameTab(params);
    case "tab.closed.list":
      return await recentlyClosedTabs();
    case "tab.closed.restore":
      return params.latest === true
        ? await reopenLatestTab(params.windowId)
        : await restoreClosedTab(params.sessionId, params.windowId);
    case "branch.undo":
      return await undoClosedBranch(params.record);
    case "tab.reveal":
      return await revealTab(params);
    case "tree.get":
      return await windowTree(params.windowId, params.appearance === true);
    case "context.get": {
      return contextById(await contexts(), params.contextId);
    }
    case "tab.overview":
      return await openTabOverview();
    case "window.list":
      return await openWindows();
    case "context.list": {
      const [windows, items, usage, openTabs] = await Promise.all([
        openWindows(),
        contexts(),
        usageFor(CONTEXT_USAGE_KEY),
        browser.tabs.query({}),
      ]);
      // An open context counts the tabs in its window, as its preview lists them; a parked one its saved tabs.
      const liveCount = id => openTabs.filter(tab => tab.windowId === id && !removedTabIds.has(tab.id)).length;
      // Of several windows with the same context, the one that asks counts.
      const asking = windows.filter(win => win.id === params.windowId);
      return await Promise.all(
        Object.values(items).map(async ({tabs, ...context}) => {
          const windowId = [...asking, ...windows].find(win => win.contextId === context.id)?.id ?? null;
          return {
            ...context,
            note: context.note ?? "",
            tabs: windowId === null ? tabs.length : liveCount(windowId),
            windowId,
            older: windowId !== null && (await isOlderWindow(windowId, {...context, tabs})),
            drops: windowId === null ? [] : await parkingDropTitles(windowId, {...context, tabs}),
            archive: await archivePlan(windows, {...context, tabs}, params.windowId),
            lastUsedAt: usage[context.id] ?? tabs.reduce((latest, tab) => Math.max(latest, tab.lastUsedAt ?? 0), 0),
          };
        }),
      );
    }
    case "context.note.get":
    case "context.note.set":
      return await contextNote(params, method === "context.note.set");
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
      invariant(!windows.some(win => win.contextId === context.id), "deleteOpenContext");
      invariant(context.tabs.length === params.expectedTabs, "savedTabCountChanged");
      delete items[context.id];
      delete usage[context.id];
      await browser.storage.local.set({[DATA_KEY]: items, [CONTEXT_USAGE_KEY]: usage});
      Drafts.forgetContext(context);
      await forgetEmptiedContexts(item => item.contextId === context.id);
      return {id: context.id};
    }
    case "context.archive":
      return await archiveContext(params);
    case "archive.list":
      return await listArchive();
    case "archive.restore":
      return await restoreArchived(params);
    case "archive.delete":
      return await deleteArchived(params);
    case "archive.tab.open":
      return await openArchivedTab(params);
    case "context.bind": {
      const items = await contexts();
      const windows = await openWindows();
      const win = windows.find(item => item.id === params.windowId);
      invariant(win, "windowNotFound");
      const context = namedContext(items, win, params.name);
      // Saving an older window would replace what its context has. It only gets the name.
      if (context.tabs?.length && !(await isCurrentWindow(win.id, context))) {
        await save(items, context);
        return {id: context.id, name: context.name, saved: true, tabs: context.tabs.length};
      }
      const {snapshot, summary} = await capture(context, win.id);
      await save(items, snapshot);
      await browser.sessions.setWindowValue(win.id, WINDOW_KEY, snapshot.id);
      if (win.focused) await rememberContextUse(snapshot.id, Date.now());
      return {id: snapshot.id, name: snapshot.name, ...summary};
    }
    case "context.create": {
      const items = await contexts();
      const context = {...namedContext(items, {}, params.name), tabs: []};
      const created = await browser.windows.create({focused: true});
      try {
        await browser.sessions.setWindowValue(created.id, WINDOW_KEY, context.id);
        const [start, ...others] = await windowTree(created.id);
        if (!others.length && isBlankTab(start)) {
          await browser.sessions.setWindowValue(created.id, BLANK_TAB_KEY, start.id);
        }
        const {snapshot} = await capture(context, created.id);
        await save(items, snapshot);
      } catch (error) {
        await browser.windows.remove(created.id).catch(() => {});
        throw error;
      }
      await rememberContextUse(context.id, Date.now());
      return {id: context.id, name: context.name, windowId: created.id};
    }
    case "context.park": {
      const items = await contexts();
      const windows = await openWindows();
      const win = windows.find(item => item.id === params.windowId);
      invariant(win, "windowNotFound");
      if (params.contextId !== undefined) {
        invariant(win.contextId === params.contextId, "windowContextChanged");
      }
      if (params.name === undefined) boundWindow(windows, win.id);
      const context =
        params.name === undefined ? contextById(items, win.contextId) : namedContext(items, win, params.name);
      return await park(context, win, items, params.drops);
    }
    case "context.open-missing":
      return await openMissingTabs(params.windowId);
    case "context.save":
    case "context.switch": {
      let items = await contexts();
      const windows = await openWindows();
      const windowId =
        params.windowId ??
        (method === "context.switch"
          ? (await browser.windows.getLastFocused({windowTypes: ["normal"]})).id
          : undefined);
      const win = boundWindow(windows, windowId);
      if (method === "context.switch" && params.contextId !== win.contextId) {
        items = await contextsAfterWait(win.id, items);
      }
      const context = contextById(items, win.contextId);
      if (method === "context.save" || params.contextId !== win.contextId) {
        await checkParkingDrops(win.id, context, params.drops);
      }
      const {snapshot: captured, browserTabs, summary} = await capture(context, win.id);
      // The window can close while the other context opens. The context is saved with its name all the same.
      const snapshot = withWindow(captured);
      if (method === "context.save") {
        await save(items, snapshot);
        return {id: context.id, ...summary};
      }
      const target = contextById(items, params.contextId);
      const targetWindowId = await openContext(target, windows);
      await save(items, snapshot);
      if (targetWindowId !== win.id) {
        // The target window is in front, so the leave prompt that kept this window open could go unseen. A window
        // that had focus during the wait was seen, and the user may have moved on, so it stays where it is.
        let seen = false;
        const watch = focused => {
          if (focused === win.id) seen = true;
        };
        browser.windows.onFocusChanged.addListener(watch);
        try {
          await closeCapturedWindow(win.id, browserTabs, context);
        } catch (error) {
          if (error.code === "windowNotClosed" && !seen) {
            await browser.windows.update(win.id, {focused: true}).catch(() => {});
          }
          throw error;
        } finally {
          browser.windows.onFocusChanged.removeListener(watch);
        }
      }
      return {windowId: targetWindowId, ...summary};
    }
    case "context.open": {
      const context = contextById(await contexts(), params.contextId);
      return {windowId: await reopenContext(context, await openWindows())};
    }
    case "tab.open": {
      await closedTabsLeft(params.windowId);
      const tree = await windowTree(params.windowId);
      invariant(canReopen(params.url), "unsupportedUrl");
      const previous = tree.find(node => node.id === params.afterId);
      invariant(!params.afterId || previous, "tabMissing");
      const parentId = previous ? previous.parentId : params.parentId;
      const parent = tree.find(node => node.id === parentId);
      invariant(!parentId || parent, "parentNotFound");
      const options = {windowId: params.windowId, active: params.active !== false};
      if (params.containerId !== undefined) {
        invariant(await containerExists(params.containerId), "containerMissing");
        options.cookieStoreId = params.containerId;
      }
      const anchor = previous ?? parent;
      const groupId = anchor?.groupId;
      if (anchor) options.index = indexAfterBranch(tree, anchor, previous ? "after" : "inside");
      if (params.url !== "about:newtab") options.url = openableUrl(params);
      if (parent) options.openerTabId = parent.tabId;
      const tab = await browser.tabs.create(options);
      rememberAddress(tab.id, options.url);
      const id = crypto.randomUUID();
      await writeTabNode(tab.id, {
        id,
        parentId: parent?.id ?? null,
        folded: false,
        openedAt: openingTimes.get(tab.id) ?? Date.now(),
      });
      if (tree.some(node => node.groupId)) {
        await applyGroups(params.windowId, [{tabId: tab.id, groupId}], await windowGroups(params.windowId));
      }
      if (!previous && parent?.folded) {
        await writeTabNode(parent.tabId, {...(await withStoredParent(parent, params.windowId)), folded: false});
      }
      if (tree.some(node => node.pinned)) await gatherBranches(params.windowId, new Set([id]));
      return {id, tabId: tab.id};
    }
    case "tab.close":
      return await closeTabs(params);
    case "tab.duplicate":
      return await duplicateTabs(params);
    case "tab.reopen-in-container":
      return await reopenInContainer(params);
    case "tab.unload":
      return await unloadTabs(params);
    case "tab.reload":
      return await reloadTabs(params);
    case "tab.mute":
      return await muteTabs(params);
    case "tab.move":
      return await withoutUnusedBlank(await moveTabs(params, await followsMovedTabs(params)));
    case "tab.focus": {
      const node = (await windowTree(params.windowId)).find(tab => tab.id === params.tabId);
      invariant(node, "tabMissing");
      await browser.tabs.update(node.tabId, {active: true});
      return {};
    }
    case "tab.previous":
      return await showPreviousTab(params.windowId);
    case "tab.pin": {
      invariant(typeof params.pinned === "boolean", "pinnedBoolean");
      const targets = await liveTabTargets(params.windowId, params.tabIds ?? [params.tabId]);
      for (const tab of targets) {
        if (tab.pinned === params.pinned) continue;
        await browser.tabs.update(tab.tabId, {pinned: params.pinned}).catch(async error => {
          if (!(await tabClosed(tab))) throw error;
        });
      }
      await gatherBranches(params.windowId, new Set(targets.map(tab => tab.id)));
      return {};
    }
    case "tab.fold":
      invariant(typeof params.folded === "boolean", "foldedBoolean");
      await modifyTab(params, () => ({folded: params.folded}));
      return {};
    case "tab.place":
      return await placeTab(params);
    case "group.list":
      return await windowGroups(params.windowId);
    case "group.create":
      return await createGroup(params);
    case "group.add":
      return await addToGroup(params);
    case "group.remove":
      return await removeFromGroup(params);
    case "group.update":
      return await updateGroup(params);
    case "group.ungroup":
      return await ungroup(params);
    case "group.close":
      return await closeGroup(params);
    case "group.move":
      return await withoutUnusedBlank(await moveGroup(params, await followsMovedTabs(params)));
    case "group.place":
      return await placeGroup(params);
    case "group.note.get":
    case "group.note.set":
      return await groupNote(params, method === "group.note.set");
    case "tab.reparent":
      await reparentTab(params, (tree, node) => {
        const parentId = params.parentId ?? null;
        const byId = new Map(tree.map(tab => [tab.id, tab]));
        validateParent(byId, node.id, parentId);
        validatePinnedParent(node, byId.get(parentId));
        invariant(!parentId || byId.get(parentId).groupId === node.groupId, "actionAcrossGroups");
        return {parentId};
      });
      return {};
    default:
      throw contextTreeError("unknownMethod");
  }
}

function request(message) {
  return serialize(async () => {
    try {
      const result = await dispatch(message);
      await recordAnalytics(message.method);
      await noteFirstRunRequest(message.method, message.params ?? {}, result).catch(() => {});
      return {ok: true, result};
    } catch (error) {
      return errorReply(error);
    }
  });
}

const BRIDGE_KEY = "bridge.v1";
const BRIDGE_RETRY_SECONDS = [1, 2, 5, 10, 30];
// States in which trying again cannot help until the user updates one side.
const BRIDGE_FINAL_STATES = new Set(["hostOutdated", "extensionOutdated"]);
let bridgeState = {state: "off"};
let bridgeRetry;
let bridgeFailures = 0;
// The command that starts the host that last said hello, if it told.
let bridgeProgram;
// How often the connection was turned off. Whatever waits for something meanwhile compares it before it goes on.
let bridgeOffs = 0;
let bridgeSaved = Promise.resolve();
// Ends the attempt to connect that is in progress, for the one who waits for its result.
let stopConnecting;

function setBridgeState(state) {
  bridgeState = bridgeProgram ? {...state, program: bridgeProgram} : state;
  bridgeConnected = state.state === "connected";
  browser.runtime.sendMessage({bridgeState}).catch(() => {});
}

// A failed connection: the reply for whoever asked, and the state Settings shows.
function bridgeFailure(state, reply) {
  return {state, reply};
}

// Firefox reports a missing manifest and one that does not list this extension's ID with the same
// terse error, so spell out both causes and the fix.
function bridgeError(message) {
  if (!message?.includes("No such native application")) return bridgeFailure("failed", {ok: false, error: message});
  // Installing the host puts it in the default folder.
  bridgeProgram = undefined;
  return bridgeFailure(
    "notInstalled",
    errorReply(
      contextTreeError("hostNotFound", HOST_MANIFEST, browser.runtime.id, HOST_INSTALL, HOST_SETUP, HOST_DOCTOR),
    ),
  );
}

async function bridgeEnabled() {
  // What is stored may be about to be replaced.
  await bridgeSaved.catch(() => {});
  return (await browser.storage.local.get(BRIDGE_KEY))[BRIDGE_KEY]?.enabled;
}

// Saves one after the other, so that the user's last choice is the one that stays.
function saveBridgeEnabled(enabled) {
  const save = () => browser.storage.local.set({[BRIDGE_KEY]: {enabled}});
  bridgeSaved = bridgeSaved.then(save, save);
  return bridgeSaved;
}

// After a failed start or a lost host, tries again with a growing delay while the connection is on.
async function scheduleBridgeRetry(state) {
  clearTimeout(bridgeRetry);
  bridgeRetry = undefined;
  const offs = bridgeOffs;
  const enabled = await bridgeEnabled();
  if (offs !== bridgeOffs || nativePort) return;
  // Another failed attempt may have set one meanwhile.
  clearTimeout(bridgeRetry);
  if (BRIDGE_FINAL_STATES.has(state.state) || enabled !== true) return setBridgeState(state);
  const seconds = BRIDGE_RETRY_SECONDS[Math.min(bridgeFailures, BRIDGE_RETRY_SECONDS.length - 1)];
  bridgeFailures++;
  setBridgeState({...state, retryAt: Date.now() + seconds * 1000});
  bridgeRetry = setTimeout(() => {
    bridgeRetry = undefined;
    connectBridge().catch(() => {});
  }, seconds * 1000);
}

function connectBridge() {
  if (nativePort) return nativeConnection;
  clearTimeout(bridgeRetry);
  bridgeRetry = undefined;

  let port;
  try {
    port = browser.runtime.connectNative(HOST);
  } catch (error) {
    const {state, reply} = bridgeError(error.message);
    void scheduleBridgeRetry({state, error: reply.error, code: reply.code, params: reply.params});
    return Promise.resolve(reply);
  }

  nativePort = port;
  setBridgeState({state: "starting"});
  nativeConnection = new Promise(resolve => {
    let ready = false;
    let protocol;
    stopConnecting = () => {
      clearTimeout(timeout);
      resolve({ok: true});
    };
    const timeout = setTimeout(() => {
      fail(
        bridgeFailure(
          "failed",
          errorReply(contextTreeError("hostDidNotStart", hostCommand(HOST_DOCTOR, bridgeProgram))),
        ),
      );
      port.disconnect();
    }, 6000);

    function disconnected() {
      clearTimeout(timeout);
      if (nativePort === port) {
        nativePort = undefined;
        nativeConnection = undefined;
        bridgeConnected = false;
        if (protocol === API_PROTOCOL) void apiDisconnected();
      }
    }

    function fail({state, reply}) {
      const current = nativePort === port;
      disconnected();
      resolve(reply);
      if (current) void scheduleBridgeRetry({state, error: reply.error, code: reply.code, params: reply.params});
    }

    function incompatible(protocols) {
      port.postMessage({type: "incompatible", protocols: [REVIEW_BRIDGE_PROTOCOL, API_PROTOCOL]});
      const newer = protocols.some(value => typeof value === "number" && value > API_PROTOCOL);
      fail(
        newer
          ? bridgeFailure("extensionOutdated", errorReply(contextTreeError("extensionOutdated")))
          : bridgeFailure("hostOutdated", errorReply(contextTreeError("hostOutdated", HOST_UPDATE, HOST_SETUP))),
      );
      port.disconnect();
    }

    port.onDisconnect.addListener(() => {
      if (nativePort !== port) return;
      fail(
        port.error?.message
          ? bridgeError(port.error.message)
          : bridgeFailure("failed", errorReply(contextTreeError("hostDisconnected"))),
      );
    });
    port.onMessage.addListener(async message => {
      if (nativePort !== port) return;
      if (message?.type === "hello" && !ready) {
        bridgeProgram = hostProgram(message.program);
        if (Array.isArray(message.protocols)) {
          if (!message.protocols.includes(API_PROTOCOL)) return incompatible(message.protocols);
          protocol = API_PROTOCOL;
          port.postMessage({
            type: "accept",
            protocol: API_PROTOCOL,
            extensionVersion: browser.runtime.getManifest().version,
          });
          return;
        }
        if (message.protocol !== REVIEW_BRIDGE_PROTOCOL) return incompatible([message.protocol]);
        protocol = REVIEW_BRIDGE_PROTOCOL;
        port.postMessage({type: "review-ready", protocol: REVIEW_BRIDGE_PROTOCOL});
        return;
      }
      if (message?.type === "error" && !ready) {
        bridgeProgram ??= hostProgramInSentence(message.error);
        const reply = hostErrorReply(message, hostCommand(HOST_DOCTOR, bridgeProgram));
        fail(bridgeFailure(reply.code === "hostAlreadyRunning" ? "anotherHost" : "failed", reply));
        port.disconnect();
        return;
      }
      if (message?.type === "ready" && !ready) {
        if (message.protocol !== (protocol ?? REVIEW_BRIDGE_PROTOCOL)) {
          fail(bridgeFailure("hostOutdated", errorReply(contextTreeError("hostOutdated", HOST_UPDATE, HOST_SETUP))));
          port.disconnect();
          return;
        }
        protocol = message.protocol;
        clearTimeout(timeout);
        ready = true;
        bridgeFailures = 0;
        setBridgeState({state: "connected", protocol});
        resolve({ok: true});
        return;
      }
      if (!ready) return;
      if (protocol === API_PROTOCOL) {
        if (!apiTicket(message?.ticket)) return;
        if (message.type === "cancel") return void apiCancel(message.ticket);
        if (message.type !== "request") return;
        const send = frame => {
          if (nativePort === port) port.postMessage(frame);
        };
        const response = await apiRequest(message.request, message.ticket, progress =>
          send({type: "progress", ticket: message.ticket, progress}),
        );
        if (response) send({type: "response", ticket: message.ticket, response});
        return;
      }
      if (typeof message?.id !== "string") return;
      const reply = await reviewRequest(message.request);
      if (nativePort === port) port.postMessage({id: message.id, ...reply});
    });
  });
  return nativeConnection;
}

// The user's Connect: the connection stays on, and reconnects by itself, until the user disconnects.
async function enableBridge() {
  const offs = bridgeOffs;
  await saveBridgeEnabled(true);
  if (offs !== bridgeOffs) return {ok: true};
  bridgeFailures = 0;
  return connectBridge();
}

// Turns everything off before it waits for anything, so nothing in progress can go on.
async function disableBridge() {
  bridgeOffs++;
  clearTimeout(bridgeRetry);
  bridgeRetry = undefined;
  const port = nativePort;
  nativePort = undefined;
  nativeConnection = undefined;
  setBridgeState({state: "off"});
  if (port) {
    stopConnecting();
    port.disconnect();
  }
  await Promise.all([saveBridgeEnabled(false), port && apiDisconnected()]);
  return {ok: true};
}

// Starts the host only for someone who turned the connection on. Whoever paired a tool did, but older versions that
// connected by themselves did not always store it.
async function startBridge() {
  const offs = bridgeOffs;
  const enabled = await bridgeEnabled();
  const wanted = enabled ?? (await DataConsent.status()).paired;
  if (!wanted || offs !== bridgeOffs) return;
  return enabled ? connectBridge() : enableBridge();
}

async function newTabPosition() {
  const value = (await browser.storage.local.get(NEW_TAB_POSITION_KEY))[NEW_TAB_POSITION_KEY];
  return value === "child" || value === "below" ? value : "root";
}

// An unloaded tab that Firefox reopens, alone or with its window, was last viewed before it closed, while a new one
// counts as viewed when it is created. The reopened one keeps the times stored for it, or has none.
function isReopenedUnloaded(tab) {
  return tab.discarded && Date.now() - tab.lastAccessed > NEW_UNLOADED_TAB_MS;
}

// The new tab's metadata. A copy that Firefox made of another tab in the window has the other one's, so it gets its own
// before anything can move it to another window. Tabs of a returned window can have the IDs of tabs in other windows.
async function newTabNode(tab, windowId, openedBefore) {
  const stored = await readTabNode(tab);
  if (copySources.has(tab.id)) {
    copyPageTitle(copySources.get(tab.id), tab.id);
    copySources.delete(tab.id);
    return stored;
  }
  if (!stored?.id || !isStoredElsewhere(tab.id, stored.id)) return stored;
  const others = (await browser.tabs.query({windowId})).filter(({id}) => openedBefore(id) && !removedTabIds.has(id));
  const source = others[(await readTabNodes(others)).findIndex(node => node?.id === stored.id)];
  if (!source) return stored;
  copyPageTitle(source.id, tab.id);
  const own = copiedNode(stored, openingTimes.get(tab.id));
  await writeTabNode(tab.id, own);
  return own;
}

// Native ID of each undecided new tab -> {openedAt, value}, with the value that Firefox gave it since.
const newTabs = new Map();
const NEW_TAB_WAIT_MS = 10000;

const isUndecided = tabId => undecidedTabs.has(tabId) || overdueTabs.has(tabId);

// Asks whether Firefox has given an undecided new tab the value of the tab it copied. Firefox restores a reopened tab in
// one go, and only a copy waits for a page. So it is a copy, wherever the original is now, also when that has closed and
// can still come back. The ID that the copy was first shown and saved with stays. It replaces the original's in Firefox at
// once, as the copy can close and come back before settleNewTab has its turn.
async function askNewTabValue(tabId) {
  // Firefox has no answer for a tab that is moving. storeCachedTabNode asks again after the move.
  const isWaiting = () => isUndecided(tabId) && !movedTabs.has(tabId);
  if (!isWaiting()) return;
  const value = await askStoredNode(tabId).catch(() => undefined);
  const known = newTabs.get(tabId);
  if (!isWaiting() || !value?.id || known.value || value.id === cachedTabNode(tabId)?.id) return;
  known.value = value;
  await replaceStoredNode(tabId, mergedCopy(tabId));
}

// What Firefox gave a copy, and what the copy got here meanwhile, from the user or from a read, which comes first.
function mergedCopy(tabId) {
  const {openedAt, value} = newTabs.get(tabId);
  const cached = cachedTabNode(tabId);
  const own = {...copiedNode(value, openedAt), id: cached?.id ?? assignedTabId(tabId, new Map())};
  if (!cached) return own;
  return {
    ...own,
    parentId: cached.parentId ?? own.parentId,
    folded: cached.folded,
    label: cached.label ?? own.label,
    note: cached.note || own.note,
    lastUsedAt: cached.lastUsedAt ?? own.lastUsedAt,
  };
}

// Stores an undecided new tab's node once Firefox has given it a value. With `isLast`, nothing more is expected.
async function settleNewTab(tabId, isLast = false) {
  await askNewTabValue(tabId);
  if (!isUndecided(tabId) || movedTabs.has(tabId)) return;
  const {value} = newTabs.get(tabId);
  if (!value && !isLast) return;
  const node = value ? mergedCopy(tabId) : cachedTabNode(tabId);
  const source = value && cachedTabWithId(value.id);
  if (source !== undefined) copyPageTitle(source, tabId);
  undecidedTabs.delete(tabId);
  overdueTabs.delete(tabId);
  newTabs.delete(tabId);
  if (node) await writeTabNode(tabId, node);
}

// What is written for an undecided tab is stored after a while, in case that Firefox never gets an answer.
async function storeOverdueTab(tabId) {
  if (!undecidedTabs.delete(tabId)) return;
  overdueTabs.add(tabId);
  const cached = cachedTabNode(tabId);
  if (cached && !movedTabs.has(tabId)) await writeTabNode(tabId, cached);
}

browser.tabs.onUpdated.addListener(
  (tabId, _changes, {url}) => {
    if (!isUndecided(tabId)) return;
    void askNewTabValue(tabId).catch(() => {});
    // Firefox gives a copy its value before the page's address. The empty page before that can be complete much earlier.
    const isLast = url !== "about:blank";
    void serialize(() => settleNewTab(tabId, isLast)).catch(() => {});
  },
  {properties: ["title", "status", "url"]},
);

// Tabs that open within this time can come back together with their window, and are then no copies of each other.
const TOGETHER_MS = 200;

browser.tabs.onCreated.addListener(tab => {
  if (tab.incognito || isReopenedUnloaded(tab)) return;
  const now = Date.now();
  const opening = new Set([...openingTimes].flatMap(([id, time]) => (now - time < TOGETHER_MS ? [id] : [])));
  const previousTabId = tab.previousTabId ?? activeTabs.get(tab.windowId);
  if (tab.active) activeTabs.set(tab.windowId, tab.id);
  openingTimes.set(tab.id, Date.now());
  const openedBefore = id => id < tab.id && !opening.has(id);
  readNewTabNode(tab, openedBefore);
  if (undecidedTabs.has(tab.id)) {
    newTabs.set(tab.id, {openedAt: now, value: null});
    setTimeout(() => {
      void serialize(async () => {
        await settleNewTab(tab.id);
        await storeOverdueTab(tab.id);
      }).catch(() => {});
    }, NEW_TAB_WAIT_MS);
  }
  void serialize(async () => {
    try {
      const current = await browser.tabs.get(tab.id);
      let stored = await newTabNode(current, tab.windowId, openedBefore);
      if (stored?.id) stored = await takeBackId(current, stored);
      await closedParentsLoaded;
      if (closedParents.has(stored?.id)) placeReopened({parents: true});
      const tree = !Object.hasOwn(stored ?? {}, "openedAt") ? await windowTree(current.windowId) : null;
      if (
        !stored &&
        !tab.pinned &&
        !current.pinned &&
        tab.openerTabId === undefined &&
        current.openerTabId === undefined &&
        tab.active === true &&
        !tab.discarded &&
        OPENED_TAB_URLS.has(tab.url) &&
        OPENED_TAB_URLS.has(current.url) &&
        previousTabId !== undefined &&
        previousTabId !== current.id
      ) {
        const mode = await newTabPosition();
        if (mode === "child" || mode === "below") {
          const nodes = tree ?? (await windowTree(current.windowId));
          const created = nodes.find(node => node.tabId === current.id);
          const target = nodes.find(node => node.tabId === previousTabId);
          if (created && target) {
            await placeTab({
              windowId: current.windowId,
              tabId: created.id,
              targetId: target.id,
              position: mode === "child" ? "inside" : "after",
            });
          }
        }
      }
      // A page opened from a pinned tab goes after the children of the pinned tabs before it.
      const created = tree?.find(node => node.tabId === current.id);
      if (created?.parentId && tree.find(node => node.id === created.parentId)?.pinned) {
        await gatherBranches(current.windowId, new Set([created.id]));
      }
      // A link gives its tab an opener. A tab that Context Tree or the browser opened again has none, and a stored node.
      const isNew = !stored || tab.openerTabId !== undefined;
      if (isNew && firstRunWaiting.has("child") && (await readTabNode(current))?.parentId) await noteFirstRun("child");
    } finally {
      openingTimes.delete(tab.id);
    }
  }).catch(() => {});
});

// Stable IDs of the tabs viewed since the background started, latest last. Unlike the times, their order stays right when
// the computer's clock changes.
const views = new Set();
const VIEW_LIMIT = 5000;

function noteView(id) {
  views.delete(id);
  views.add(id);
  if (views.size > VIEW_LIMIT) views.delete(views.values().next().value);
}

function recordTabUse(windowId, tabId, lastUsedAt = Date.now()) {
  if (windowId === browser.windows.WINDOW_ID_NONE) return;
  void serialize(async () => {
    const window = await browser.windows.get(windowId);
    if (window.incognito) return;
    if (tabId === undefined && window.type === "normal") {
      await rememberContextUse(await browser.sessions.getWindowValue(windowId, WINDOW_KEY), lastUsedAt);
    }
    if (!window.focused) return;
    const tab =
      tabId === undefined ? (await browser.tabs.query({windowId, active: true}))[0] : await browser.tabs.get(tabId);
    if (!tab || tab.windowId !== windowId || reopenedUnseen.has(tab.id)) return;
    let node = await readTabNode(tab);
    if (!node?.id) node = (await windowTree(windowId)).find(item => item.tabId === tab.id);
    if (node) noteView(node.id);
    // A time in the future is from before the clock was changed.
    if (node && (lastUsedAt > (node.lastUsedAt ?? 0) || node.lastUsedAt > Date.now())) {
      if (!earlierUses.has(tab.id)) earlierUses.set(tab.id, node.lastUsedAt);
      await writeTabNode(tab.id, {...node, lastUsedAt});
    }
  }).catch(() => {});
}

// The tab being left was viewed until now, so it is recorded too, right before the one that is shown.
browser.tabs.onActivated.addListener(({windowId, tabId, previousTabId}) => {
  activeTabs.set(windowId, tabId);
  const now = Date.now();
  if (previousTabId !== undefined) recordTabUse(windowId, previousTabId, now - 1);
  recordTabUse(windowId, tabId, now);
});
browser.windows.onFocusChanged.addListener(windowId => recordTabUse(windowId));

browser.commands.onCommand.addListener((command, tab) => {
  if (tab?.windowId === undefined) return;
  if (command === "previous-tab") void request({v: 1, method: "tab.previous", params: {windowId: tab.windowId}});
  const scope = SHORTCUT_SCOPES.get(command);
  if (!scope) return;
  openPalette(tab.windowId, scope).catch(() => {});
});

browser.windows.onRemoved.addListener(forgetWindowTabNodes);
browser.windows.onRemoved.addListener(windowId => activeTabs.delete(windowId));
browser.windows.onRemoved.addListener(windowId => stillOpenNotices.delete(windowId));
browser.windows.onRemoved.addListener(windowId => lostContainers.delete(windowId));
browser.windows.onRemoved.addListener(windowId => returningWindows.delete(windowId));
browser.tabs.onUpdated.addListener(
  (_tabId, changes, tab) => {
    // Only its icon tells that a page failed to load, and that its title is Firefox's.
    const loads = changes.url || changes.title || changes.favIconUrl || changes.status === "complete";
    const better = loads || changes.groupId !== undefined;
    if (better && returningWindows.has(tab.windowId)) checkReturnedContexts();
  },
  {properties: ["favIconUrl", "groupId", "status", "title", "url"]},
);
browser.tabGroups.onUpdated.addListener(({windowId}) => {
  if (returningWindows.has(windowId)) checkReturnedContexts();
});
browser.tabs.onRemoved.addListener((tabId, {windowId, isWindowClosing}) => {
  if (activeTabs.get(windowId) === tabId) activeTabs.delete(windowId);
  removedTabIds.add(tabId);
  const node = cachedTabNode(tabId);
  if (!isWindowClosing) rememberClosedPlace(windowId, tabId, node);
  if (node?.id && !isWindowClosing) {
    rememberClosedParent(node.id, node.parentId);
    noteReturnedTabClosed(windowId, node.id);
    gatherStrays(windowId, {leftId: node.id});
  }
  rememberClosedTab(tabId, node?.id, isWindowClosing);
  forgetAddress(tabId);
  forgetTabNode(tabId);
  newTabs.delete(tabId);
  placedTabs.delete(tabId);
  forgetPageTitle(tabId);
});
// While a page loads, its tab can still have the title of the page before it, until Firefox reports a new one.
browser.tabs.onUpdated.addListener(
  (_tabId, changes, tab) => {
    if (changes.title || changes.favIconUrl || changes.status === "complete") rememberPageTitle(tab);
  },
  {properties: ["title", "favIconUrl", "status"]},
);
// The blank tab of an empty context that went to a page is used, also when it is back on the blank page before anything
// reads the window.
async function noteBlankTabUsed({id, windowId}) {
  const blankId = await browser.sessions.getWindowValue(windowId, BLANK_TAB_KEY);
  if (blankId && (await readTabNode({id, windowId}))?.id === blankId) {
    await browser.sessions.removeWindowValue(windowId, BLANK_TAB_KEY);
  }
}

browser.tabs.onAttached.addListener((tabId, {newWindowId}) => void finishTabNodeMove(tabId, newWindowId));
browser.tabs.onAttached.addListener(tabId => {
  tabGroupIds.delete(tabId);
  browser.tabs.get(tabId).then(noteTabGroup, () => {});
});
browser.tabs.onUpdated.addListener(
  (tabId, changes, tab) => {
    if (changes.url && !tab.incognito && !NEW_TAB_URLS.has(changes.url)) void noteBlankTabUsed(tab).catch(() => {});
    if (changes.url && !BLANK_URL.test(changes.url)) forgetAddress(tabId);
    else if (changes.title) forgetReplacedAddress(tab);
  },
  {properties: ["title", "url"]},
);
browser.tabs.onUpdated.addListener(
  (tabId, changes, tab) => {
    if (changes.pinned !== undefined && !tab.incognito) gatherStrays(tab.windowId, {tabId});
  },
  {properties: ["pinned"]},
);
browser.tabs.onCreated.addListener(noteTabGroup);
browser.tabs.onUpdated.addListener((_tabId, _changes, tab) => noteTabGroup(tab), {properties: ["groupId"]});
void browser.tabs
  .query({})
  .then(tabs => {
    for (const tab of tabs) if (!tab.incognito && !tabGroupIds.has(tab.id)) noteTabGroup(tab);
  })
  .catch(() => {});
browser.tabs.onDetached.addListener((tabId, info) => {
  if (info && activeTabs.get(info.oldWindowId) === tabId) activeTabs.delete(info.oldWindowId);
  startTabNodeMove(tabId, info.oldWindowId);
});

// At most one check for reopened tabs waits in the queue, however many tabs open or close at once.
let reopenCheck = null;

function placeReopened({parents, created}) {
  if (!reopenCheck) {
    reopenCheck = {parents: false, created: []};
    void serialize(async () => {
      const check = reopenCheck;
      reopenCheck = null;
      await ungroupReopenedTabs().catch(() => {});
      // Groups first: a tab that joins a group goes to its edge, and is then placed among the group's tabs.
      await regroupReopenedTabs().catch(() => {});
      await placeReopenedTabs().catch(() => {});
      await placeClosedTabs().catch(() => {});
      await saveReturnedBranches().catch(() => {});
      await saveReturnedContexts().catch(() => {});
      const parentIsBack = await reopensClosedParent(check.created);
      if (check.parents || parentIsBack) await placeReopenedParents();
    }).catch(() => {});
  }
  reopenCheck.parents ||= parents;
  if (created) reopenCheck.created.push(created);
}

// Also fills the cache for these tabs, which nothing else may read before one of them moves to another window.
async function reopensClosedParent(tabs) {
  await closedParentsLoaded;
  const open = tabs.filter(tab => !removedTabIds.has(tab.id));
  const nodes = await Promise.all(open.map(tab => readTabNode(tab).catch(() => undefined)));
  return nodes.some(value => closedParents.has(value?.id));
}

browser.sessions.onChanged.addListener(() => {
  void serialize(forgetLateWindows).catch(() => {});
  forgetClosedApprovalScreen().catch(() => {});
  placeReopened({parents: true});
});
// After Firefox's Reopen Closed Window, sessions.onChanged can arrive before the reopened window's tabs can be read,
// so the closed branch is checked again as its tabs are created, and the closed parents when one of them is back.
// The tabs.onCreated listener that records opening times checks the tabs it reads; this one reads the discarded tabs,
// as that one skips those that were reopened.
browser.tabs.onCreated.addListener(tab => {
  if (!tab.incognito) placeReopened({parents: false, created: tab.discarded ? tab : undefined});
});

browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.approvalScreen === "open" && sender.id === browser.runtime.id) {
    return openApprovalScreen().then(() => ({ok: true}), errorReply);
  }
  // Outside the queue, as it is asked while the tab reopens (keep-keyboard.js).
  if (Number.isInteger(message?.stableIdOf) && sender.id === browser.runtime.id) {
    return readTabNode({id: message.stableIdOf}).then(
      node => node?.id ?? null,
      () => null,
    );
  }
  if (message?.approvalScreen === "waiting" && sender.id === browser.runtime.id) {
    return pendingApprovals().then(({length}) => ({ok: true, result: length}), errorReply);
  }
  if (sender.url?.split("#")[0] === browser.runtime.getURL("events.html")) {
    if (sender.id !== browser.runtime.id || message?.actionSettings !== "history") {
      return Promise.resolve(errorReply(contextTreeError("eventLogReadOnly")));
    }
    return actionSettings({actionSettings: "history"}).then(result => ({ok: true, result}), errorReply);
  }
  if (message?.actionSettings) {
    if (sender.id !== browser.runtime.id || sender.url?.split("#")[0] !== browser.runtime.getURL("options.html")) {
      return Promise.resolve(errorReply(contextTreeError("approveInSettings")));
    }
    if (message.actionSettings === "revoke-window") requestActionWindowRevocation(message.windowId);
    const save = () => actionSettings(message);
    const turnsOff = message.actionSettings === "set-policy" && message.enabled === false;
    return reviewResult(turnsOff ? turnActionPolicyOff(message.policyId, save) : save);
  }
  if (message?.reviewSettings) {
    if (sender.id !== browser.runtime.id || sender.url?.split("#")[0] !== browser.runtime.getURL("options.html")) {
      return Promise.resolve(errorReply(contextTreeError("reviewInSettings")));
    }
    return reviewResult(() => reviewSettings(message));
  }
  if (message?.apiSettings) {
    if (sender.id !== browser.runtime.id || sender.url?.split("#")[0] !== browser.runtime.getURL("options.html")) {
      return Promise.resolve(errorReply(contextTreeError("approveInSettings")));
    }
    return changeApiSettings(message, () => reviewResult(() => apiSettings(message)));
  }
  if (message?.bridge === "connect") return enableBridge();
  if (message?.bridge === "disconnect") return disableBridge();
  if (message?.bridge === "status") return Promise.resolve({ok: true, connected: bridgeConnected, bridge: bridgeState});
  return request(message);
});
void serialize(loadFirstRun).catch(() => {});
void serialize(recoverActions)
  .then(() => serialize(recoverApiActions))
  .then(() => serialize(migrateActionPolicy))
  .then(startBridge)
  .catch(() => {});
// The tabs that are open when the background starts were placed before it stopped.
async function rememberPlacedTabs() {
  await closedParentsLoaded;
  const tabs = (await browser.tabs.query({})).filter(tab => !tab.incognito);
  const nodes = await readTabNodes(tabs);
  tabs.forEach((tab, index) => {
    if (closedParents.has(nodes[index]?.id)) placedTabs.add(tab.id);
  });
}

void serialize(async () => {
  await loadTabNodes();
  await rememberPlacedTabs();
})
  .then(gatherPinnedChildren)
  .catch(() => {});

// A window that was open before pinned tabs moved out of unpinned branches can have their children in another order.
async function gatherPinnedChildren() {
  const pinned = (await browser.tabs.query({pinned: true})).filter(tab => tab.pinned && !tab.incognito);
  for (const {id, windowId} of pinned) {
    const parentId = (await readTabNode({id, windowId}))?.parentId;
    if (!parentId) continue;
    const parent = (await windowTree(windowId, false, false)).find(tab => tab.id === parentId);
    if (parent && !parent.pinned) gatherStrays(windowId, {tabId: id});
  }
}
void browser.tabs
  .query({active: true})
  .then(tabs => {
    for (const tab of tabs) {
      if (!tab.incognito && !activeTabs.has(tab.windowId)) activeTabs.set(tab.windowId, tab.id);
    }
  })
  .catch(() => {});

// When Firefox replaces the running extension, it closes the tabs that show the extension's pages, such as group pages
// and Settings. So an update waits for the next start of Firefox, which brings them back, while one is open. Any other
// one is installed at once, but not in the middle of a request or a save, which wait in the same queue.
const UPDATE_INSTALL_MS = 2000;

async function installUpdate() {
  const own = browser.runtime.getURL("");
  if ((await browser.tabs.query({})).some(({url}) => url?.startsWith(own))) return;
  browser.runtime.reload();
  // Nothing else starts until Firefox stops this version.
  await new Promise(resolve => setTimeout(resolve, UPDATE_INSTALL_MS));
}

// Firefox lets the running version decide only when it listens for this. Chrome, which has no getBrowserInfo, updates the
// extension as before.
if (browser.runtime.getBrowserInfo) {
  browser.runtime.onUpdateAvailable.addListener(() => void serialize(installUpdate).catch(() => {}));
}
