"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {sortContexts} = require("../extension/context-order.js");

const open = (name, lastUsedAt) => ({name, windowId: 1, lastUsedAt});
const parked = (name, lastUsedAt) => ({name, windowId: null, lastUsedAt});
const names = (contexts, locale = "en") => sortContexts(contexts, locale).map(context => context.name);

test("open contexts come before parked ones, each most recently used first", () => {
  assert.deepEqual(
    names([parked("Parked old", 10), open("Open old", 1), parked("Parked new", 90), open("Open new", 50)]),
    ["Open new", "Open old", "Parked new", "Parked old"],
  );
});

test("contexts never used come last in their group, whether the time is missing, null, or 0", () => {
  assert.deepEqual(
    names([{name: "C", windowId: 2}, parked("Z", 5), open("B", null), open("Used", 1), open("A", 0), open("D", null)]),
    ["Used", "A", "B", "C", "D", "Z"],
  );
});

test("equal times fall back to the name in the given language, whatever the input order", () => {
  const contexts = ["zebra", "Łódź", "Lublin", "Mazury", "apple", "Äpfel"].map(name => parked(name, 7));
  const polish = ["Äpfel", "apple", "Lublin", "Łódź", "Mazury", "zebra"];
  assert.deepEqual(names(contexts, "pl"), polish);
  assert.deepEqual(names([...contexts].reverse(), "pl"), polish);
  assert.equal(names(contexts, "sv").at(-1), "Äpfel");
});

test("the input list is left as it was", () => {
  const contexts = Object.freeze([parked("B", 1), open("A", 1)]);
  assert.deepEqual(names(contexts), ["A", "B"]);
  assert.equal(contexts[0].name, "B");
});
