"use strict";

// Tab tree rules. A tab tree is an ordered array of tab nodes ({id, parentId, ...}).
// Pure: never reads or writes Firefox state, so every caller shares one set of rules
// and tests can exercise them directly.
//
// Invariant: when nodes leave a tree (closed, moved away, or hidden from an export),
// their children attach to their nearest surviving ancestor, or become roots.

// The tree without loops of parents, which no tree should have, but which would never end in a walk up the parents: the
// first tab of each loop goes to the top level. Returns the same array when there is no loop.
function withoutLoops(tree) {
  const parents = new Map(tree.map(tab => [tab.id, tab.parentId]));
  const checked = new Set();
  const loops = [];
  for (const {id: start} of tree) {
    const path = new Set();
    let id = start;
    while (id && !checked.has(id) && !path.has(id)) {
      path.add(id);
      id = parents.get(id);
    }
    if (id && path.has(id)) {
      const ids = [...path];
      loops.push(new Set(ids.slice(ids.indexOf(id))));
    }
    for (const seen of path) checked.add(seen);
  }
  if (!loops.length) return tree;
  const roots = new Set(loops.map(loop => tree.find(tab => loop.has(tab.id)).id));
  return tree.map(tab => (roots.has(tab.id) ? {...tab, parentId: null} : tab));
}

function descendantIds(looped, rootIds) {
  const tree = withoutLoops(looped);
  const roots = new Set(rootIds);
  const parents = new Map(tree.map(tab => [tab.id, tab.parentId]));
  const descendants = new Set();
  for (const tab of tree) {
    for (let parent = tab.parentId; parent; parent = parents.get(parent)) {
      if (roots.has(parent)) {
        descendants.add(tab.id);
        break;
      }
    }
  }
  return descendants;
}

function pruneTree(looped, survives) {
  const tree = withoutLoops(looped);
  const parents = new Map(tree.map(tab => [tab.id, tab.parentId]));
  return tree
    .filter(tab => survives(tab.id))
    .map(tab => {
      let parentId = tab.parentId;
      while (parentId && !survives(parentId)) parentId = parents.get(parentId);
      return {...tab, parentId: parentId ?? null};
    });
}

function partitionTree(tree, tabIds, includeDescendants) {
  const moving = new Set(tabIds);
  if (includeDescendants) for (const id of descendantIds(tree, moving)) moving.add(id);
  const remaining = pruneTree(tree, id => !moving.has(id));
  return {
    transferred: pruneTree(tree, id => moving.has(id)),
    remaining: gatherOrder(remaining, orphans(tree, remaining)),
  };
}

// The IDs of the tabs that have another parent in `after` than they had in `before`.
function orphans(before, after) {
  const parents = new Map(before.map(tab => [tab.id, tab.parentId]));
  return new Set(after.filter(tab => parents.get(tab.id) !== tab.parentId).map(tab => tab.id));
}

// A pinned tab is at the top level or under another pinned tab, because Firefox keeps pinned tabs first. From `parentId`
// up, returns the first tab that may be the parent, or null for the top level.
function allowedParent(byId, {pinned}, parentId) {
  let id = parentId;
  while (id && pinned && !byId.get(id)?.pinned) id = byId.get(id)?.parentId;
  return id ?? null;
}

function validatePinnedParent(node, parent) {
  if (!node.pinned || !parent || parent.pinned) return;
  throw Object.assign(new Error("A pinned tab can only be at the top level or under another pinned tab."), {
    code: "pinnedParent",
    params: [],
  });
}

// Trees saved before that rule can have a pinned tab under an unpinned one. It moves out with its branch. Loops go first,
// as the walk up to a pinned parent would never leave one.
function settlePinned(looped) {
  const tree = withoutLoops(looped);
  if (!tree.some(tab => tab.pinned && tab.parentId)) return tree;
  const byId = new Map(tree.map(tab => [tab.id, tab]));
  const settled = tree.map(tab => {
    const parentId = allowedParent(byId, tab, tab.parentId);
    return parentId === (tab.parentId ?? null) ? tab : {...tab, parentId};
  });
  return gatherOrder(settled, orphans(tree, settled));
}

function validateParent(byId, tabId, parentId) {
  // Codes match errors.js; this module stays free of other scripts' globals (ADR 0003).
  if (!(parentId === null || byId.has(parentId))) {
    throw Object.assign(new Error("Parent tab not found in this window."), {code: "parentNotFound", params: []});
  }
  const seen = new Set();
  for (let parent = parentId; parent && !seen.has(parent); parent = byId.get(parent)?.parentId) {
    seen.add(parent);
    if (parent === tabId) {
      throw Object.assign(new Error("A tab cannot be placed under its own branch."), {code: "ownBranch", params: []});
    }
  }
}

// The tree in the order the sidebar shows it: each tab followed by its children, in the tree's (native) order.
function treeOrder(tree) {
  const children = Map.groupBy(withoutLoops(tree), tab => tab.parentId ?? null);
  const walk = parentId => (children.get(parentId) ?? []).flatMap(tab => [tab, ...walk(tab.id)]);
  return walk(null);
}

// The tree in the order that Firefox's tab strip can have: like treeOrder, with the pinned tabs first and the tabs of a
// split view next to each other.
function stripOrder(tree) {
  const shown = treeOrder(tree);
  return joinSplits([...shown.filter(tab => tab.pinned), ...shown.filter(tab => !tab.pinned)]);
}

// Split views. Firefox shows two tabs side by side, and they have the same `splitId`. In the tab strip they are always
// next to each other, in one group or none, and Firefox moves and groups them as one.

// The tabs in units that Firefox moves as one: a split view, or a single tab.
function splitUnits(tabs) {
  const units = Map.groupBy(tabs, tab => tab.splitId ?? tab);
  return [...units.values()];
}

// The tabs in an order that the strip can have: a tab that is apart from the other one of its split view joins it, at the
// place of the first of the two. So a tab between them goes after both.
function joinSplits(tabs) {
  return tabs.some(tab => tab.splitId) ? splitUnits(tabs).flat() : tabs;
}

// The tabs of `tabs`, in which split views are together, with the two of each in the order they have in `tree`: only the
// user changes the sides of a split view.
function keepSides(tabs, tree) {
  if (!tabs.some(tab => tab.splitId)) return tabs;
  const places = new Map(tree.map((tab, index) => [tab.id, index]));
  return splitUnits(tabs).flatMap(unit => unit.toSorted((a, b) => places.get(a.id) - places.get(b.id)));
}

// The other tab of the tab's split view.
function splitPartner(tree, {id, splitId}) {
  return splitId ? tree.find(tab => tab.splitId === splitId && tab.id !== id) : undefined;
}

// The IDs with those of the tabs that Firefox moves along, and with `includeBranches` the branches of them all.
function withSplits(tree, ids, includeBranches = true) {
  const all = new Set(ids);
  for (let size = -1; size !== all.size; ) {
    size = all.size;
    if (includeBranches) for (const id of descendantIds(tree, all)) all.add(id);
    const splits = new Set(tree.filter(tab => tab.splitId && all.has(tab.id)).map(tab => tab.splitId));
    for (const tab of tree) if (splits.has(tab.splitId)) all.add(tab.id);
  }
  return all;
}

// The index in `tabs`, which does not hold the placed tab, for a tab placed at the target: just before it, after its
// branch, or as its last child. Nothing fits between the two tabs of a split view, so a place there is after both.
function placementIndex(tabs, targetId, position) {
  const index = tabs.findIndex(tab => tab.id === targetId);
  if (position === "inside") return branchEnd(tabs, targetId);
  const partner = splitPartner(tabs, tabs[index]);
  if (position === "before" && !(partner && tabs.indexOf(partner) < index)) return index;
  const end = branchEnd(tabs, targetId);
  // The branch of a partner above the target goes on after this place.
  if (!partner || descendantIds(tabs, [partner.id]).has(targetId)) return end;
  return Math.max(end, branchEnd(tabs, partner.id));
}

// The tree with the tabs in `ids` and their branches where stripOrder has them. The other tabs keep their order.
function gatherOrder(tree, ids) {
  if (!ids.size) return tree;
  const moving = withSplits(tree, ids);
  const desired = tree.filter(tab => !moving.has(tab.id));
  const order = stripOrder(tree);
  order.forEach((tab, position) => {
    if (!moving.has(tab.id)) return;
    const after = position ? desired.indexOf(order[position - 1]) + 1 : 0;
    // The strip can have the pinned tabs in another order.
    const pinned = desired.filter(item => item.pinned).length;
    const at = tab.pinned ? Math.min(after, pinned) : Math.max(after, pinned);
    desired.splice(groupSlot(desired, at, tab.groupId), 0, tab);
  });
  return keepSides(desired, tree);
}

// Moves an insertion index in `tabs` out of the middle of a split view, and out of the middle of a group, or into
// `groupId`'s tabs when it is given.
function groupSlot(tabs, wanted, groupId) {
  const splitId = tabs[wanted]?.splitId;
  const index = splitId && tabs[wanted - 1]?.splitId === splitId ? wanted + 1 : wanted;
  const first = groupId ? tabs.findIndex(tab => tab.groupId === groupId) : -1;
  if (first >= 0) {
    return Math.max(first, Math.min(index, tabs.findLastIndex(tab => tab.groupId === groupId) + 1));
  }
  const around = tabs[index]?.groupId;
  if (!around || tabs[index - 1]?.groupId !== around) return index;
  return tabs.findLastIndex(tab => tab.groupId === around) + 1;
}

// Index just past the tab and every tab of its branch, in the tree's (native) order.
function branchEnd(tree, id) {
  const below = descendantIds(tree, [id]);
  let end = tree.findIndex(tab => tab.id === id);
  tree.forEach((tab, index) => {
    if (below.has(tab.id)) end = Math.max(end, index);
  });
  return end + 1;
}

// Single-tab moves ({id, index, after}, where index is the tab's index after the move, and `after` the ID of the tab
// before it then) that turn the `current` order of IDs into `desired`, which holds the same IDs, by moving only the IDs
// in `moving`. The others must keep their order. `groups` has the group of each ID whose group moves whole. Such a group
// moves first as one ({groupId, index}, where index is counted without its tabs), so that it never becomes empty.
function blockMoves(current, desired, moving, groups = new Map()) {
  let order = [...current];
  const moves = [];
  const moved = new Set();
  desired.forEach((id, index) => {
    if (!moving.has(id)) return;
    const groupId = groups.get(id);
    if (groupId && !moved.has(groupId)) {
      moved.add(groupId);
      const members = order.filter(other => groups.get(other) === groupId);
      const rest = order.filter(other => groups.get(other) !== groupId);
      const at = index ? rest.indexOf(desired[index - 1]) + 1 : 0;
      if (at !== order.indexOf(members[0])) moves.push({groupId, index: at});
      order = [...rest.slice(0, at), ...members, ...rest.slice(at)];
    }
    const from = order.indexOf(id);
    order.splice(from, 1);
    const to = index ? order.indexOf(desired[index - 1]) + 1 : 0;
    order.splice(to, 0, id);
    if (to !== from) moves.push({id, index: to, after: desired[index - 1]});
  });
  return moves;
}

// The moves of blockMoves, with those of tabs that go right behind each other joined to {ids, index}, up to `limit` tabs.
// `isAlone` tells of a tab that has to move by itself.
function joinedMoves(moves, limit, isAlone) {
  const joined = [];
  for (const {id, index, after, groupId} of moves) {
    const last = joined.at(-1);
    const follows = last?.ids && last.ids.at(-1) === after && last.ids.length < limit;
    if (groupId) joined.push({groupId, index});
    else if (follows && !isAlone(id) && !isAlone(after)) last.ids.push(id);
    else joined.push({ids: [id], index});
  }
  return joined;
}

// The moves of blockMoves or nativeMoves for an `order` of units, with indexes that count tabs instead of units. `sizes`
// has the number of tabs of each unit, and `groups` is the one given to blockMoves.
function tabMoves(moves, order, sizes, groups = new Map()) {
  let units = [...order];
  return moves.map(move => {
    const isMoved = id => (move.groupId ? groups.get(id) === move.groupId : id === move.id);
    const members = units.filter(isMoved);
    const rest = units.filter(id => !isMoved(id));
    const before = rest.slice(0, move.index);
    units = [...before, ...members, ...rest.slice(move.index)];
    return {...move, index: before.reduce((sum, id) => sum + sizes.get(id), 0)};
  });
}

// Single-tab moves ({id, index}, where index is the tab's index after the move) that turn the
// `current` order of IDs into `desired`, which holds the same IDs. Picks the shorter of moving
// tabs leftward from the start or rightward from the end.
function nativeMoves(current, desired) {
  const plan = rightward => {
    const order = [...current];
    const moves = [];
    const indexes = [...desired.keys()];
    for (const index of rightward ? indexes.reverse() : indexes) {
      const id = desired[index];
      if (order[index] === id) continue;
      order.splice(order.indexOf(id), 1);
      order.splice(index, 0, id);
      moves.push({id, index});
    }
    return moves;
  };
  const left = plan(false);
  const right = plan(true);
  return right.length < left.length ? right : left;
}
