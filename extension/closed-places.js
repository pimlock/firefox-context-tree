"use strict";

// Where the closed tabs of each open window were. Firefox reopens a tab at the index it had when it closed, which is its
// old place only if the tabs come back in reverse closing order. So the order of a window's tabs keeps its closed tabs,
// however they closed, and each one that is back moves once to its place among the others. It lasts until the window
// closes or the background stops.

const CLOSED_PLACE_LIMIT = 1000;
// Window ID -> {open, order, closed, moved}. `open` has {tabId, pinned} for each open tab, in order. `order` has the same, as of
// the last settleOrder, and between them {id, pinned, isGrouped, parentGroupId, node} for each closed tab. `closed` has
// the closed ones by their stable IDs, oldest first. `moved` has the native IDs of tabs that moved since settleOrder.
const closedPlaces = new Map();

// Takes over the order of the window's open tabs.
function noteTabOrder(windowId, tabs) {
  if (!closedPlaces.has(windowId))
    closedPlaces.set(windowId, {open: [], order: [], closed: new Map(), moved: new Set()});
  const open = tabs.filter(tab => !removedTabIds.has(tab.id)).map(({id, pinned}) => ({tabId: id, pinned}));
  closedPlaces.get(windowId).open = open;
}

// Brings `order` up to date with the open tabs. A closed tab stays behind the tab before it that kept its place among
// the others, as one that moved does not take the closed tabs around it along.
function settleOrder(place) {
  const {moved} = place;
  place.moved = new Set();
  if (!place.closed.size) {
    place.order = [...place.open];
    return;
  }
  const before = place.order.filter(item => item.tabId);
  if (before.length === place.open.length && before.every(({tabId}, index) => tabId === place.open[index].tabId))
    return;
  const indexes = new Map(place.open.map((item, index) => [item.tabId, index]));
  const stayed = before.filter(({tabId}) => indexes.has(tabId));
  const kept = keptInOrder(
    stayed.map(({tabId}) => ({index: indexes.get(tabId), hasMoved: moved.has(tabId)})),
    place.open.length,
  );
  // Index of an open tab that kept its place, or -1 for the window's start -> the closed tabs that follow it.
  const following = new Map([[-1, []]]);
  let previous = -1;
  for (const item of place.order) {
    if (item.id) following.get(previous).push(item);
    else if (kept.has(indexes.get(item.tabId))) {
      previous = indexes.get(item.tabId);
      following.set(previous, []);
    }
  }
  const merged = place.open.flatMap((item, index) => [item, ...(following.get(index) ?? [])]);
  place.order = [...following.get(-1), ...merged];
}

// The indexes, all below `size`, of the most tabs that are still in the given order. When two neighbours changed places,
// either one can have moved, so of equally many tabs it takes those with the fewest that moved.
function keptInOrder(tabs, size) {
  // As a binary indexed tree: the best list so far that ends below an index.
  const best = Array(size + 1).fill(null);
  let longest = null;
  for (const {index, hasMoved} of tabs) {
    let previous = null;
    for (let at = index; at; at -= at & -at) if (best[at] && !(previous?.score >= best[at].score)) previous = best[at];
    const list = {index, previous, score: (previous?.score ?? 0) + size + 1 - hasMoved};
    for (let at = index + 1; at <= size; at += at & -at) if (!(best[at]?.score >= list.score)) best[at] = list;
    if (!(longest?.score >= list.score)) longest = list;
  }
  const kept = new Set();
  for (let list = longest; list; list = list.previous) kept.add(list.index);
  return kept;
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
  const open = closedPlaces.get(windowId)?.open;
  if (!open) return;
  const from = open.findIndex(item => item.tabId === tabId);
  const [item] = from < 0 ? [{tabId, pinned: isPinned === true}] : open.splice(from, 1);
  open.splice(index, 0, item);
}

function forgetTabPlace(windowId, tabId) {
  const place = closedPlaces.get(windowId);
  if (place) place.open = place.open.filter(item => item.tabId !== tabId);
}

// For a tab that closed while its window stays open.
function rememberClosedPlace(windowId, tabId, node) {
  if (node?.id) forgetClosedPlaces(new Set([node.id]));
  const place = closedPlaces.get(windowId);
  const index = place?.open.findIndex(item => item.tabId === tabId) ?? -1;
  if (index < 0) return;
  settleOrder(place);
  const [{pinned}] = place.open.splice(index, 1);
  const at = place.order.findIndex(item => item.tabId === tabId);
  if (!node?.id) {
    place.order.splice(at, 1);
    return;
  }
  const item = {
    id: node.id,
    pinned,
    isGrouped: tabGroupIds.has(tabId),
    parentGroupId: tabGroupIds.get(cachedTabWithId(node.parentId)),
    node,
  };
  place.order[at] = item;
  place.closed.set(node.id, item);
  if (place.closed.size > CLOSED_PLACE_LIMIT) forgetClosedPlaces(new Set([place.closed.keys().next().value]));
}

// For a tab that closed while its branch moved: it would now be behind the tab `before` it, if there is one, and in a group
// or in none.
function moveClosedPlace(windowId, id, before, isGrouped) {
  const place = closedPlaces.get(windowId);
  const item = place?.closed.get(id);
  if (!item) return;
  Object.assign(item, {isGrouped, parentGroupId: undefined});
  settleOrder(place);
  place.order = place.order.filter(other => other !== item);
  const index = place.order.findIndex(other => before && (other.tabId === before.tabId || other.id === before.id));
  if (index >= 0 || !before) place.order.splice(index + 1, 0, item);
  else place.order.push(item);
}

// The node that a closed tab had, in any open window.
function closedNode(id) {
  for (const {closed} of closedPlaces.values()) if (closed.has(id)) return closed.get(id).node;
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
    if (!closedPlaces.has(windowId)) continue;
    settleOrder(closedPlaces.get(windowId));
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
    // Context Tree moved these ones, not the user.
    for (const tabId of native) place.moved.delete(tabId);
  }
}

browser.tabs.onCreated.addListener(({id, windowId, index, pinned}) => {
  if (closedPlaces.has(windowId)) noteTabPlace(windowId, id, index, pinned);
  else void askTabOrder(windowId);
});
browser.tabs.onMoved.addListener((tabId, {windowId, toIndex}) => {
  noteTabPlace(windowId, tabId, toIndex);
  closedPlaces.get(windowId)?.moved.add(tabId);
});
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
