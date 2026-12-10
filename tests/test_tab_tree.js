"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const sandbox = vm.createContext({});
vm.runInContext(readFileSync(join(__dirname, "..", "extension", "tab-tree.js"), "utf8"), sandbox);
const {descendantIds, pruneTree, partitionTree, validateParent} = sandbox;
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
