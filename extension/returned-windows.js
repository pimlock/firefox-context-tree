"use strict";

// Saves the tabs of a window that is bound to a context with no saved tabs: one that Firefox's Reopen Closed Window
// brought back after its context was emptied, or an empty context that was opened. The tabs are saved as soon as there
// are any, and again as pages load and titles arrive, for RETURNED_WINDOW_WAIT_MS. After that the window is left alone.

const RETURNED_WINDOW_WAIT_MS = 10000;
const RETURNED_WINDOW_SAVE_MS = 250;
// Window session value: the stable ID of the blank tab that an empty context opened with.
const BLANK_TAB_KEY = "blankTab";
// Stored, oldest first: what a context had when closing a branch emptied it, as {contextId, branch, others, tabs,
// groups}. `branch` holds the stable IDs of the tabs its window had, and `tabs` are those together with the saved tabs
// that weren't open. `others`, open in another window of the context, are in `tabs` only for their places. Each record
// is used once, when the branch comes back with Undo close branch or with its window. Firefox lists a reopened window's
// tabs one by one, and the selected one as about:blank until its page loads, so the record also fills in what is not
// known yet.
const EMPTIED_CONTEXTS_KEY = "emptiedContexts.v1";
const EMPTIED_CONTEXT_LIMIT = 10;

// Window ID -> {contextId, owner, waiting, ended, closed, grouped, unopened, emptied, savedAt, retry}. `owner` says that
// the context's saved tabs are this window's. `waiting` is false while the window shows no page yet, which can take any
// time and saves nothing new. `closed` holds the stable IDs of tabs the user closed since, `grouped` those that have been
// in a Firefox tab group since, and `unopened` those of saved tabs that are not expected in the window. `emptied` is the
// record that the next save uses up.
const returningWindows = new Map();

async function emptiedContexts() {
  return (await browser.storage.local.get(EMPTIED_CONTEXTS_KEY))[EMPTIED_CONTEXTS_KEY] ?? [];
}

// The latest record of the context whose window had one of these tabs.
async function emptiedContext(contextId, ids) {
  return (await emptiedContexts()).findLast(
    item => item.contextId === contextId && item.branch.some(id => ids.has(id)),
  );
}

const unopenedTabs = ({branch, tabs}) => {
  const open = new Set(branch);
  return new Set(tabs.flatMap(({id}) => (open.has(id) ? [] : [id])));
};

async function forgetEmptiedContexts(matches) {
  const stored = await emptiedContexts();
  const left = stored.filter(item => !matches(item));
  if (left.length < stored.length) await browser.storage.local.set({[EMPTIED_CONTEXTS_KEY]: left});
}

async function forgetEmptiedContext({contextId, branch}) {
  const ids = new Set(branch);
  await forgetEmptiedContexts(item => item.contextId === contextId && item.branch.some(id => ids.has(id)));
}

// A saved tab that the user closes or removes after the branch closed does not come back with the branch.
async function forgetUnopenedTabs(ids) {
  const stored = await emptiedContexts();
  let changed = false;
  const items = stored.map(item => {
    const unopened = unopenedTabs(item);
    if (![...ids].some(id => unopened.has(id))) return item;
    changed = true;
    return {...item, tabs: pruneTree(item.tabs, id => !unopened.has(id) || !ids.has(id))};
  });
  if (changed) await browser.storage.local.set({[EMPTIED_CONTEXTS_KEY]: items});
}

// Saves the context with no tabs after a branch that was its whole window closed, and records what it had: the window's
// tabs, and the saved tabs that weren't open, except `gone` ones.
async function emptyContext(contextId, live, liveGroups, gone) {
  const items = await contexts();
  if (!Object.hasOwn(items, contextId)) return;
  const {groups: savedGroups = [], ...context} = items[contextId];
  const liveById = new Map(live.map(node => [node.id, node]));
  const saved = context.tabs.map(node => (liveById.has(node.id) ? node : {...node, active: false}));
  const unopened = new Set(saved.flatMap(({id}) => (liveById.has(id) ? [] : [id])));
  const tabs = markAutoSaved(
    withoutTabIds(withMissingTabs(live, followGroups(saved, liveById), gone, unopened)),
    context.tabs,
  );
  const windows = (await openWindows()).filter(win => win.contextId === contextId);
  const open = await openTabNodeIds(new Set(windows.map(win => win.id)));
  const emptied = {
    contextId,
    branch: [...liveById.keys()],
    others: tabs.flatMap(({id}) => (open.has(id) && !liveById.has(id) ? [id] : [])),
    tabs,
    groups: groupsOf(tabs, [...savedGroups, ...liveGroups]),
  };
  await browser.storage.local.set({
    [DATA_KEY]: {...items, [contextId]: {...context, tabs: [], savedAt: new Date().toISOString()}},
    [EMPTIED_CONTEXTS_KEY]: [...(await emptiedContexts()), emptied].slice(-EMPTIED_CONTEXT_LIMIT),
  });
}

// A blank or new tab without a name or note holds nothing worth saving.
function isBlankTab({url, label, note}) {
  return NEW_TAB_URLS.has(url) && !label && !note;
}

// Whether nobody has done anything with a blank tab, given as Firefox's tab and its tree node.
function isUntouchedBlank(tab, node) {
  return isBlankTab(node) && !tab.pinned && !(tab.groupId > 0) && tab.status !== "loading" && !awaitsSite(tab);
}

// The blank tab that an empty context opened with, or null once it has been used.
async function unusedBlankTab(windowId, tree) {
  const id = await browser.sessions.getWindowValue(windowId, BLANK_TAB_KEY);
  const tab = id && tree.find(node => node.id === id);
  if (!tab) return null;
  // The check that closes the tab (isUntouchedBlank) asks no more than this, except whether a page is loading in it, which
  // is saved once it is there. So what stays open is saved.
  const isUsed = tab.pinned || tab.groupId || tab.folded || tab.splitId || tree.some(node => node.parentId === id);
  if (isBlankTab(tab) && !isUsed) return tab;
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
  const open = new Set([...liveById.values()].map(node => node.groupId));
  for (const {id, groupId} of known) {
    const now = groupId && !open.has(groupId) && liveById.get(id)?.groupId;
    if (now && !ids.has(groupId)) ids.set(groupId, now);
  }
  return ids.size
    ? known.map(node => (ids.has(node.groupId) ? {...node, groupId: ids.get(node.groupId)} : node))
    : known;
}

// The tabs with the known ones that are not among them at their recorded places, except `gone` ones. A tab goes back
// under a known parent. If that parent is an `unopened` tab, it does so only while it is where closing the parent left it.
function withMissingTabs(tabs, known, gone, unopened) {
  const parents = new Map(tabs.map(node => [node.id, node.parentId]));
  const missing = known.filter(node => !parents.has(node.id) && !gone.has(node.id));
  const missingIds = new Set(missing.map(node => node.id));
  const left = new Map(pruneTree(known, id => parents.has(id)).map(node => [node.id, node.parentId]));
  let links = known
    .filter(({id, parentId}) => parents.has(id) && missingIds.has(parentId))
    .filter(({id, parentId}) => !unopened.has(parentId) || (parents.get(id) ?? null) === left.get(id))
    .map(({id, parentId}) => ({id, parentId, promotedParent: parents.get(id)}));
  for (;;) {
    const tree = restoredTree({order: known, tabs: missing, links}, tabs);
    // An unopened parent can have to leave its own place, such as a pinned one whose parent was unpinned. A tab that is
    // open does not go with it.
    const shown = new Map(pruneTree(tree, id => parents.has(id)).map(node => [node.id, node.parentId]));
    const right = links.filter(
      ({id, parentId, promotedParent}) => !unopened.has(parentId) || shown.get(id) === (promotedParent ?? null),
    );
    if (right.length === links.length) return tree;
    links = right;
  }
}

// The window's tabs, with the known tabs that are not back yet at their recorded places. `gone` tabs are not expected.
function returnedTree(live, recorded, {gone, unopened, settled, groupSettled}) {
  const liveById = new Map(live.map(node => [node.id, node]));
  const known = followGroups(recorded, liveById);
  const knownById = new Map(known.map(node => [node.id, node]));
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
  const tabs = withMissingTabs(linked, known, gone, unopened);
  const activeId = known.find(node => node.active && !liveById.has(node.id) && !gone.has(node.id))?.id;
  return activeId ? tabs.map(node => ({...node, active: node.id === activeId})) : tabs;
}

const withoutTabIds = tabs => tabs.map(({tabId, splitId, ...node}) => node);

// What a window's context should hold: its tabs and groups ({tabs, groups}), completed with what is already known about
// them while the window waits.
async function completeReturnedTree(windowId, context, live) {
  const watch = returningWindows.get(windowId);
  if (!watch || watch.contextId !== context.id || !(live.tabs.length || context.tabs?.length)) {
    return {tabs: withoutTabIds(storedTabs(live.tabs, context.tabs)), groups: groupsOf(live.tabs, live.groups)};
  }
  let known = {tabs: context.tabs ?? [], groups: context.groups ?? []};
  if (!known.tabs.length) {
    const emptied = await emptiedContext(context.id, new Set(live.tabs.map(node => node.id)));
    if (emptied) {
      known = emptied;
      watch.emptied = emptied;
      watch.unopened = unopenedTabs(emptied);
    }
  }
  for (const {id} of live.tabs) watch.unopened.delete(id);
  const here = new Set(live.tabs.map(node => node.id));
  let elsewhere = [];
  if (known.tabs.some(node => !here.has(node.id))) {
    // Tabs in another window of this context, such as one that Firefox reopened, still belong to it.
    const others = (await openWindows()).filter(win => win.contextId !== context.id);
    elsewhere = [...(await openTabNodeIds(new Set(others.map(win => win.id))))].filter(id => !watch.unopened.has(id));
  }
  const loaded = new Set(
    (await browser.tabs.query({windowId})).filter(tab => tab.status === "complete").map(tab => tab.id),
  );
  await rememberReturnedPages(windowId, live.tabs, known.tabs);
  const tabs = returnedTree(storedTabs(live.tabs, known.tabs), known.tabs, {
    gone: new Set([...watch.closed, ...elsewhere, ...(watch.emptied?.others ?? [])]),
    unopened: watch.unopened,
    settled: node => watch.ended || loaded.has(node.tabId),
    groupSettled: node => watch.ended || watch.grouped.has(node.id),
  });
  for (const node of live.tabs) if (node.groupId) watch.grouped.add(node.id);
  return {tabs: withoutTabIds(tabs), groups: groupsOf(tabs, [...known.groups, ...live.groups])};
}

// The tabs of a window that closes, as Undo close branch should bring them back, the context's saved groups, and the
// tabs closed before that the context may still have saved (`gone`). A tab whose address nobody knows is recorded as
// Firefox shows it: closing neither waits for it nor is refused.
async function closingTabs(windowId, tree, context) {
  const tabs = storedTabs(tree, context?.tabs);
  const watch = context && returningWindows.get(windowId);
  if (!watch || watch.contextId !== context.id) return {tabs, groups: [], gone: new Set()};
  const saved = new Map(context.tabs.map(node => [node.id, node]));
  return {
    tabs: tabs.map(node => {
      const before = saved.get(node.id);
      const groupSettled = watch.ended || watch.grouped.has(node.id);
      return keepKnownGroup(keepKnownPage(node, before, watch.ended), before, groupSettled);
    }),
    groups: context.groups ?? [],
    gone: new Set(watch.closed),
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
        node.reopenedAt ?? null,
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
    unopened: new Set(),
    emptied: null,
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
  const {snapshot, browserTabs} = await capture(context, windowId, {isAuto: true});
  snapshot.tabs = markAutoSaved(snapshot.tabs, [...context.tabs, ...(watch.emptied?.tabs ?? [])], userSavedIds(items));
  const here = new Set(browserTabs.map(node => node.id));
  watch.owner ||= context.tabs.some(node => here.has(node.id));
  if (!watch.owner && context.tabs.length) {
    // The saved tabs came from another window of the context, or from a save without this window. They stay, and an
    // auto-save adds this window's.
    returningWindows.delete(windowId);
    noteWindowChange(windowId);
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
    if (watch.emptied) await forgetEmptiedContext(watch.emptied);
    watch.emptied = null;
  }
  if (!ended) return;
  returningWindows.delete(windowId);
  noteWindowChange(windowId);
  // An empty context waits for its next page.
  if (browserTabs.length && !snapshot.tabs.length) await saveReturnedWindow(windowId, contextId);
}

// A window can also come back after another page was saved in its context. Once all of its tabs are open again, they join
// the saved ones, as after Undo close branch, and the window waits for later titles and addresses.
async function saveReturnedBranches() {
  const stored = await emptiedContexts();
  if (!stored.length) return;
  const open = await openTabNodeIds();
  for (const emptied of stored) {
    // Most records wait for a window that is still closed, and reading all contexts for each would slow down every new tab.
    if (!emptied.branch.every(id => open.has(id))) continue;
    const items = await contexts();
    const context = items[emptied.contextId];
    if (!context?.tabs.length) continue;
    const windows = (await openWindows()).filter(win => win.contextId === context.id);
    const here = await openTabNodeIds(new Set(windows.map(win => win.id)));
    if (!emptied.branch.some(id => here.has(id))) continue;
    const tabs = withEmptiedTabs(context.tabs, emptied, new Set(emptied.branch.filter(id => !here.has(id))));
    if (tabs.length > context.tabs.length) {
      const groups = groupsOf(tabs, [...emptied.groups, ...(context.groups ?? [])]);
      const {groups: _, ...rest} = context;
      await save(items, {...rest, tabs, ...(groups.length && {groups}), savedAt: new Date().toISOString()});
    }
    await forgetEmptiedContext(emptied);
    for (const {id} of windows) {
      const inWindow = await openTabNodeIds(new Set([id]));
      if (!emptied.branch.some(tabId => inWindow.has(tabId))) continue;
      if (!returningWindows.has(id)) waitForWindow(id, context.id, true);
      returningWindows.get(id).unopened = unopenedTabs(emptied);
    }
  }
}

// The tabs with those of the record at their places, except `gone` ones.
function withEmptiedTabs(tabs, emptied, gone) {
  const known = followGroups(emptied.tabs, new Map(tabs.map(node => [node.id, node])));
  const merged = withMissingTabs(tabs, known, new Set([...gone, ...emptied.others]), unopenedTabs(emptied));
  const saved = new Set(tabs.map(node => node.id));
  return merged.map(node => (saved.has(node.id) ? node : {...node, active: false}));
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

const closedTabIds = new Set();

// A tab closed by the user while its window waits is not expected back, and neither is one that a record lists.
function noteReturnedTabClosed(windowId, id) {
  closedTabIds.add(id);
  if (closedTabIds.size === 1) {
    void serialize(() => {
      const ids = new Set(closedTabIds);
      closedTabIds.clear();
      return forgetUnopenedTabs(ids);
    }).catch(() => {});
  }
  const watch = returningWindows.get(windowId);
  if (!watch) return;
  watch.closed.add(id);
  checkReturnedContexts();
}
