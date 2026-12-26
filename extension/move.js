"use strict";

async function applyTreeLinks(tree) {
  for (const tab of tree) {
    await writeTabNode(tab.tabId, tab);
  }
}

// Native ID of each closed tab that Firefox may still have in the strip -> its window. Firefox reports a close at once, but
// the tab counts in every index until its closing animation has ended, which takes about 0.15 s.
const leavingTabs = new Map();
const LEAVING_POLL_MS = 25;
const LEAVING_WAIT_MS = 1000;

browser.tabs.onRemoved.addListener((tabId, {windowId, isWindowClosing}) => {
  if (!isWindowClosing) leavingTabs.set(tabId, windowId);
});
browser.windows.onRemoved.addListener(windowId => {
  for (const [tabId, id] of leavingTabs) if (id === windowId) leavingTabs.delete(tabId);
});

// Native ID of each open tab that has changed windows -> the window that it went to last.
const newWindowIds = new Map();
browser.tabs.onAttached.addListener((tabId, {newWindowId}) => newWindowIds.set(tabId, newWindowId));
browser.tabs.onRemoved.addListener(tabId => newWindowIds.delete(tabId));

// Whether the tab, which was in the window, has closed or gone to another one.
function hasLeftWindow({tabId}, windowId) {
  return removedTabIds.has(tabId) || (newWindowIds.get(tabId) ?? windowId) !== windowId;
}

// Waits until the closed tabs of the window have left the strip, before tabs move or open there at an index. The tree
// doesn't have them, so until then its indexes are too low for Firefox. Costs nothing if no tab has closed since the last
// call.
async function closedTabsLeft(windowId) {
  for (let waited = 0; waited <= LEAVING_WAIT_MS; waited += LEAVING_POLL_MS) {
    const leaving = [...leavingTabs].flatMap(([tabId, id]) => (id === windowId ? [tabId] : []));
    if (!leaving.length) return;
    const listed = new Set((await browser.tabs.query({windowId}).catch(() => [])).map(tab => tab.id));
    for (const tabId of leaving) if (!listed.has(tabId)) leavingTabs.delete(tabId);
    if (!leaving.some(tabId => listed.has(tabId))) return;
    await new Promise(resolve => setTimeout(resolve, LEAVING_POLL_MS));
  }
}

// The window that tabs are moving to, while they do: {windowId, moving, hasChanged}. `moving` has their native IDs, and
// `hasChanged` says that other tabs came there or moved, or that a tab has gone, since the last look at its strip.
let arrival = null;
function noteArrivalChange(windowId, tabId) {
  if (arrival?.windowId === windowId && !arrival.moving.has(tabId)) arrival.hasChanged = true;
}
browser.tabs.onCreated.addListener(({id, windowId}) => noteArrivalChange(windowId, id));
browser.tabs.onRemoved.addListener((_tabId, {windowId}) => noteArrivalChange(windowId));
browser.tabs.onMoved.addListener((tabId, {windowId}) => noteArrivalChange(windowId, tabId));
browser.tabs.onAttached.addListener((tabId, {newWindowId}) => noteArrivalChange(newWindowId, tabId));
browser.tabs.onDetached.addListener((_tabId, {oldWindowId}) => noteArrivalChange(oldWindowId));

// Moves the rows to the window, one behind the other. `before` has the native IDs of the tabs that are before their place
// there, and `pinnedBefore` of those before the place of the pinned ones. Without `before`, they go to the end. Those that
// are not pinned go in the group, if there is one.
async function moveRows(rows, windowId, {pinnedBefore, before, groupId}) {
  arrival = {windowId, moving: new Set(rows.flat().map(tab => tab.tabId)), hasChanged: false};
  const [pinnedPlace, place] = [pinnedBefore, before];
  let hasEverChanged = false;
  try {
    for (const row of rows) {
      if (arrival.hasChanged) {
        hasEverChanged = true;
        await closedTabsLeft(windowId);
        arrival.hasChanged = false;
        const strip = (await browser.tabs.query({windowId})).map(tab => tab.id);
        const upToDate = list => strip.slice(0, endOf(strip, list));
        pinnedBefore = upToDate(pinnedBefore);
        before &&= upToDate(before);
      }
      const ids = row.map(tab => tab.tabId);
      const {pinned} = row[0];
      await moveNativeTabs(row, windowId, pinned ? pinnedBefore.length : (before?.length ?? -1));
      if (pinned) {
        before &&= before.toSpliced(pinnedBefore.length, 0, ...ids);
        pinnedBefore = [...pinnedBefore, ...ids];
      } else before &&= [...before, ...ids];
    }
    // A tab can also have gone or come while Firefox had a call already.
    if (!hasEverChanged && !arrival.hasChanged) return;
    const tree = await windowTree(windowId);
    const order = new Map(rows.flat().map((tab, index) => [tab.tabId, index]));
    const moved = tree.filter(tab => order.has(tab.tabId)).sort((a, b) => order.get(a.tabId) - order.get(b.tabId));
    const others = tree.filter(tab => !order.has(tab.tabId));
    const natives = others.map(tab => tab.tabId);
    const pinned = others.filter(tab => tab.pinned).length;
    const at = place ? Math.max(groupSlot(others, endOf(natives, place), groupId), pinned) : others.length;
    const desired = others.toSpliced(at, 0, ...moved.filter(tab => !tab.pinned).map(tab => ({...tab, groupId})));
    desired.splice(endOf(natives, pinnedPlace), 0, ...moved.filter(tab => tab.pinned));
    if (desired.some((tab, index) => tab.tabId !== tree[index].tabId)) {
      await reorderTabs(windowId, tree, desired, moved);
    }
  } finally {
    arrival = null;
  }
}

// The index in the strip right behind the last tab of the list that is still there.
function endOf(strip, list) {
  return strip.indexOf(list.findLast(id => strip.includes(id))) + 1;
}

// Moves a tab, both tabs of a split view (see splitUnits), or a row of other tabs, so that the first one gets the index
// and the others follow in the given order. Firefox moves a row one after the other, as if every tab had a call of its own.
async function moveNativeTabs(unit, windowId, index) {
  const ids = unit.map(tab => tab.tabId);
  const left = ids.length > 1 && unit[0].splitId ? await showHiddenSplit(ids, windowId) : null;
  let result;
  try {
    result = [await browser.tabs.move(ids.length > 1 ? ids : ids[0], {windowId, index})].flat();
  } catch (error) {
    // The tabs stay, so closing one later must not go to the tab that was in front now.
    if (left) for (const id of ids) await browser.tabs.update(id, {successorTabId: -1}).catch(() => {});
    throw error;
  } finally {
    if (left) await browser.tabs.update(left.id, {active: true}).catch(() => {});
  }
  for (const tab of unit) {
    const moved = result.find(item => item?.id === tab.tabId);
    invariant(moved && moved.windowId === windowId, "moveFailed", tab.title);
  }
  return result[0];
}

// Unloaded tabs that go to another window in one call. It saves most of the time, which is spent between the calls. Loaded
// tabs gain little, and Firefox's window would freeze for longer.
const MOVED_ACROSS_AT_ONCE = 10;

// Puts tabs that go to another window in rows that moveNativeTabs can move in one call. A loaded tab and a split view move
// by themselves, and pinned tabs go to another place than the others. `unloaded` has native IDs.
function rowsAcross(tabs, unloaded) {
  const rows = [];
  const canJoin = unit => unloaded.has(unit[0].tabId) && !unit[0].splitId;
  for (const unit of splitUnits(tabs)) {
    const row = rows.at(-1);
    const joins = row?.length < MOVED_ACROSS_AT_ONCE && row[0].pinned === unit[0].pinned;
    if (joins && canJoin(row) && canJoin(unit)) row.push(...unit);
    else rows.push([...unit]);
  }
  return rows;
}

// Firefox loses the pages of a split view that was shown before and is hidden when it changes windows: both tabs arrive
// blank (bug 2065127). It keeps them when the split view is in front, so it is shown for the move. Returns the tab that
// was in front before, or null when nothing changed.
async function showHiddenSplit(ids, windowId) {
  const tabs = await Promise.all(ids.map(id => browser.tabs.get(id)));
  const [{windowId: sourceId}] = tabs;
  if (sourceId === windowId || tabs.some(tab => tab.active) || tabs.every(tab => tab.discarded)) return null;
  const [front] = await browser.tabs.query({windowId: sourceId, active: true});
  if (!front) return null;
  // Without a successor, Firefox would show the tab beside the split view next, which loads it and counts as a view.
  for (const id of ids) await browser.tabs.update(id, {successorTabId: front.id});
  await browser.tabs.update(ids[0], {active: true});
  return front;
}

// A new window bound to a context that has no tabs yet. Its blank tab is removed once
// the moved tabs arrive. Without `follow`, it does not stay in front.
async function openNewContextWindow(context, follow) {
  const created = await openBlankWindow(follow);
  try {
    const [blank] = await browser.tabs.query({windowId: created.id});
    await browser.sessions.setWindowValue(created.id, WINDOW_KEY, context.id);
    return {targetId: created.id, blankId: blank.id};
  } catch (error) {
    await browser.windows.remove(created.id).catch(() => {});
    throw error;
  }
}

// The windows that had focus, latest first.
let recentWindowIds = [];
browser.windows.onFocusChanged.addListener(windowId => {
  if (windowId === browser.windows.WINDOW_ID_NONE) return;
  recentWindowIds = [windowId, ...recentWindowIds.filter(id => id !== windowId)].slice(0, 10);
});

browser.windows.onRemoved.addListener(windowId => {
  recentWindowIds = recentWindowIds.filter(id => id !== windowId);
});

async function focusedWindowId() {
  return (await browser.windows.getAll()).find(win => win.focused)?.id;
}

// If the window `openedId` is in front, brings back the one that was in front last before it: `focusedId`, unless the
// user has gone to another one since.
async function returnFocus(focusedId, openedId) {
  if (focusedId === undefined || (await focusedWindowId()) !== openedId) return;
  const windowId = recentWindowIds.find(id => id !== openedId) ?? focusedId;
  await browser.windows.update(windowId, {focused: true}).catch(() => {});
  // The user may have gone to another window while this one was coming back. Firefox reports that before it answers.
  await focusedWindowId();
  const latestId = recentWindowIds.find(id => id !== windowId);
  if (latestId !== openedId && recentWindowIds.includes(openedId)) {
    await browser.windows.update(latestId, {focused: true}).catch(() => {});
  }
}

// Firefox puts every new window in front, also with `focused: false`. Unless it should stay there, focus goes back at
// once, and only once: from then on, a window in front is the user's choice. A new window can take focus from a window
// the user has gone to while it starts, so that one gets it back.
async function openBlankWindow(inFront = false) {
  const focusedId = inFront ? undefined : await focusedWindowId();
  const created = await browser.windows.create({url: "about:blank", focused: inFront});
  await returnFocus(focusedId, created.id);
  return created;
}

async function tabClosed({tabId}) {
  return removedTabIds.has(tabId) || !(await browser.tabs.get(tabId).catch(() => null));
}

// Undoes something for a tab, unless the tab has closed.
async function undoFor(tab, undo) {
  try {
    await undo();
  } catch (error) {
    if (!(await tabClosed(tab))) throw error;
  }
}

async function anyClosed(tabs) {
  return (await Promise.all(tabs.map(tabClosed))).some(Boolean);
}

// After a move that the user made into the window of an empty context, its blank tab is not needed any more. It closes
// last, when everything is saved, and only if nobody has used it. A tool's move leaves it, as nothing told the user.
async function withoutUnusedBlank(result) {
  const tree = await windowTree(result.windowId);
  const blank = await unusedBlankTab(result.windowId, tree);
  // Another tab beside it means that the user has begun to work in the window.
  if (!blank || tree.length !== result.moved + 1) return result;
  const tab = await browser.tabs.get(blank.tabId);
  if (!isUntouchedBlank(tab, blank)) return result;
  const moved = tree.find(node => node !== blank);
  if (tab.active) await browser.tabs.update(moved.tabId, {active: true});
  await browser.tabs.remove(blank.tabId);
  return result;
}

async function moveTabs(
  {
    windowId,
    contextId,
    newContextName,
    targetWindowId,
    tabIds,
    includeDescendants = false,
    wholeGroup = false,
    onlyListed = false,
    savesPlaceholder = true,
    targetId,
    targetGroupId,
    position,
  },
  follow = false,
) {
  invariant(Array.isArray(tabIds) && tabIds.length && tabIds.every(id => typeof id === "string"), "moveSelection");
  const creating = newContextName !== undefined;
  const toWindow = targetWindowId !== undefined;
  invariant([creating, contextId !== undefined, toWindow].filter(Boolean).length === 1, "moveDestination");
  const isPlaced = [targetId, targetGroupId, position].some(value => value !== undefined);
  // Tabs go beside or under a tab, and then have its parent and group. A whole group stays by itself.
  const placing = isPlaced && !wholeGroup;
  if (placing) {
    invariant(["before", "after", "inside"].includes(position), "invalidPlacement");
    invariant(typeof targetId === "string", "placementTabMissing");
  }
  const items = await contexts();
  const windows = await openWindows();
  const sourceWindow = windows.find(win => win.id === windowId);
  invariant(sourceWindow, "sourceWindowNotFound");
  let destination = null;
  let liveDestination = null;
  if (toWindow) {
    invariant(targetWindowId !== windowId, "moveSameContext");
    liveDestination = windows.find(win => win.id === targetWindowId);
    invariant(liveDestination, "windowNotFound");
    destination = liveDestination.contextId ? contextById(items, liveDestination.contextId) : null;
    invariant(!destination || sourceWindow.contextId !== destination.id, "moveSameContext");
  } else {
    destination = creating ? {...namedContext(items, {}, newContextName), tabs: []} : contextById(items, contextId);
    invariant(sourceWindow.contextId !== destination.id, "moveSameContext");
    liveDestination = !creating && windows.find(win => win.contextId === destination.id);
  }
  const source = sourceWindow.contextId ? contextById(items, sourceWindow.contextId) : null;
  if (liveDestination) await closedTabsLeft(liveDestination.id);
  const shown = await windowTree(windowId);
  const tree = source ? await withNewerFields(shown, source, windowId) : shown;
  invariant(
    tabIds.every(id => tree.some(tab => tab.id === id)),
    "moveTabMissing",
  );
  // Firefox moves both tabs of a split view.
  const chosenIds = withSplits(tree, tabIds, includeDescendants === true);
  // Without this, a tab that the user put in a split view since a tool's move was approved would go too.
  invariant(!onlyListed || chosenIds.size === new Set(tabIds).size, "tabsChangedDuringExecution");
  const {transferred: parted, remaining} = partitionTree(tree, [...chosenIds], false);
  const chosen = joinSplits(parted);
  // A group that moves with all of its tabs stays a group; other tabs leave theirs. A tab dragged to a window goes where
  // it is dropped, so it leaves its group also when it is the only tab there, as in Firefox.
  const transferred =
    toWindow && !wholeGroup ? chosen.map(({groupId: _, ...tab}) => tab) : wholeGroupsOnly(chosen, tree);
  const groups = tree.some(tab => tab.groupId) ? await windowGroups(windowId) : [];

  if (!liveDestination) {
    // A tab that was dragged out of the context's window can still be saved there, as an auto-save had saved it. The open
    // one takes its place.
    const moving = new Set(transferred.map(tab => tab.id));
    const replaced = new Set(destination.tabs.filter(tab => tab.autoSaved && moving.has(tab.id)).map(tab => tab.id));
    if (replaced.size) destination = {...destination, tabs: pruneTree(destination.tabs, id => !replaced.has(id))};
  }
  const destinationTabs = liveDestination ? await windowTree(liveDestination.id) : destination.tabs;
  const destinationIds = new Set(destinationTabs.map(tab => tab.id));
  invariant(!transferred.some(tab => destinationIds.has(tab.id)), "moveDuplicateTab");
  const focusedId = follow && !liveDestination ? await focusedWindowId() : undefined;
  if (isPlaced && wholeGroup) groupPlace(destinationTabs, {targetId, targetGroupId, position});
  if (placing) {
    const target = destinationTabs.find(tab => tab.id === targetId);
    invariant(target, "placementTabMissing");
    if (position === "inside") for (const tab of transferred) if (!tab.parentId) validatePinnedParent(tab, target);
  }

  const fillsEmpty = creating || (!liveDestination && !destination.tabs.length);
  const {targetId: destinationWindowId, blankId} = fillsEmpty
    ? await openNewContextWindow(destination, follow)
    : toWindow
      ? {targetId: liveDestination.id}
      : {targetId: await openContext(destination, windows, false, !follow)};
  const destinationTree = fillsEmpty ? [] : liveDestination ? destinationTabs : await windowTree(destinationWindowId);
  const placementTarget = placing ? destinationTree.find(tab => tab.id === targetId) : null;
  if (placing) invariant(placementTarget, "placementTabMissing");
  const destinationById = new Map(destinationTree.map(tab => [tab.id, tab]));
  const pinned = destinationTree.filter(tab => tab.pinned).length;
  let placeholder;
  let unfoldedTarget = false;
  try {
    if (!remaining.length) {
      placeholder = await browser.tabs.create({windowId, url: "about:blank"});
      if (!savesPlaceholder) {
        const blank = (await windowTree(windowId)).find(tab => tab.tabId === placeholder.id);
        if (blank) await browser.sessions.setWindowValue(windowId, BLANK_TAB_KEY, blank.id);
      }
    }
    const unloaded = new Set((await browser.tabs.query({windowId, discarded: true})).map(tab => tab.id));
    const at = placementTarget ? placementIndex(destinationTree, placementTarget.id, position) : pinned;
    let slot;
    if (placementTarget) slot = groupSlot(destinationTree, Math.max(at, pinned), placementTarget.groupId);
    else if (isPlaced) slot = groupPlace(destinationTree, {targetId, targetGroupId, position});
    const natives = destinationTree.map(tab => tab.tabId);
    await moveRows(rowsAcross(transferred, unloaded), destinationWindowId, {
      pinnedBefore: natives.slice(0, Math.min(at, pinned)),
      before: slot === undefined ? undefined : natives.slice(0, slot),
      groupId: placementTarget?.groupId,
    });

    if ([...tree, ...destinationTree].some(tab => tab.groupId)) {
      // Tabs placed at a tab of a group join that group, as Firefox does not nest groups.
      const joined = placementTarget?.groupId;
      const members = transferred.map(tab => ({tabId: tab.tabId, groupId: (!tab.pinned && joined) || tab.groupId}));
      await applyGroups(destinationWindowId, members, [...groups, ...(await windowGroups(destinationWindowId))]);
    }

    const parentId = placementTarget ? (position === "inside" ? placementTarget.id : placementTarget.parentId) : null;
    const movedNodes = placementTarget
      ? transferred.map(tab =>
          tab.parentId === null ? {...tab, parentId: allowedParent(destinationById, tab, parentId)} : tab,
        )
      : transferred;
    await applyTreeLinks(movedNodes);
    // A tab that comes back can find its children there.
    if (destinationTree.length) {
      await keepShownParents(destinationWindowId, destinationTree, new Set(transferred.map(tab => tab.id)));
      await gatherBranches(destinationWindowId, new Set(transferred.map(tab => tab.id)));
    }
    if (placementTarget && position === "inside" && placementTarget.folded) {
      await writeTabNode(placementTarget.tabId, {
        ...(await withStoredParent(placementTarget, destinationWindowId)),
        folded: false,
      });
      unfoldedTarget = true;
    }
    const originalParents = new Map(tree.map(tab => [tab.id, tab.parentId]));
    await applyTreeLinks(remaining.filter(tab => tab.parentId !== originalParents.get(tab.id)));
    await keepShownParents(windowId, tree, new Set(transferred.map(tab => tab.id)));
    await gatherBranches(windowId, orphans(tree, remaining));
    const selected =
      follow || fillsEmpty
        ? (transferred.find(tab => tab.active) ?? transferred.find(tab => tab.id === tabIds[0]))
        : destinationTree.find(tab => tab.active && !hasLeftWindow(tab, destinationWindowId));
    if (selected) await browser.tabs.update(selected.tabId, {active: true});
    if (fillsEmpty) await browser.tabs.remove(blankId);

    if (destination || source) {
      const next = {...items};
      const moved = transferred.map(tab => tab.id);
      if (destination) {
        next[destination.id] = withWindow(await captureChange(destination, destinationWindowId, {added: moved}));
      }
      if (source) {
        next[source.id] = withWindow(await captureChange(source, windowId, {removed: transferred}));
      }
      await browser.storage.local.set({[DATA_KEY]: next});
    }
  } catch (error) {
    try {
      // Unless the user has been elsewhere, the destination is only in front because the move opened it.
      if ((recentWindowIds.find(id => id !== destinationWindowId) ?? focusedId) === focusedId) {
        await returnFocus(focusedId, destinationWindowId);
      }
      const targetIds = new Set((await browser.tabs.query({windowId: destinationWindowId})).map(tab => tab.id));
      const transferredIds = new Set(transferred.map(tab => tab.tabId));
      let index = 0;
      for (const unit of splitUnits(tree)) {
        const open = [];
        for (const tab of unit) if (!(await tabClosed(tab))) open.push(tab);
        const back = open.filter(tab => transferredIds.has(tab.tabId) && targetIds.has(tab.tabId));
        if (back.length) await undoFor(back[0], () => moveNativeTabs(back, windowId, index));
        index += open.length;
      }
      if (groups.length) await applyGroups(windowId, tree, groups);
      for (const tab of tree) await undoFor(tab, () => writeTabNode(tab.tabId, tab));
      if (unfoldedTarget) {
        await undoFor(placementTarget, async () =>
          writeTabNode(placementTarget.tabId, {
            ...(await withStoredParent(placementTarget, destinationWindowId)),
            folded: true,
          }),
        );
      }
      const selected = tree.find(tab => tab.active);
      const destActive = !fillsEmpty && destinationTree.find(tab => tab.active);
      for (const tab of [selected, destActive]) {
        if (tab) await undoFor(tab, () => browser.tabs.update(tab.tabId, {active: true}));
      }
      if (placeholder) await browser.tabs.remove(placeholder.id);
      // The source window is gone when its last tab closed. Firefox quits without any window, so the new one then stays.
      if (fillsEmpty && (await browser.windows.getAll()).length > 1) {
        await browser.windows.remove(destinationWindowId).catch(() => {});
      }
    } catch {
      throw contextTreeError("moveRollbackFailed");
    }
    const missing = error.code === "moveFailed" || /^Invalid (tab|window) ID/.test(error.message);
    if (missing && (await anyClosed([...tree, ...destinationTree]))) throw contextTreeError("moveTabClosed");
    throw error;
  }
  if (follow) {
    try {
      await browser.windows.update(destinationWindowId, {focused: true});
    } catch (error) {
      throw contextTreeError("moveFocusFailed", destination?.name ?? "the target window", error.message);
    }
  }
  return {moved: transferred.length, contextId: destination?.id ?? null, windowId: destinationWindowId};
}
