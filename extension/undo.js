"use strict";

const BRANCH_UNDO_KEY = "branchUndo.v1";
const CLOSED_TOGETHER_LIMIT = 10;

// The latest closes of several tabs at once, oldest first: {windowId, order, tabs, placed}, as in the record that
// closeRecord returns. They last until the background restarts.
const closedTogether = [];

// The recently closed tabs of a window, as Firefox lists them, newest first. In Chrome, window 0 is one that is gone.
async function closedTabSessions(windowId) {
  return (await browser.sessions.getRecentlyClosed({})).flatMap(({tab}) =>
    tab?.sessionId && [windowId, 0].includes(tab.windowId) ? [tab] : [],
  );
}

// Firefox's closed windows, newest first.
async function closedWindowSessions() {
  return (await browser.sessions.getRecentlyClosed({})).flatMap(({window}) =>
    window?.sessionId ? [window.sessionId] : [],
  );
}

// Stable IDs of the tabs open in Firefox's windows, or in the given ones.
async function openTabNodeIds(windowIds) {
  const tabs = (await browser.tabs.query({})).filter(
    tab => !tab.incognito && !removedTabIds.has(tab.id) && (!windowIds || windowIds.has(tab.windowId)),
  );
  return new Set((await readTabNodes(tabs)).flatMap(node => (node?.id ? [node.id] : [])));
}

// Firefox's entries for the closed tabs of the branch: the ones the close added, matched by address, so that a tab
// closed along with the branch but not part of it stays in the list after an undo.
async function branchSessions(windowId, tabs, earlier) {
  const urls = tabs.map(tab => tab.url);
  return (await closedTabSessions(windowId)).flatMap(({sessionId, url}) => {
    const index = earlier.has(sessionId) ? -1 : urls.indexOf(url);
    if (index < 0) return [];
    urls.splice(index, 1);
    return [sessionId];
  });
}

// What Undo close branch, or the sidebar's undo, needs to bring `tabs` back.
// When the branch was every tab of its window, Firefox closed the window and recorded it as a closed window instead
// of closed tabs: the newest closed window that was not there before the close.
async function closeRecord(
  id,
  branch,
  windowId,
  contextId,
  tree,
  tabs,
  closed,
  earlier,
  earlierWindows,
  groups = [],
  emptied = false,
) {
  const sessions = await branchSessions(windowId, tabs, earlier);
  const windowSession = earlierWindows
    ? ((await closedWindowSessions()).find(sessionId => !earlierWindows.has(sessionId)) ?? null)
    : null;
  const context = contextId ? (await contexts())[contextId] : null;
  const order = tree.map(({id, parentId, pinned}) => ({id, parentId, pinned}));
  const restoredIds = new Set(tabs.map(tab => tab.id));
  const promoted = new Map(pruneTree(order, id => !closed.has(id)).map(node => [node.id, node.parentId]));
  const links = tree
    .filter(tab => !closed.has(tab.id) && restoredIds.has(tab.parentId))
    .map(tab => ({id: tab.id, parentId: tab.parentId, promotedParent: promoted.get(tab.id)}));
  return {
    id,
    branch,
    windowId,
    contextId: contextId ?? null,
    savedAt: context?.savedAt ?? null,
    order,
    tabs: tabs.map(({tabId, ...node}) => node),
    links,
    groups: groupsOf(tabs, groups),
    sessions,
    windowSession,
    // Firefox lists a closed window only when its pages have answered, which a busy page can delay.
    ...(earlierWindows && !windowSession && {earlierWindows: [...earlierWindows]}),
    emptied,
  };
}

// Windows whose branch is back, and that Firefox did not list as closed when they closed.
const LATE_WINDOW_MS = 120000;
let lateWindows = [];
const urlsOf = tabs => JSON.stringify(tabs.map(tab => tab.url).sort());

// Forgets such a window once Firefox lists it, recognized by its tabs, so that Reopen Closed Window doesn't open a second
// copy. Runs whenever Firefox's list changes. Once the window that the undo opened has closed too, nothing is forgotten: the
// one listed can be that one, and the only copy.
async function forgetLateWindows() {
  if (!lateWindows.length) return;
  const closed = await browser.sessions.getRecentlyClosed({});
  const open = new Set((await browser.windows.getAll()).map(win => win.id));
  lateWindows = lateWindows.filter(item => open.has(item.windowId) && item.until > Date.now());
  for (const {window} of closed) {
    if (!window?.sessionId || !window.tabs) continue;
    const urls = urlsOf(window.tabs);
    const late = lateWindows.find(item => !item.earlier.has(window.sessionId) && item.urls === urls);
    if (!late) continue;
    lateWindows = lateWindows.filter(item => item !== late);
    await browser.sessions.forgetClosedWindow(window.sessionId).catch(() => {});
  }
}

// Undo close branch brings the tabs back as new tabs, so Firefox's closed entries for them would reopen them a
// second time.
async function forgetBranchSessions(undo, windowId) {
  const sessions = new Set(undo.sessions ?? []);
  for (const {sessionId} of await closedTabSessions(undo.windowId)) {
    if (sessions.has(sessionId)) await browser.sessions.forgetClosedTab(undo.windowId, sessionId).catch(() => {});
  }
  if (undo.windowSession) await browser.sessions.forgetClosedWindow(undo.windowSession).catch(() => {});
  if (undo.earlierWindows) {
    lateWindows.push({
      windowId,
      earlier: new Set(undo.earlierWindows),
      urls: urlsOf(undo.tabs),
      until: Date.now() + LATE_WINDOW_MS,
    });
    await forgetLateWindows();
  }
  const restored = new Set(undo.tabs.map(tab => tab.id));
  for (const record of closedTogether) record.tabs = record.tabs.filter(tab => !restored.has(tab.id));
}

// Where the tab at `index` of the recorded order goes among `tabs`, so that the tabs keep their recorded order.
function recordedPosition(order, index, tabs, known) {
  const {pinned} = order[index];
  const next = order.slice(index + 1).find(tab => known.get(tab.id) === pinned);
  const previous = order.slice(0, index).findLast(tab => known.get(tab.id) === pinned);
  return next
    ? tabs.findIndex(tab => tab.id === next.id)
    : previous
      ? tabs.findIndex(tab => tab.id === previous.id) + 1
      : pinned
        ? tabs.filter(tab => tab.pinned).length
        : tabs.length;
}

// A list of tabs in which many tabs can be put before others.
function linkedTabs(tabs) {
  const start = {};
  const cells = new Map();
  const insertAfter = (cell, tab) => {
    const added = {tab, previous: cell, next: cell.next};
    if (cell.next) cell.next.previous = added;
    cell.next = added;
    cells.set(tab.id, added);
    return added;
  };
  let last = start;
  for (const tab of tabs) last = insertAfter(last, tab);
  return {
    insertBefore: (id, tab) => insertAfter(cells.get(id).previous, tab),
    insertAt(index, tab) {
      let cell = start;
      for (let left = index; left; left--) cell = cell.next;
      insertAfter(cell, tab);
    },
    toArray() {
      const result = [];
      for (let cell = start.next; cell; cell = cell.next) result.push(cell.tab);
      return result;
    },
  };
}

function restoredTree(undo, current) {
  const list = linkedTabs(current);
  const known = new Map(current.map(tab => [tab.id, tab.pinned]));
  const archived = new Map(undo.tabs.map(tab => [tab.id, tab]));
  const parents = new Map(withoutLoops(undo.order).map(tab => [tab.id, tab.parentId]));
  // Pinned or not -> the nearest later tab of the order that is in the list. The result is that of recordedPosition for
  // each tab, without a search through both lists for each.
  const next = new Map();
  for (let index = undo.order.length - 1; index >= 0; index--) {
    const {id, pinned} = undo.order[index];
    const node = archived.get(id);
    if (node && !known.has(id)) {
      if (next.has(pinned)) list.insertBefore(next.get(pinned), node);
      else list.insertAt(recordedPosition(undo.order, index, list.toArray(), known), node);
      known.set(id, pinned);
    }
    if (known.has(id)) next.set(known.get(id), id);
  }
  const originalLinks = new Map(undo.links.map(link => [link.id, link]));
  const restored = list.toArray().map(tab => {
    const link = originalLinks.get(tab.id);
    let parentId = link && tab.parentId === link.promotedParent ? link.parentId : tab.parentId;
    while (parentId && !known.has(parentId)) parentId = parents.get(parentId);
    return parentId === tab.parentId ? tab : {...tab, parentId: parentId ?? null};
  });
  // The recorded parents and pins, and those of now, can be the other way round.
  return settlePinned(restored);
}

// Closes a blank tab unless it has started loading a page.
async function closeBlankTab({tabId}) {
  const tab = await browser.tabs.get(tabId);
  if (tab.status !== "loading" && isBlankTab(tab)) await browser.tabs.remove(tabId);
}

async function forgetBranchUndo(id) {
  const latest = (await browser.storage.local.get(BRANCH_UNDO_KEY))[BRANCH_UNDO_KEY];
  if (latest?.id === id) await browser.storage.local.remove(BRANCH_UNDO_KEY);
}

// Native IDs of tabs reopened in the background. Firefox shows them for a moment, which is no use of them.
const reopenedUnseen = new Set();

// Firefox always shows a tab that it reopens. Shows the viewed tab again.
async function showViewedAgain(viewed, reopenedId) {
  reopenedUnseen.add(reopenedId);
  await browser.tabs.update(viewed.id, {active: true}).catch(() => {});
  // The uses of both tabs that Firefox reported meanwhile wait in the queue before this.
  void serialize(() => reopenedUnseen.delete(reopenedId));
}

// Reopens a single tab from Firefox's list, as it then keeps its history, typed text and scroll position. It is not
// unloaded, which would lose the last two. When it was not the current one as it closed, the viewed tab is shown again.
// Several tabs would all be shown in turn, so they come back from the record. Returns how many reopened.
async function reopenSingleTab({windowId, branch, tabs, sessions}) {
  if (branch || tabs.length !== 1 || !sessions.length) return 0;
  if (!(await closedTabSessions(windowId)).some(tab => tab.sessionId === sessions[0])) return 0;
  const [viewed] = tabs[0].active ? [] : await browser.tabs.query({windowId, active: true});
  const restored = await browser.sessions.restore(sessions[0]).catch(() => null);
  if (!restored) return 0;
  const {id} = restored.tab;
  if (viewed) await showViewedAgain(viewed, id);
  // Firefox gives the tab its session value back, Chrome does not.
  if (!(await readTabNode({id, windowId}))?.id) await writeTabNode(id, tabs[0]);
  return 1;
}

// Undoes the latest closed branch, or the close with the given record.
async function undoClosedBranch(record) {
  const stored = record ?? (await browser.storage.local.get(BRANCH_UNDO_KEY))[BRANCH_UNDO_KEY];
  invariant(stored, "noClosedBranch");
  const reopened = record ? await reopenSingleTab(record) : 0;
  // Tabs that are open again, for example after Firefox's Reopen Closed Window, are not restored a second time.
  const open = await openTabNodeIds();
  if (stored.tabs.every(node => open.has(node.id))) {
    await forgetBranchUndo(stored.id);
    if (record) return {windowId: record.windowId, restored: reopened};
    throw contextTreeError("noClosedBranch");
  }
  // The group may have changed after the branch closed, and closed too.
  const closed = new Map((await closedGroups()).map(({group}) => [group.id, group]));
  const undo = {
    ...stored,
    tabs: stored.tabs.filter(node => !open.has(node.id)),
    groups: stored.groups?.map(group => closed.get(group.id) ?? group),
  };
  const windows = await openWindows();
  const live = windows.find(win => (undo.contextId ? win.contextId === undo.contextId : win.id === undo.windowId));
  // A reopened window that still waits is saved first, so that the branch joins its latest tabs.
  if (live) await saveReturnedContexts();
  const items = await contexts();
  const context = undo.contextId ? contextById(items, undo.contextId) : null;
  const restoredEntireWindow = stored.tabs.length === undo.order.length && context?.savedAt === undo.savedAt;
  const current = live ? await windowTree(live.id) : restoredEntireWindow ? [] : (context?.tabs ?? []);
  const merged = restoredTree(undo, current);
  const originals = new Map(current.map(tab => [tab.id, tab]));
  const added = merged.filter(tab => !originals.has(tab.id));
  const previousSelection = current.find(tab => tab.active);
  const selection = added.find(tab => tab.active) ?? previousSelection ?? merged.find(tab => tab.active) ?? merged[0];
  // When the close emptied the context, its saved tabs get the branch back, next to those saved since then.
  const refills = context && (stored.emptied || !context.tabs.length);
  const blank = live && refills ? await unusedBlankTab(live.id, current) : null;
  const base = refills && (context.tabs.length ? context.tabs : current.filter(tab => tab !== blank));
  // Tabs of the branch that are open in another window stay there, and are not saved here as well.
  const here = new Set(current.map(tab => tab.id));
  const returning = stored.tabs.filter(node => !open.has(node.id) || here.has(node.id));
  // The saved tabs that weren't open when the branch closed are saved again too, but not opened.
  const emptied =
    refills && stored.emptied && (await emptiedContext(context.id, new Set(stored.tabs.map(tab => tab.id))));
  const elsewhere = new Set(stored.tabs.filter(node => !returning.includes(node)).map(tab => tab.id));
  const refilled =
    refills && (emptied ? withEmptiedTabs(base, emptied, elsewhere) : restoredTree({...stored, tabs: returning}, base));
  const liveGroups = live && refills ? await windowGroups(live.id) : [];
  let windowId = live?.id;
  const created = [];
  const changed = [];
  const members = [];
  try {
    if (live) {
      for (const [index, node] of merged.entries()) {
        const original = originals.get(node.id);
        if (!original) {
          const tab = await createContextTab(node, windowId, index);
          created.push(tab.id);
          members.push({tabId: tab.id, groupId: node.groupId});
          if (selection.id === node.id) await browser.tabs.update(tab.id, {active: true});
        } else if (original.parentId !== node.parentId) {
          changed.push(original);
          await writeTabNode(node.tabId, node);
        }
      }
      if ([...merged, ...undo.tabs].some(tab => tab.groupId)) await applyGroups(windowId, members, undo.groups);
      await forgetClosedGroupTabs(new Set(undo.tabs.map(tab => tab.id)));
      // Tabs that stayed can have moved since.
      await gatherBranches(windowId, new Set(added.map(tab => tab.id)));
    } else {
      const tabs = merged.map(node => ({...node, active: node.id === selection.id}));
      const groups = groupsOf(tabs, [...(context?.groups ?? []), ...(undo.groups ?? [])]);
      windowId = await openContext({...context, tabs, groups}, windows, false);
    }
    if (refills) {
      const activeId = refilled.some(tab => tab.id === selection.id) ? selection.id : refilled[0].id;
      const tabs = markAutoSaved(
        refilled.map(({tabId, ...node}) => ({...node, active: node.id === activeId})),
        [...context.tabs, ...(emptied?.tabs ?? []), ...stored.tabs],
      );
      const known = [...(emptied?.groups ?? []), ...liveGroups, ...(context.groups ?? []), ...(undo.groups ?? [])];
      const groups = groupsOf(tabs, known);
      const {groups: _, ...rest} = context;
      await save(items, {...rest, tabs, ...(groups.length && {groups}), savedAt: new Date().toISOString()});
    }
    if (emptied) {
      const watch = returningWindows.get(windowId);
      if (watch) watch.unopened = unopenedTabs(emptied);
      await forgetEmptiedContext(emptied);
    }
    await browser.windows.update(windowId, {focused: true});
    await forgetBranchUndo(stored.id);
    await forgetBranchSessions(undo, windowId);
    if (blank) await closeBlankTab(blank).catch(() => {});
  } catch (error) {
    if (!live && windowId !== undefined) {
      await browser.windows.remove(windowId).catch(() => {});
    } else if (live) {
      for (const id of created.reverse()) await browser.tabs.remove(id).catch(() => {});
      for (const node of changed) {
        await writeTabNode(node.tabId, node).catch(() => {});
      }
      if (previousSelection) await browser.tabs.update(previousSelection.tabId, {active: true}).catch(() => {});
    }
    throw error;
  }
  return {windowId, restored: reopened + added.length};
}

// Firefox reopens a closed tab at the index it had when it closed. That restores the original order only
// when the tabs come back in reverse closing order, which Firefox does not keep for tabs closed together.
// Each tab of the latest closed branch that is back moves once to its recorded place among the other
// tabs, as Undo close branch would place it. Once every tab is back, there is nothing left to undo.
async function placeReopenedTabs() {
  const undo = (await browser.storage.local.get(BRANCH_UNDO_KEY))[BRANCH_UNDO_KEY];
  if (!undo) return;
  const live = (await openWindows()).find(win =>
    undo.contextId ? win.contextId === undo.contextId : win.id === undo.windowId,
  );
  if (!live) {
    // The branch's tabs are back in another window, for example the one Firefox's Reopen Closed Window opened.
    const open = await openTabNodeIds();
    if (undo.tabs.every(({id}) => open.has(id))) await browser.storage.local.remove(BRANCH_UNDO_KEY);
    return;
  }
  const open = await openTabNodeIds();
  const placed = await placeBack(live.id, undo, open);
  if (undo.tabs.every(({id}) => open.has(id))) await browser.storage.local.remove(BRANCH_UNDO_KEY);
  else if (placed) await browser.storage.local.set({[BRANCH_UNDO_KEY]: {...undo, placed}});
}

// Moves the tabs of a close that are `open` again, and were not placed before, to their recorded places in the window. A
// tab that is open in another window counts as placed, so it stays where the user puts it when it comes back here.
// Returns the IDs of every tab placed so far, or null when there was none to place.
async function placeBack(windowId, {order, tabs, placed: earlier}, open) {
  const closed = new Set(tabs.map(node => node.id));
  const placed = new Set(earlier);
  const back = order.flatMap((node, index) =>
    closed.has(node.id) && !placed.has(node.id) && open.has(node.id) ? [index] : [],
  );
  if (!back.length) return null;
  // Firefox reopens a whole window with its tabs in order. Placing them one by one could take a tab out of its group.
  if (back.length === order.length) {
    const ids = new Set(order.map(({id}) => id));
    const present = (await windowTree(windowId)).flatMap(({id}) => (ids.has(id) ? [id] : []));
    if (present.length === order.length && order.every(({id}, index) => id === present[index])) return [...closed];
  }
  const place = async index => {
    const {id, pinned} = order[index];
    const tree = await windowTree(windowId);
    const node = tree.find(item => item.id === id);
    if (node?.pinned !== pinned) return;
    const others = tree.filter(item => item !== node);
    const settled = new Map(
      others.filter(item => !closed.has(item.id) || placed.has(item.id)).map(item => [item.id, item.pinned]),
    );
    // Its recorded place can be inside a group made since then.
    const position = groupSlot(others, recordedPosition(order, index, others, settled), node.groupId);
    if (position !== tree.indexOf(node)) {
      await reorderTabs(windowId, tree, [...others.slice(0, position), node, ...others.slice(position)], [node]);
    }
  };
  for (const index of back) {
    const {id} = order[index];
    placed.add(id);
    // A tab that Firefox does not move is tried again at the next check, and does not stop the others.
    await place(index).catch(() => placed.delete(id));
  }
  // The tree can have changed since they closed, and then they go where it shows them.
  await gatherBranches(windowId, new Set(back.map(index => order[index].id))).catch(() => {});
  return [...placed];
}

function rememberClosedTogether(windowId, tree, tabs) {
  if (tabs.length < 2) return;
  const order = tree.map(({id, parentId, pinned}) => ({id, parentId, pinned}));
  closedTogether.push({windowId, order, tabs: tabs.map(({id}) => ({id}))});
  if (closedTogether.length > CLOSED_TOGETHER_LIMIT) closedTogether.shift();
}

// Does for every recent close of several tabs, also without a branch, what placeReopenedTabs does for the latest
// closed branch. Tabs closed in the same millisecond need it when Firefox's own commands reopen some of them, as
// Firefox starts with the one that closed first.
async function placeTabsClosedTogether() {
  if (!closedTogether.length) return;
  const windowIds = new Set((await openWindows()).map(win => win.id));
  const open = await openTabNodeIds();
  for (const record of [...closedTogether]) {
    const live = windowIds.has(record.windowId);
    if (live) record.placed = (await placeBack(record.windowId, record, open)) ?? record.placed;
    if (!live || record.tabs.every(({id}) => open.has(id))) closedTogether.splice(closedTogether.indexOf(record), 1);
  }
}
