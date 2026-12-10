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
