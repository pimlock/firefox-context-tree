"use strict";

// Tab tree rules. A tab tree is an ordered array of tab nodes ({id, parentId, ...}).
// Pure: never reads or writes Firefox state, so every caller shares one set of rules
// and tests can exercise them directly.
//
// Invariant: when nodes leave a tree (closed, moved away, or hidden from an export),
// their children attach to their nearest surviving ancestor, or become roots.

function descendantIds(tree, rootIds) {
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

function pruneTree(tree, survives) {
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
  return {
    transferred: pruneTree(tree, id => moving.has(id)),
    remaining: pruneTree(tree, id => !moving.has(id)),
  };
}

function validateParent(byId, tabId, parentId) {
  // Codes match errors.js; this module stays free of other scripts' globals (ADR 0003).
  if (!(parentId === null || byId.has(parentId))) {
    throw Object.assign(new Error("Parent tab not found in this window."), {code: "parentNotFound", params: []});
  }
  for (let parent = parentId; parent; parent = byId.get(parent)?.parentId) {
    if (parent === tabId) {
      throw Object.assign(new Error("A tab cannot be placed under its own branch."), {code: "ownBranch", params: []});
    }
  }
}

// The tree in the order the sidebar shows it: each tab followed by its children, in the tree's (native) order.
function treeOrder(tree) {
  const children = Map.groupBy(tree, tab => tab.parentId ?? null);
  const walk = parentId => (children.get(parentId) ?? []).flatMap(tab => [tab, ...walk(tab.id)]);
  return walk(null);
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

// Single-tab moves ({id, index}, where index is the tab's index after the move) that turn the `current` order of IDs
// into `desired`, which holds the same IDs, by moving only the IDs in `moving`. The others must keep their order.
// `groups` has the group of each ID whose group moves whole. Such a group moves first as one ({groupId, index}, where
// index is counted without its tabs), so that it never becomes empty.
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
    if (to !== from) moves.push({id, index: to});
  });
  return moves;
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
