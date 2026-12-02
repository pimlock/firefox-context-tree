"use strict";

// Tests for the issue #5 spike: matching a stored session snapshot to the windows Chromium
// restores after a restart. The module lives in spikes/chromium and is not part of the
// Firefox extension. See docs/adr/0008-chromium-port-feasibility.md.

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const sandbox = vm.createContext({});
vm.runInContext(readFileSync(join(__dirname, "..", "spikes", "chromium", "session-match.js"), "utf8"), sandbox);
const {matchRestoredSession} = sandbox;
const plain = value => JSON.parse(JSON.stringify(value));

const url = name => `https://example.com/${name}`;
// A stored tab: node id `id`, URL from `page` (defaults to id), optional parent.
const stored = (id, parentId = null, page = id) => ({url: url(page), pinned: false,
  node: {id, parentId, folded: false, label: null, note: `note ${id}`, openedAt: 1, lastUsedAt: 2}});
const live = (tabId, page) => ({tabId, url: url(page), pinned: false});
const byTab = result => Object.fromEntries(plain(result.tabs).map(tab => [tab.tabId, [tab.node.id, tab.node.parentId, tab.match]]));

test("restores node ids, parents and context bindings when windows come back unchanged with new ids", () => {
  const snapshot = {windows: [
    {key: "w1", contextId: "ctx-work", tabs: [stored("a"), stored("b", "a"), stored("c", "b")]},
    {key: "w2", contextId: null, tabs: [stored("x"), stored("y", "x")]},
  ]};
  const result = matchRestoredSession(snapshot, [
    {windowId: 20, tabs: [live(201, "x"), live(202, "y")]},
    {windowId: 10, tabs: [live(101, "a"), live(102, "b"), live(103, "c")]},
  ]);
  assert.deepEqual(plain(result.windows).map(({windowId, contextId}) => [windowId, contextId]).sort(),
    [[10, "ctx-work"], [20, null]]);
  assert.deepEqual(byTab(result), {
    101: ["a", null, "exact"], 102: ["b", "a", "exact"], 103: ["c", "b", "exact"],
    201: ["x", null, "exact"], 202: ["y", "x", "exact"],
  });
  assert.equal(result.tabs.find(tab => tab.tabId === 102).node.note, "note b");
  assert.deepEqual(plain(result.unmatchedSnapshots), []);
});

test("duplicate URLs pair in tab order, so each copy keeps its own node", () => {
  const snapshot = {windows: [{key: "w", contextId: "c", tabs: [
    stored("p1", null, "same"), stored("q", "p1"), stored("p2", null, "same"), stored("r", "p2"),
  ]}]};
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [
    live(11, "same"), live(12, "q"), live(13, "same"), live(14, "r"),
  ]}]);
  assert.deepEqual(byTab(result), {
    11: ["p1", null, "exact"], 12: ["q", "p1", "exact"], 13: ["p2", null, "exact"], 14: ["r", "p2", "exact"],
  });
});

test("tabs reordered after the last snapshot still find their nodes", () => {
  const snapshot = {windows: [{key: "w", contextId: "c", tabs: [stored("a"), stored("b", "a"), stored("c"), stored("d")]}]};
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [
    live(1, "d"), live(2, "a"), live(3, "b"), live(4, "c"),
  ]}]);
  assert.deepEqual(byTab(result), {
    1: ["d", null, "reordered"], 2: ["a", null, "exact"], 3: ["b", "a", "exact"], 4: ["c", null, "exact"],
  });
});

test("reordered duplicates are the known limit: copies of one URL can swap nodes", () => {
  // The user moved the second copy of "same" (with child r) ahead of the first one. URLs alone
  // cannot tell the copies apart, so the nodes pair in order and the notes/children swap.
  const snapshot = {windows: [{key: "w", contextId: "c", tabs: [
    stored("p1", null, "same"), stored("other"), stored("p2", null, "same"),
  ]}]};
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [
    live(1, "same"), live(2, "same"), live(3, "other"),
  ]}]);
  const ids = plain(result.tabs).map(tab => [tab.tabId, tab.node.id]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(ids, [[1, "p1"], [2, "p2"], [3, "other"]]);
});

test("new tabs get no node and lost parents reattach to the nearest surviving ancestor", () => {
  const snapshot = {windows: [{key: "w", contextId: "c", tabs: [
    stored("a"), stored("b", "a"), stored("c", "b"), stored("d", "c"),
  ]}]};
  // b and c did not come back (closed in a crash window or not restored); "new" was never stored.
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [live(1, "a"), live(2, "new"), live(3, "d")]}]);
  assert.deepEqual(byTab(result), {1: ["a", null, "exact"], 3: ["d", "a", "exact"]});
});

test("in-page navigation the snapshot missed matches without the fragment", () => {
  const snapshot = {windows: [{key: "w", contextId: "c", tabs: [stored("a"), stored("doc", null, "doc#intro")]}]};
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [live(1, "a"), live(2, "doc#usage")]}]);
  assert.deepEqual(byTab(result), {1: ["a", null, "exact"], 2: ["doc", null, "fragment"]});
});

test("lazily restored tabs are matched by pendingUrl", () => {
  const snapshot = {windows: [{key: "w", contextId: "c", tabs: [stored("a"), stored("b", "a")]}]};
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [
    {tabId: 1, url: "", pendingUrl: url("a")}, {tabId: 2, url: "", pendingUrl: url("b")},
  ]}]);
  assert.deepEqual(byTab(result), {1: ["a", null, "exact"], 2: ["b", "a", "exact"]});
});

test("windows that share less than half of their tabs are not bound", () => {
  const snapshot = {windows: [{key: "w", contextId: "ctx", tabs: [stored("a"), stored("b"), stored("c"), stored("d")]}]};
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [live(1, "a"), live(2, "x"), live(3, "y"), live(4, "z")]}]);
  assert.deepEqual(plain(result.windows), []);
  assert.deepEqual(plain(result.tabs), []);
  assert.deepEqual(plain(result.unmatchedSnapshots), ["w"]);
});

test("blank and new tab pages alone never bind a context", () => {
  const blank = {url: "chrome://newtab/", pinned: false, node: {id: "n", parentId: null}};
  const snapshot = {windows: [{key: "w", contextId: "ctx", tabs: [blank]}]};
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [{tabId: 1, url: "chrome://newtab/"}]}]);
  assert.deepEqual(plain(result.windows), []);
  assert.deepEqual(plain(result.unmatchedSnapshots), ["w"]);
});

test("identical windows are ambiguous and stay unbound rather than risk swapping contexts", () => {
  const snapshot = {windows: [
    {key: "w1", contextId: "ctx-1", tabs: [stored("a1", null, "mail"), stored("b1", null, "docs")]},
    {key: "w2", contextId: "ctx-2", tabs: [stored("a2", null, "mail"), stored("b2", null, "docs")]},
  ]};
  const result = matchRestoredSession(snapshot, [
    {windowId: 1, tabs: [live(1, "mail"), live(2, "docs")]},
    {windowId: 2, tabs: [live(3, "mail"), live(4, "docs")]},
  ]);
  assert.deepEqual(plain(result.windows), []);
  assert.deepEqual(plain(result.ambiguous).map(item => item.keys.sort()), [["w1", "w2"]]);
  assert.deepEqual(plain(result.unmatchedSnapshots).sort(), ["w1", "w2"]);
});

test("a better-matching window wins and the other snapshot stays unmatched", () => {
  const snapshot = {windows: [
    {key: "full", contextId: "ctx-full", tabs: [stored("a"), stored("b"), stored("c")]},
    {key: "partial", contextId: "ctx-partial", tabs: [stored("a2", null, "a"), stored("z")]},
  ]};
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [live(1, "a"), live(2, "b"), live(3, "c")]}]);
  assert.deepEqual(plain(result.windows).map(item => item.contextId), ["ctx-full"]);
  assert.deepEqual(plain(result.unmatchedSnapshots), ["partial"]);
});

test("stored parent cycles cannot leak into the restored nodes", () => {
  const snapshot = {windows: [{key: "w", contextId: "c", tabs: [stored("a", "b"), stored("b", "a")]}]};
  const result = matchRestoredSession(snapshot, [{windowId: 1, tabs: [live(1, "a"), live(2, "b")]}]);
  // Both parents are paired, so the stored values pass through; windowTree's cycle repair
  // still runs on every read, as it does in Firefox.
  assert.deepEqual(byTab(result), {1: ["a", "b", "exact"], 2: ["b", "a", "exact"]});
  const lost = matchRestoredSession({windows: [{key: "w", contextId: "c", tabs: [
    stored("a", "x"), stored("x", "y"), stored("y", "x"),
  ]}]}, [{windowId: 1, tabs: [live(1, "a"), live(2, "zz")]}]);
  assert.deepEqual(byTab(lost), {});
  const kept = matchRestoredSession({windows: [{key: "w", contextId: "c", tabs: [
    stored("a", "x"), stored("x", "y"), stored("y", "x"), stored("k"),
  ]}]}, [{windowId: 1, tabs: [live(1, "a"), live(2, "k")]}]);
  assert.deepEqual(byTab(kept), {1: ["a", null, "exact"], 2: ["k", null, "exact"]});
});

test("matching 10 windows of 300 tabs stays fast enough for background start", () => {
  const windows = Array.from({length: 10}, (_, w) => ({key: `w${w}`, contextId: `c${w}`,
    tabs: Array.from({length: 300}, (_, t) => stored(`n${w}-${t}`, t ? `n${w}-${t - 1}` : null, `${w}/${t % 50}`))}));
  const liveWindows = windows.map((win, w) => ({windowId: w, tabs: win.tabs.map((tab, t) => live(w * 1000 + t, `${w}/${t % 50}`))}));
  const started = performance.now();
  const result = matchRestoredSession({windows}, liveWindows);
  const elapsed = performance.now() - started;
  assert.equal(result.windows.length, 10);
  assert.equal(result.tabs.length, 3000);
  assert.ok(elapsed < 5000, `took ${elapsed} ms`);
});
