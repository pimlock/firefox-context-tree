"use strict";

const assert = require("node:assert/strict");
const {test} = require("node:test");
const SearchMatch = require("../extension/search-match.js");

const item = label => ({label, haystack: label.toLowerCase()});
const labels = list => list.map(entry => entry.label);

test("every word must appear somewhere, in any order and case", () => {
  const list = ["Project Alpha", "Alpha research", "Trip"].map(item);
  assert.deepEqual(labels(SearchMatch.filter(list, "  ALPHA  ")), ["Project Alpha", "Alpha research"]);
  assert.deepEqual(labels(SearchMatch.filter(list, "research alp")), ["Alpha research"]);
  assert.deepEqual(labels(SearchMatch.filter(list, "zzz")), []);
});

test("an empty query keeps the list and its order", () => {
  const list = ["b", "a"].map(item);
  assert.equal(SearchMatch.filter(list, "   "), list);
});

test("sortByStart ranks labels that start with the first word first and keeps the rest in order", () => {
  const list = ["Project Alpha", "Beta alpha", "Alpha research"].map(item);
  assert.deepEqual(labels(SearchMatch.filter(list, "alpha", true)), ["Alpha research", "Project Alpha", "Beta alpha"]);
  assert.deepEqual(labels(SearchMatch.filter(list, "alpha")), ["Project Alpha", "Beta alpha", "Alpha research"]);
});

test("terms splits a query into lowercase words", () => {
  assert.deepEqual(SearchMatch.terms(" Foo  bAR "), ["foo", "bar"]);
  assert.deepEqual(SearchMatch.terms(""), []);
});
