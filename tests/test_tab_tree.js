"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const sandbox = vm.createContext({});
vm.runInContext(readFileSync(join(__dirname, "..", "extension", "tab-tree.js"), "utf8"), sandbox);
const {branchEnd, descendantIds, nativeMoves, pruneTree, partitionTree, validateParent} = sandbox;
const plain = value => JSON.parse(JSON.stringify(value));

//  a
//  ├─ b
//  │  └─ c
//  │     └─ d
//  └─ e
//  f
const tree = [
  {id: "a", parentId: null, note: "root"},
  {id: "b", parentId: "a"},
  {id: "c", parentId: "b"},
  {id: "d", parentId: "c"},
  {id: "e", parentId: "a"},
  {id: "f", parentId: null},
];
const shape = nodes => plain(nodes).map(({id, parentId}) => [id, parentId]);

test("descendantIds returns every node below the roots, excluding the roots themselves", () => {
  assert.deepEqual([...descendantIds(tree, ["b"])], ["c", "d"]);
  assert.deepEqual([...descendantIds(tree, new Set(["a"]))], ["b", "c", "d", "e"]);
  assert.deepEqual([...descendantIds(tree, ["d", "f"])], []);
});

test("pruneTree keeps order and attaches orphans to their nearest surviving ancestor", () => {
  const kept = pruneTree(tree, id => !["b", "c"].includes(id));
  assert.deepEqual(shape(kept), [
    ["a", null],
    ["d", "a"],
    ["e", "a"],
    ["f", null],
  ]);
  assert.equal(kept[0].note, "root");
});

test("pruneTree turns nodes without a surviving ancestor into roots and never mutates its input", () => {
  const before = plain(tree);
  assert.deepEqual(shape(pruneTree(tree, id => id !== "a")), [
    ["b", null],
    ["c", "b"],
    ["d", "c"],
    ["e", null],
    ["f", null],
  ]);
  assert.deepEqual(plain(tree), before);
});

test("pruneTree turns parents that do not survive into roots, even when they are missing from the tree", () => {
  assert.deepEqual(shape(pruneTree([{id: "x", parentId: "gone"}, {id: "y"}], id => id !== "gone")), [
    ["x", null],
    ["y", null],
  ]);
  assert.deepEqual(
    shape(
      pruneTree(
        [
          {id: "x", parentId: "x2"},
          {id: "x2", parentId: "gone"},
        ],
        id => id === "x",
      ),
    ),
    [["x", null]],
  );
});

test("partitionTree splits a selection into two valid trees", () => {
  const {transferred, remaining} = partitionTree(tree, ["b", "d"], false);
  assert.deepEqual(shape(transferred), [
    ["b", null],
    ["d", "b"],
  ]);
  assert.deepEqual(shape(remaining), [
    ["a", null],
    ["c", "a"],
    ["e", "a"],
    ["f", null],
  ]);
});

test("partitionTree can carry whole branches", () => {
  const {transferred, remaining} = partitionTree(tree, ["b"], true);
  assert.deepEqual(shape(transferred), [
    ["b", null],
    ["c", "b"],
    ["d", "c"],
  ]);
  assert.deepEqual(shape(remaining), [
    ["a", null],
    ["e", "a"],
    ["f", null],
  ]);
});

test("validateParent rejects missing parents and cycles", () => {
  const byId = new Map(tree.map(tab => [tab.id, tab]));
  assert.doesNotThrow(() => validateParent(byId, "d", "e"));
  assert.doesNotThrow(() => validateParent(byId, "b", null));
  assert.throws(() => validateParent(byId, "b", "missing"), /Parent tab not found/);
  assert.throws(() => validateParent(byId, "b", "d"), /own branch/);
  assert.throws(() => validateParent(byId, "b", "b"), /own branch/);
});

test("branchEnd is the index just past a tab's whole branch", () => {
  assert.equal(branchEnd(tree, "a"), 5);
  assert.equal(branchEnd(tree, "b"), 4);
  assert.equal(branchEnd(tree, "e"), 5);
  assert.equal(branchEnd(tree, "f"), 6);
  assert.equal(branchEnd([...tree.slice(0, 2), tree[5], ...tree.slice(2, 5)], "b"), 5, "a scattered branch");
});

test("nativeMoves turns one order into another with the fewest single-tab moves of either direction", () => {
  const apply = (order, moves) => {
    const result = [...order];
    for (const {id, index} of moves) {
      result.splice(result.indexOf(id), 1);
      result.splice(index, 0, id);
    }
    return result;
  };
  const cases = [
    [["a", "b", "c", "d"], ["a", "b", "c", "d"], 0],
    [["a", "b", "x", "y"], ["x", "y", "a", "b"], 2],
    [["x", "y", "z", "a", "b"], ["a", "b", "x", "y", "z"], 2],
    [["a", "b", "x", "y", "z"], ["x", "y", "z", "a", "b"], 2],
    [["a", "x", "b", "y"], ["x", "y", "a", "b"], 2],
  ];
  for (const [current, desired, count] of cases) {
    const moves = plain(nativeMoves(current, desired));
    assert.deepEqual(apply(current, moves), desired, `${current} -> ${desired}`);
    assert.equal(moves.length, count, `${current} -> ${desired}`);
  }
  const ids = [..."abcdefghij"];
  for (let seed = 1; seed <= 200; seed++) {
    const shuffled = ids.map((id, i) => [id, (seed * 7919 * (i + 3)) % 101]).sort((x, y) => x[1] - y[1]);
    const desired = shuffled.map(([id]) => id);
    assert.deepEqual(apply(ids, plain(nativeMoves(ids, desired))), desired);
  }
});
