"use strict";

// Saves the tabs of a window that is bound to a context with no saved tabs: one that Firefox's Reopen Closed Window
// brought back after its context was emptied, or an empty context that was opened. The tabs are saved as soon as there
// are any, and again as pages load and titles arrive, for RETURNED_WINDOW_WAIT_MS. After that the window is left alone.

const RETURNED_WINDOW_WAIT_MS = 10000;
const RETURNED_WINDOW_SAVE_MS = 250;
// Window session value: the stable ID of the blank tab that an empty context opened with.
const BLANK_TAB_KEY = "blankTab";

// Window ID -> {contextId, owner, waiting, ended, closed, grouped, savedAt, retry}. `owner` says that the context's saved
// tabs are this window's. `waiting` is false while the window shows no page yet, which can take any time and saves
// nothing new. `closed` holds the stable IDs of tabs the user closed since, and `grouped` those that have been in a
// Firefox tab group since.
const returningWindows = new Map();
// Context ID -> the tabs and groups its window had when closing them emptied the context, and the `savedAt` of the
// context then ({tabs, groups, savedAt}), so that they count only until the context is saved again. Firefox lists a
// reopened window's tabs one by one, and the selected one as about:blank until its page loads, so these fill in what is
// not known yet.
const emptiedTabs = new Map();

// A blank or new tab without a name or note holds nothing worth saving.
function isBlankTab({url, label, note}) {
  return NEW_TAB_URLS.has(url) && !label && !note;
}

// The blank tab that an empty context opened with, or null once it has been used.
async function unusedBlankTab(windowId, tree) {
  const id = await browser.sessions.getWindowValue(windowId, BLANK_TAB_KEY);
  const tab = id && tree.find(node => node.id === id);
  if (!tab) return null;
  if (isBlankTab(tab)) return tab;
  await browser.sessions.removeWindowValue(windowId, BLANK_TAB_KEY);
  return null;
}

// A tab whose page has moved on to another address keeps the known page until the new one has a title or has loaded. So
// does one that showed about:blank when the window was read and has begun to load since.
function keepKnownPage(node, known, settled) {
  if (!known || node.url === known.url || NEW_TAB_URLS.has(known.url)) return node;
  const title = savedPageTitle(known);
  if (node.url !== "about:blank") {
    if (!title || settled || (node.pageTitle && !isAddressTitle(node.pageTitle, node.url))) return node;
  }
  return {...node, url: known.url, pageTitle: title, title: node.label || title || known.url};
}

// Tells what is known about tabs that Firefox reopened and that still show about:blank, as for a tab that Context Tree
// opened itself. So their address and title are saved, and the context can be parked before their pages load.
async function rememberReturnedPages(windowId, tree, known) {
  const ids = new Map(tree.map(node => [node.tabId, node.id]));
  const pages = new Map(known.map(node => [node.id, node]));
  // Nothing may happen between this answer and the loop: a page that loads clears its address.
  for (const {id, url} of await browser.tabs.query({windowId})) {
    const page = url === "about:blank" && pages.get(ids.get(id));
    if (!page || NEW_TAB_URLS.has(page.url)) continue;
    rememberAddress(id, page.url);
    seedPageTitle(id, page.url, savedPageTitle(page));
  }
}

// The window's tabs as they are stored, with the best known page of each.
function storedTabs(tabs, savedTabs) {
  return withKnownAddresses(tabs).map(tab => ({...savedTreeNode(tab, savedTabs), tabId: tab.tabId}));
}

// The tab in its Firefox tab group. Firefox can list a tab before it, or Context Tree, puts it back in its group. Until
// it has been in a group while the window waits, it keeps the known one, and its parent there.
function keepKnownGroup(node, known, settled) {
  if (node.groupId || !known?.groupId || node.pinned || settled) return node;
  return {...node, groupId: known.groupId, parentId: known.parentId ?? null};
}

// A group that Context Tree makes again has a new ID, so the known tabs follow those that are back in it.
function followGroups(known, liveById) {
  const ids = new Map();
  for (const {id, groupId} of known) {
    const now = groupId && liveById.get(id)?.groupId;
    if (now && !ids.has(groupId)) ids.set(groupId, now);
  }
  return ids.size
    ? known.map(node => (ids.has(node.groupId) ? {...node, groupId: ids.get(node.groupId)} : node))
    : known;
}

// The window's tabs, with the known tabs that are not back yet at their recorded places. `gone` tabs are not expected.
function returnedTree(live, recorded, {gone, settled, groupSettled}) {
  const liveById = new Map(live.map(node => [node.id, node]));
  const known = followGroups(recorded, liveById);
  const knownById = new Map(known.map(node => [node.id, node]));
  const missing = known.filter(node => !liveById.has(node.id) && !gone.has(node.id));
  const missingIds = new Set(missing.map(node => node.id));
  const links = known
    .filter(node => liveById.has(node.id) && missingIds.has(node.parentId))
    .map(({id, parentId}) => ({id, parentId, promotedParent: liveById.get(id).parentId}));
  const back = live.map(node => {
    const before = knownById.get(node.id);
    return keepKnownGroup(keepKnownPage(node, before, settled(node)), before, groupSettled(node));
  });
  // A tab in its group whose parent is not back in it yet shows no parent.
  const pending = new Set(back.filter(node => node.groupId && !liveById.get(node.id).groupId).map(node => node.id));
  const linked = back.map(node => {
    const parentId = knownById.get(node.id)?.parentId;
    return !node.parentId && pending.has(parentId) ? {...node, parentId} : node;
  });
  const tabs = restoredTree({order: known, tabs: missing, links}, linked);
  const activeId = missing.find(node => node.active)?.id;
  return activeId ? tabs.map(node => ({...node, active: node.id === activeId})) : tabs;
}

const withoutTabIds = tabs => tabs.map(({tabId, ...node}) => node);

// What a window's context should hold: its tabs and groups ({tabs, groups}), completed with what is already known about
// them while the window waits.
async function completeReturnedTree(windowId, context, live) {
  const watch = returningWindows.get(windowId);
  if (!watch || watch.contextId !== context.id || !(live.tabs.length || context.tabs?.length)) {
    return {tabs: withoutTabIds(storedTabs(live.tabs, context.tabs)), groups: groupsOf(live.tabs, live.groups)};
  }
  let known = {tabs: context.tabs ?? [], groups: context.groups ?? []};
  if (!known.tabs.length) {
    const emptied = emptiedTabs.get(context.id);
    const ids = new Set(emptied?.tabs.map(node => node.id));
    if (emptied?.savedAt === context.savedAt && live.tabs.some(node => ids.has(node.id))) known = emptied;
  }
  const here = new Set(live.tabs.map(node => node.id));
  let elsewhere = [];
  if (known.tabs.some(node => !here.has(node.id))) {
    // Tabs in another window of this context, such as one that Firefox reopened, still belong to it.
    const others = (await openWindows()).filter(win => win.contextId !== context.id);
    elsewhere = await openTabNodeIds(new Set(others.map(win => win.id)));
  }
  const loaded = new Set(
    (await browser.tabs.query({windowId})).filter(tab => tab.status === "complete").map(tab => tab.id),
  );
  await rememberReturnedPages(windowId, live.tabs, known.tabs);
  const tabs = returnedTree(storedTabs(live.tabs, known.tabs), known.tabs, {
    gone: new Set([...watch.closed, ...elsewhere]),
    settled: node => watch.ended || loaded.has(node.tabId),
    groupSettled: node => watch.ended || watch.grouped.has(node.id),
  });
  for (const node of live.tabs) if (node.groupId) watch.grouped.add(node.id);
  return {tabs: withoutTabIds(tabs), groups: groupsOf(tabs, [...known.groups, ...live.groups])};
}

// The tabs of a window that closes, as Undo close branch should bring them back, and the context's saved groups. A tab
// whose address nobody knows is recorded as Firefox shows it: closing neither waits for it nor is refused.
async function closingTabs(windowId, tree, context) {
  const tabs = storedTabs(tree, context?.tabs);
  const watch = context && returningWindows.get(windowId);
  if (!watch || watch.contextId !== context.id) return {tabs, groups: []};
  const saved = new Map(context.tabs.map(node => [node.id, node]));
  return {
    tabs: tabs.map(node => {
      const before = saved.get(node.id);
      const groupSettled = watch.ended || watch.grouped.has(node.id);
      return keepKnownGroup(keepKnownPage(node, before, watch.ended), before, groupSettled);
    }),
    groups: context.groups ?? [],
  };
}

function sameSaved(a, b) {
  const shown = ({tabs, groups = []}) =>
    JSON.stringify([
      groups.map(({id, title, color, collapsed, note}) => [id, title, color, collapsed, note]),
      tabs.map(node => [
        node.id,
        node.parentId ?? null,
        node.url,
        node.title,
        node.pageTitle ?? null,
        node.label ?? null,
        node.note ?? "",
        node.pinned === true,
        node.folded === true,
        node.active === true,
        node.groupId ?? null,
        node.cookieStoreId ?? null,
      ]),
    ]);
  return shown(a) === shown(b);
}

function waitForWindow(windowId, contextId, owner = false) {
  returningWindows.set(windowId, {
    contextId,
    owner,
    waiting: false,
    ended: false,
    closed: new Set(),
    grouped: new Set(),
    savedAt: 0,
    retry: false,
  });
}

async function saveReturnedWindow(windowId, contextId) {
  const items = await contexts();
  const context = contextId && items[contextId];
  if (returningWindows.has(windowId) && (!context || returningWindows.get(windowId).contextId !== contextId)) {
    returningWindows.delete(windowId);
  }
  if (!context) return;
  if (!returningWindows.has(windowId)) {
    if (context.tabs.length) return;
    waitForWindow(windowId, contextId);
  }
  const watch = returningWindows.get(windowId);
  const {ended} = watch;
  const {snapshot, browserTabs} = await capture(context, windowId);
  const here = new Set(browserTabs.map(node => node.id));
  watch.owner ||= context.tabs.some(node => here.has(node.id));
  if (!watch.owner && context.tabs.length) {
    // The saved tabs came from another window of the context, or from a save without this window. They stay.
    returningWindows.delete(windowId);
    return;
  }
  // With only the unused blank tab left, tabs that the user closed are no longer saved.
  if (snapshot.tabs.length || (browserTabs.length && context.tabs.length)) {
    if (!watch.waiting && !snapshot.tabs.every(isBlankTab)) {
      watch.waiting = true;
      setTimeout(() => {
        watch.ended = true;
        checkReturnedContexts();
      }, RETURNED_WINDOW_WAIT_MS);
    }
    if (!sameSaved(snapshot, context)) {
      const since = Date.now() - watch.savedAt;
      if (!ended && since < RETURNED_WINDOW_SAVE_MS) {
        if (!watch.retry) {
          watch.retry = true;
          setTimeout(() => {
            watch.retry = false;
            checkReturnedContexts();
          }, RETURNED_WINDOW_SAVE_MS - since);
        }
        return;
      }
      await save(items, snapshot);
      watch.owner = true;
      watch.savedAt = Date.now();
    }
    emptiedTabs.delete(contextId);
  }
  if (!ended) return;
  returningWindows.delete(windowId);
  // An empty context waits for its next page.
  if (browserTabs.length && !snapshot.tabs.length) await saveReturnedWindow(windowId, contextId);
}

async function saveReturnedContexts() {
  const empty = Object.values(await contexts()).some(context => !context.tabs.length);
  if (!empty && !returningWindows.size) return;
  for (const {id, contextId} of await openWindows()) {
    // A window can close at any moment. The others are still saved.
    await saveReturnedWindow(id, contextId).catch(() => {});
  }
}

// At most one check waits in the queue, however many tabs change at once.
let returnedCheckQueued = false;

function checkReturnedContexts() {
  if (returnedCheckQueued || !returningWindows.size) return;
  returnedCheckQueued = true;
  void serialize(() => {
    returnedCheckQueued = false;
    return saveReturnedContexts();
  }).catch(() => {});
}

// A tab closed by the user while its window waits is not expected back.
function noteReturnedTabClosed(windowId, id) {
  const watch = returningWindows.get(windowId);
  if (!watch) return;
  watch.closed.add(id);
  checkReturnedContexts();
}
