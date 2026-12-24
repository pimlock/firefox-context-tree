"use strict";

// Where the closed tabs of each open window were. Firefox reopens a tab at the index it had when it closed, which is its
// old place only if the tabs come back in reverse closing order. So the order of a window's tabs keeps its closed tabs,
// however they closed, and each one that is back moves once to its place among the others. It lasts until the window
// closes or the background stops.

const CLOSED_PLACE_LIMIT = 1000;
// Window ID -> {order, closed}. `order` has {tabId, pinned} for each open tab and
// {id, pinned, isGrouped, parentGroupId} for each closed one, and `closed` has the closed ones by their stable IDs,
// oldest first.
const closedPlaces = new Map();

// Takes over the order of the window's open tabs. A closed tab stays behind the tab that was before it.
function noteTabOrder(windowId, tabs) {
  const {order, closed} = closedPlaces.get(windowId) ?? {order: [], closed: new Map()};
  const open = tabs.filter(tab => !removedTabIds.has(tab.id)).map(({id, pinned}) => ({tabId: id, pinned}));
  if (!closed.size) {
    closedPlaces.set(windowId, {order: open, closed});
    return;
  }
  const present = new Set(open.map(item => item.tabId));
  // Native ID of an open tab, or undefined for the window's start -> the closed tabs that follow it.
  const following = new Map([[undefined, []]]);
  let previous;
  for (const item of order) {
    if (item.id) following.get(previous).push(item);
    else if (present.has(item.tabId)) {
      previous = item.tabId;
      following.set(previous, []);
    }
  }
  const merged = open.flatMap(item => [item, ...(following.get(item.tabId) ?? [])]);
  closedPlaces.set(windowId, {order: [...following.get(undefined), ...merged], closed});
}

async function askTabOrder(windowId) {
  try {
    noteTabOrder(windowId, await browser.tabs.query({windowId}));
  } catch {
    // The window is gone.
    closedPlaces.delete(windowId);
  }
}

// Takes over the place of one open tab from Firefox's event. Asking for all tabs after each of many moves is slow.
function noteTabPlace(windowId, tabId, index, isPinned) {
  const place = closedPlaces.get(windowId);
  if (!place) return;
  const from = place.order.findIndex(item => item.tabId === tabId);
  const [item] = from < 0 ? [{tabId, pinned: isPinned === true}] : place.order.splice(from, 1);
  let left = index;
  const at = place.order.findIndex(other => other.tabId && left-- === 0);
  place.order.splice(at < 0 ? place.order.length : at, 0, item);
}

function forgetTabPlace(windowId, tabId) {
  const place = closedPlaces.get(windowId);
  if (place) place.order = place.order.filter(item => item.tabId !== tabId);
}

// For a tab that closed while its window stays open.
function rememberClosedPlace(windowId, tabId, node) {
  if (node?.id) forgetClosedPlaces(new Set([node.id]));
  const place = closedPlaces.get(windowId);
  const index = place?.order.findIndex(item => item.tabId === tabId) ?? -1;
  if (index < 0) return;
  if (!node?.id) {
    place.order.splice(index, 1);
    return;
  }
  const item = {
    id: node.id,
    pinned: place.order[index].pinned,
    isGrouped: tabGroupIds.has(tabId),
    parentGroupId: tabGroupIds.get(cachedTabWithId(node.parentId)),
  };
  place.order[index] = item;
  place.closed.set(node.id, item);
  if (place.closed.size > CLOSED_PLACE_LIMIT) forgetClosedPlaces(new Set([place.closed.keys().next().value]));
}

function forgetClosedPlaces(ids) {
  for (const place of closedPlaces.values()) {
    if (ids.isDisjointFrom(place.closed)) continue;
    for (const id of ids) place.closed.delete(id);
    place.order = place.order.filter(item => !ids.has(item.id));
  }
}

// Gives a tab that Chrome reopened its node. Chrome puts the tab back into its group itself, and reports that a closing
// tab left its group before it reports the close, so what is remembered of its place here can be wrong.
async function writeLostNode(tabId, node) {
  forgetClosedPlaces(new Set([node.id]));
  await writeTabNode(tabId, node);
}

// Firefox puts a tab that it reopens between two tabs of a group in that group, also when the tab was in none.
// It stays there only if its parent has joined the group since, as the tab would have done with it.
async function ungroupReopenedTabs() {
  for (const [windowId, {closed}] of [...closedPlaces]) {
    if (![...closed.values()].some(item => !item.isGrouped)) continue;
    const grouped = (await browser.tabs.query({windowId})).filter(tab => tab.groupId > 0 && !removedTabIds.has(tab.id));
    const nodes = await readTabNodes(grouped);
    const groups = new Map(grouped.map((tab, index) => [nodes[index]?.id, tab.groupId]));
    const leaving = grouped.filter(({groupId}, index) => {
      const item = closed.get(nodes[index]?.id);
      if (!item || item.isGrouped) return false;
      return groups.get(nodes[index].parentId) !== groupId || item.parentGroupId === groupId;
    });
    if (leaving.length) await browser.tabs.ungroup(leaving.map(tab => tab.id));
  }
}

// Moves the closed tabs that are open again to their places. One that is open in another window stays where the user
// puts it.
async function placeClosedTabs() {
  if (![...closedPlaces.values()].some(({closed}) => closed.size)) return;
  const open = await openTabNodeIds();
  for (const [windowId, {closed}] of [...closedPlaces]) {
    if (![...closed.keys()].some(id => open.has(id))) continue;
    const tree = await windowTree(windowId).catch(() => null);
    if (!tree) continue;
    const ids = new Map(tree.map(node => [node.tabId, node.id]));
    const order = closedPlaces
      .get(windowId)
      .order.flatMap(({tabId, id = ids.get(tabId), pinned}) =>
        id && !(tabId && closed.has(id)) ? [{id, pinned}] : [],
      );
    const placed = await placeBack(windowId, {order, tabs: [...closed.values()]}, open);
    // Each one takes its place in the order as an open tab, and the closed tabs around it stay around it.
    const place = closedPlaces.get(windowId);
    if (!place) continue;
    const back = new Map(tree.filter(node => closed.has(node.id)).map(node => [node.id, node.tabId]));
    const done = new Set(placed);
    const native = new Set([...done].map(id => back.get(id)));
    place.order = place.order.flatMap(item => {
      if (item.tabId) return native.has(item.tabId) ? [] : [item];
      if (!done.has(item.id)) return [item];
      return back.has(item.id) ? [{tabId: back.get(item.id), pinned: item.pinned}] : [];
    });
    for (const id of done) closed.delete(id);
    await askTabOrder(windowId);
  }
}

browser.tabs.onCreated.addListener(({id, windowId, index, pinned}) => {
  if (closedPlaces.has(windowId)) noteTabPlace(windowId, id, index, pinned);
  else void askTabOrder(windowId);
});
browser.tabs.onMoved.addListener((tabId, {windowId, toIndex}) => noteTabPlace(windowId, tabId, toIndex));
browser.tabs.onAttached.addListener((tabId, {newWindowId, newPosition}) => {
  if (closedPlaces.has(newWindowId)) noteTabPlace(newWindowId, tabId, newPosition);
  else void askTabOrder(newWindowId);
});
browser.tabs.onDetached.addListener((tabId, {oldWindowId}) => forgetTabPlace(oldWindowId, tabId));
browser.windows.onRemoved.addListener(windowId => closedPlaces.delete(windowId));
void browser.windows
  .getAll({windowTypes: ["normal"]})
  .then(windows => Promise.all(windows.map(({id}) => askTabOrder(id))))
  .catch(() => {});
