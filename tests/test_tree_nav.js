"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
const TreeNav = require("../extension/tree-nav.js");

globalThis.SearchMatch = require("../extension/search-match.js");

// a
// ├ b
// │ └ c
// └ d (collapsed branch)
// e
const items = [
  {id: "a", level: 1, expandable: true, expanded: true, label: "Alpha"},
  {id: "b", level: 2, expandable: true, expanded: true, label: "Beta"},
  {id: "c", level: 3, expandable: false, expanded: true, label: "Charlie"},
  {id: "d", level: 2, expandable: true, expanded: false, label: "Delta", pinned: false},
  {id: "e", level: 1, expandable: false, expanded: true, label: "Echo"},
];
const key = (name, index, extra = {}) => TreeNav.keyAction({key: name, ...extra.modifiers}, {items, index, ...extra});

test("arrow, Home, End, and Page keys move focus without wrapping", () => {
  assert.deepEqual(key("ArrowDown", 0), {type: "focus", index: 1});
  assert.deepEqual(key("ArrowDown", 4), {type: "none"});
  assert.deepEqual(key("ArrowUp", 0), {type: "none"});
  assert.deepEqual(key("Home", 3), {type: "focus", index: 0});
  assert.deepEqual(key("End", 1), {type: "focus", index: 4});
  assert.deepEqual(key("PageDown", 0, {pageSize: 3}), {type: "focus", index: 3});
  assert.deepEqual(key("PageUp", 4, {pageSize: 10}), {type: "focus", index: 0});
});

test("right expands, then enters a branch; left collapses, then goes to the parent", () => {
  assert.deepEqual(key("ArrowRight", 3), {type: "expand", index: 3});
  assert.deepEqual(key("ArrowRight", 1), {type: "focus", index: 2});
  assert.deepEqual(key("ArrowRight", 2), {type: "none"});
  assert.deepEqual(key("ArrowLeft", 1), {type: "collapse", index: 1});
  assert.deepEqual(key("ArrowLeft", 2), {type: "focus", index: 1});
  assert.deepEqual(key("ArrowLeft", 3), {type: "focus", index: 0});
  assert.deepEqual(key("ArrowLeft", 4), {type: "none"});
});

test("right-to-left layouts swap the horizontal arrows", () => {
  assert.deepEqual(key("ArrowLeft", 3, {rtl: true}), {type: "expand", index: 3});
  assert.deepEqual(key("ArrowRight", 2, {rtl: true}), {type: "focus", index: 1});
});

test("Enter and Space activate, or toggle selection in selection mode", () => {
  assert.deepEqual(key("Enter", 2), {type: "activate", index: 2});
  assert.deepEqual(key(" ", 2), {type: "activate", index: 2});
  assert.deepEqual(key("Enter", 2, {selectionMode: true}), {type: "toggle", index: 2});
  assert.deepEqual(key(" ", 2, {selectionMode: true}), {type: "toggle", index: 2});
  assert.deepEqual(key("Escape", 2, {selectionMode: true}), {type: "exit-selection"});
  assert.equal(key("Escape", 2), null);
});

test("Shift extends a range, Delete closes, and browser shortcuts pass through", () => {
  assert.deepEqual(key("ArrowDown", 1, {modifiers: {shiftKey: true}}), {type: "range", index: 2});
  assert.deepEqual(key("End", 1, {modifiers: {shiftKey: true}}), {type: "range", index: 4});
  assert.deepEqual(key(" ", 1, {modifiers: {shiftKey: true}}), {type: "range", index: 1});
  assert.deepEqual(key("Delete", 1), {type: "close", index: 1});
  assert.equal(key("ArrowDown", 1, {modifiers: {ctrlKey: true}}), null);
  assert.equal(key("a", 1, {modifiers: {metaKey: true}}), null);
  assert.equal(key("F5", 1), null);
  assert.equal(key("Tab", 1), null);
});

test("Backspace closes like Delete, on macOS only (#300)", () => {
  assert.deepEqual(key("Backspace", 1, {mac: true}), {type: "close", index: 1});
  assert.deepEqual(key("Delete", 1, {mac: true}), {type: "close", index: 1});
  assert.equal(key("Backspace", 1), null);
  for (const modifier of ["shiftKey", "altKey", "ctrlKey", "metaKey"]) {
    assert.equal(key("Backspace", 1, {mac: true, modifiers: {[modifier]: true}}), null, modifier);
  }
});

test("Alt+Shift+arrows map to the same placements as dragging", () => {
  const move = (name, index) => key(name, index, {modifiers: {altKey: true, shiftKey: true}});
  assert.deepEqual(move("ArrowDown", 1), {type: "place", index: 1, target: 3, position: "after"});
  assert.deepEqual(move("ArrowUp", 3), {type: "place", index: 3, target: 1, position: "before"});
  assert.equal(move("ArrowUp", 1), null);
  assert.equal(move("ArrowDown", 3), null);
  assert.deepEqual(move("ArrowRight", 3), {type: "place", index: 3, target: 1, position: "inside"});
  assert.equal(move("ArrowRight", 2), null);
  assert.deepEqual(move("ArrowLeft", 2), {type: "place", index: 2, target: 1, position: "after"});
  assert.equal(move("ArrowLeft", 0), null);
  assert.deepEqual(move("ArrowDown", 0), {type: "place", index: 0, target: 4, position: "after"});
});

test("printable keys start type-ahead that cycles through matching labels", () => {
  assert.deepEqual(key("d", 0), {type: "typeahead", char: "d"});
  assert.deepEqual(key("D", 0, {modifiers: {shiftKey: true}}), {type: "typeahead", char: "d"});
  assert.equal(TreeNav.typeahead(items, 0, "d"), 3);
  assert.equal(TreeNav.typeahead(items, 3, "e"), 4);
  assert.equal(TreeNav.typeahead(items, 4, "a"), 0);
  assert.equal(TreeNav.typeahead(items, 0, "ch"), 2);
  assert.equal(TreeNav.typeahead(items, 1, "bb"), 1);
  assert.equal(TreeNav.typeahead(items, 0, "z"), -1);
});

test("type-ahead finds Polish names with and without Polish letters, as typed first (#291)", () => {
  const rows = ["Alpy", "Lublin", "Łódź", "Świnoujście", "Z\u0301rebak", "Llama"].map(label => ({label}));
  const find = (index, text) => TreeNav.typeahead(rows, index, text);
  assert.equal(find(1, "l"), 2);
  assert.equal(find(0, "lod"), 2);
  assert.equal(find(0, "łód"), 2);
  assert.equal(find(0, "ł"), 2, "not Lublin, which comes first");
  assert.equal(find(0, "łu"), 1, "nothing starts with it as typed");
  assert.equal(find(0, "sw"), 3);
  assert.equal(find(0, "ź"), 4, "a letter written as two characters");
  assert.equal(find(2, "ll"), 5, "a repeated letter still cycles");
  assert.equal(find(5, "ll"), 1);
  assert.equal(find(0, "ó"), -1);
});

test("on macOS, characters typed with Option are type-ahead letters (#291)", () => {
  const option = (name, extra = {}, state = {mac: true}) =>
    key(name, 0, {...state, modifiers: {altKey: true, ...extra}});
  assert.deepEqual(option("ł"), {type: "typeahead", char: "ł"});
  assert.deepEqual(option("Ł", {shiftKey: true}), {type: "typeahead", char: "ł"});
  assert.equal(option("ł", {}, {}), null, "Alt on other systems");
  assert.equal(option("ł", {ctrlKey: true}), null);
  assert.equal(option("ł", {metaKey: true}), null);
  assert.equal(option("\u00a0"), null, "Option+Space");
  assert.equal(option("ArrowDown"), null);
  assert.equal(option("Dead"), null);
  assert.deepEqual(option("ArrowDown", {shiftKey: true}), {type: "place", index: 0, target: 4, position: "after"});
});

test("placement keeps branches out of themselves and respects the pinned boundary", () => {
  const parents = {a: null, b: "a", c: "b", p: null, q: null};
  const options = {parentOf: id => parents[id], firstUnpinnedId: "a", lastPinnedId: "q"};
  const tab = (id, pinned = false) => ({id, pinned});
  assert.equal(TreeNav.canPlace(tab("a"), tab("c"), "inside", options), false);
  assert.equal(TreeNav.canPlace(tab("b"), tab("b"), "after", options), false);
  assert.equal(TreeNav.canPlace(tab("c"), tab("a"), "before", options), true);
  assert.equal(TreeNav.canPlace(tab("p", true), tab("b"), "before", options), false);
  assert.equal(TreeNav.canPlace(tab("p", true), tab("a"), "before", options), true);
  assert.equal(TreeNav.canPlace(tab("c"), tab("q", true), "after", options), true);
  assert.equal(TreeNav.canPlace(tab("c"), tab("p", true), "after", options), false);
  assert.equal(TreeNav.canPlace(tab("c"), tab("p", true), "inside", options), true);
  assert.equal(TreeNav.canPlace(undefined, tab("a"), "inside", options), false);
});

test("cross-window virtual sources (id: null) respect the pinned boundary without cycle false positives", () => {
  const parents = {a: null, b: "a", c: "b", p: null, q: null};
  const options = {parentOf: id => parents[id], firstUnpinnedId: "a", lastPinnedId: "q"};
  const tab = (id, pinned = false) => ({id, pinned});
  const unpinned = {id: null, pinned: false};
  const pinned = {id: null, pinned: true};
  assert.equal(TreeNav.canPlace(unpinned, tab("a"), "before", options), true);
  assert.equal(TreeNav.canPlace(unpinned, tab("c"), "inside", options), true);
  assert.equal(TreeNav.canPlace(unpinned, tab("q", true), "after", options), true);
  assert.equal(TreeNav.canPlace(unpinned, tab("p", true), "before", options), false);
  assert.equal(TreeNav.canPlace(unpinned, tab("p", true), "after", options), false);
  assert.equal(TreeNav.canPlace(unpinned, tab("p", true), "inside", options), true);
  assert.equal(TreeNav.canPlace(pinned, tab("p", true), "before", options), true);
  assert.equal(TreeNav.canPlace(pinned, tab("a"), "before", options), true);
  assert.equal(TreeNav.canPlace(pinned, tab("b"), "before", options), false);
  assert.equal(TreeNav.canPlace(pinned, tab("a"), "after", options), false);
  assert.equal(TreeNav.canPlace(pinned, tab("b"), "inside", options), false);
  assert.equal(TreeNav.canPlace(pinned, tab("p", true), "inside", options), true);
});

test("drop zones split a row into quarters", () => {
  assert.equal(TreeNav.dropZone(0, 28), "before");
  assert.equal(TreeNav.dropZone(6.9, 28), "before");
  assert.equal(TreeNav.dropZone(7, 28), "inside");
  assert.equal(TreeNav.dropZone(20.9, 28), "inside");
  assert.equal(TreeNav.dropZone(21, 28), "after");
});

test("a row taller than its title line, from a shown note, keeps the edge zones title-sized", () => {
  assert.equal(TreeNav.dropZone(6.4, 70, 26), "before");
  assert.equal(TreeNav.dropZone(6.5, 70, 26), "inside");
  assert.equal(TreeNav.dropZone(20, 70, 26), "inside");
  assert.equal(TreeNav.dropZone(63.4, 70, 26), "inside");
  assert.equal(TreeNav.dropZone(63.5, 70, 26), "after");
  // The last row of a group: a third of the title line at the bottom.
  assert.equal(TreeNav.dropZone(19.9, 30, 30, 3), "inside");
  assert.equal(TreeNav.dropZone(20, 30, 30, 3), "after");
});

test("menus flip above the pointer, clamp to the viewport, and scroll when too tall", () => {
  const viewport = {viewportWidth: 300, viewportHeight: 400, width: 150, height: 200};
  assert.deepEqual(TreeNav.menuPosition({...viewport, x: 20, y: 50}), {left: 20, top: 50, maxHeight: null});
  assert.deepEqual(TreeNav.menuPosition({...viewport, x: 250, y: 350}), {left: 147, top: 150, maxHeight: null});
  // Keyboard menus open below the row and flip above its top edge.
  assert.deepEqual(TreeNav.menuPosition({...viewport, x: 24, y: 330, flipTop: 302}), {
    left: 24,
    top: 102,
    maxHeight: null,
  });
  // Neither side fits: pin to the bottom edge.
  assert.deepEqual(TreeNav.menuPosition({...viewport, x: 0, y: 150, height: 300}), {left: 3, top: 97, maxHeight: null});
  assert.deepEqual(TreeNav.menuPosition({...viewport, x: 10, y: 10, height: 600}), {left: 10, top: 3, maxHeight: 394});
});
