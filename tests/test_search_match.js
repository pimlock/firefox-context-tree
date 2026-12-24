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

test("sortByStart ranks a label by how much of it the query names, above a match only in the rest of the text", () => {
  const list = [
    {label: "Close", haystack: "close open child tabs"},
    ...["Reopen", "Where tabs open", "Open files", "Opening", "Open"].map(item),
  ];
  assert.deepEqual(labels(SearchMatch.filter(list, "open", true)), [
    "Open",
    "Open files",
    "Opening",
    "Where tabs open",
    "Reopen",
    "Close",
  ]);
  assert.equal(labels(SearchMatch.filter(list, "open f", true))[0], "Open files");
});

test("terms splits a query into lowercase words", () => {
  assert.deepEqual(SearchMatch.terms(" Foo  bAR "), ["foo", "bar"]);
  assert.deepEqual(SearchMatch.terms(""), []);
});

test("Polish text is found with and without Polish letters, also when they are written as two characters", () => {
  const names = ["Pozwól narzędziom", "Łódź", "Zażółć gęślą jaźń", "Ćma Ńandu Świt"];
  const plain = ["pozwol narzedziom", "lodz", "zazolc gesla jazn", "cma nandu swit"];
  for (const form of ["NFC", "NFD"]) {
    const list = names.map(name => item(name.normalize(form)));
    names.forEach((name, index) => {
      for (const query of [plain[index], name, name.normalize("NFD"), name.toUpperCase(), plain[index].toUpperCase()]) {
        assert.deepEqual(labels(SearchMatch.filter(list, query)), [list[index].label], `${form}: ${query}`);
      }
    });
  }
  assert.deepEqual(labels(SearchMatch.filter([item("Lodz")], "łódź")), ["Lodz"]);
});

test("matches as typed keep their order and come before equally good ones with other Polish letters", () => {
  const list = ["Łoś", "Wyjazd los", "Łosoś", "Los Angeles", "Kłos"].map(item);
  assert.deepEqual(labels(SearchMatch.filter(list, "los")), ["Wyjazd los", "Los Angeles", "Łoś", "Łosoś", "Kłos"]);
  // How well the label matches counts more; the letters only decide between equally good ones.
  assert.deepEqual(labels(SearchMatch.filter(list, "los", true)), [
    "Łoś",
    "Los Angeles",
    "Łosoś",
    "Wyjazd los",
    "Kłos",
  ]);
  assert.deepEqual(labels(SearchMatch.filter(["Lodz", "Do łódź"].map(item), "łódź", true)), ["Do łódź", "Lodz"]);
});

test("letters of other languages match only as typed", () => {
  for (const [text, query] of [
    ["Hawaï", "hawai"],
    ["Größe", "grosse"],
    ["Malmö", "malmo"],
    ["йод", "иод"],
    ["ガス", "カス"],
    ["각", "가"],
    ["हिन्दी", "हन्द"],
  ]) {
    assert.deepEqual(SearchMatch.filter([item(text)], query), [], `${query} is not ${text}`);
    assert.equal(SearchMatch.filter([item(text)], text).length, 1);
    assert.equal(SearchMatch.find(text, query), null);
  }
});

test("find returns the matched letters of the original text", () => {
  const found = (text, query) => {
    const range = SearchMatch.find(text, SearchMatch.terms(query)[0]);
    return range && text.slice(...range);
  };
  for (const [text, query, expected] of [
    ["Do Łodzi", "lodz", "Łodz"],
    ["Zażółć gęślą", "gesla", "gęślą"],
    ["Zażółć gęślą".normalize("NFD"), "gesla", "gęślą".normalize("NFD")],
    ["Zażółć gęślą".normalize("NFD"), "gęślą", "gęślą".normalize("NFD")],
    ["wuż".normalize("NFD"), "wuz", "wuż".normalize("NFD")],
    ["żuk".normalize("NFD"), "uk", "uk"],
    ["lodz i łódź", "łódź", "łódź"],
    ["łódź i lodz", "lodz", "lodz"],
    ["İİ Łódź", "lodz", "Łódź"],
    ["İİ plan", "plan", "plan"],
    ["İstanbul", "i", "İ"],
    ["İstanbul", "stan", "stan"],
    ["Project Alpha", "alpha", "Alpha"],
    ["Project", "alpha", null],
  ]) {
    assert.equal(found(text, query), expected, `${query} in ${text}`);
  }
});
