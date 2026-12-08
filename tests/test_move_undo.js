"use strict";

// Interactive tab moves (move.js) and branch undo (undo.js).

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createClock, createFirefox, loadBackground, tab} = require("./helpers/firefox");

function setup({contexts = {}, live = []} = {}) {
  const firefox = createFirefox({contexts, live, clock: createClock(Date.UTC(2026, 2, 1))});
  return {firefox, ...loadBackground(firefox)};
}

const links = rows => rows.map(row => [row.id, row.parentId]);
const windowOf = (h, contextId) => [...h.firefox.windows.values()].find(win => win.contextId === contextId)?.id;
const liveTree = async (h, windowId) => (await h.request("tree.get", {windowId})).result;

const branchy = () => [tab("a", null, {active: true}), tab("a1", "a"), tab("a11", "a1"), tab("a2", "a"), tab("b")];

test("partitionTree keeps the nearest moving or remaining ancestor on each side", async () => {
  const h = setup();
  const tree = branchy();
  const split = (ids, descendants) => {
    const {transferred, remaining} = JSON.parse(JSON.stringify(h.call("partitionTree", tree, ids, descendants)));
    return {transferred: links(transferred), remaining: links(remaining)};
  };
  assert.deepEqual(split(["a1"], false), {
    transferred: [["a1", null]],
    remaining: [["a", null], ["a11", "a"], ["a2", "a"], ["b", null]],
  });
  assert.deepEqual(split(["a1"], true), {
    transferred: [["a1", null], ["a11", "a1"]],
    remaining: [["a", null], ["a2", "a"], ["b", null]],
  });
  assert.deepEqual(split(["a", "a11"], false), {
    transferred: [["a", null], ["a11", "a"]],
    remaining: [["a1", null], ["a2", null], ["b", null]],
  });
  assert.deepEqual(split(["a"], true).remaining, [["b", null]]);
});

test("moving a branch to a parked context opens it and saves both trees", async () => {
  const h = setup({contexts: {
    work: {id: "work", name: "Work", tabs: branchy()},
    later: {id: "later", name: "Later", tabs: [tab("l", null, {active: true})]},
  }, live: ["work"]});
  const source = windowOf(h, "work");
  const reply = await h.request("tab.move", {windowId: source, contextId: "later", tabIds: ["a1"], includeDescendants: true});
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.moved, 2);
  assert.equal(windowOf(h, "later"), reply.result.windowId);
  assert.deepEqual(links(await liveTree(h, reply.result.windowId)), [["l", null], ["a1", null], ["a11", "a1"]]);
  const saved = h.firefox.storage["contexts.v1"];
  assert.deepEqual(links(saved.later.tabs), [["l", null], ["a1", null], ["a11", "a1"]]);
  assert.deepEqual(links(saved.work.tabs), [["a", null], ["a2", "a"], ["b", null]]);
});

const failures = {
  "a native tab move": (h, source) => {
    let moves = 0;
    h.firefox.fault.tabsMove = (id, windowId) => windowId !== source && ++moves === 2;
    return /Simulated tabsMove failure/;
  },
  "saving the moved trees": h => {
    h.firefox.fault.storageSet = values => "contexts.v1" in values;
    return /Simulated storageSet failure/;
  },
};
for (const [step, inject] of Object.entries(failures)) {
  test(`a failure in ${step} puts every tab back in its original place and tree`, async () => {
    const h = setup({contexts: {
      work: {id: "work", name: "Work", tabs: branchy()},
      later: {id: "later", name: "Later", tabs: [tab("l", null, {active: true})]},
    }, live: ["work", "later"]});
    const source = windowOf(h, "work");
    const before = h.firefox.windowTabs(source).map(t => [t.id, t.index]);
    const error = inject(h, source);
    const reply = await h.request("tab.move", {windowId: source, contextId: "later", tabIds: ["a1"], includeDescendants: true});
    assert.equal(reply.ok, false);
    assert.match(reply.error, error);
    assert.deepEqual(h.firefox.windowTabs(source).map(t => [t.id, t.index]), before);
    assert.deepEqual(links(await liveTree(h, source)), links(branchy()));
    assert.deepEqual(links(await liveTree(h, windowOf(h, "later"))), [["l", null]]);
  });
}

test("moving every tab keeps the source window open on a blank placeholder tab", async () => {
  const h = setup({contexts: {
    work: {id: "work", name: "Work", tabs: [tab("w", null, {active: true})]},
    later: {id: "later", name: "Later", tabs: [tab("l", null, {active: true})]},
  }, live: ["work"]});
  const source = windowOf(h, "work");
  assert.equal((await h.request("tab.move", {windowId: source, contextId: "later", tabIds: ["w"]})).ok, true);
  assert.deepEqual(h.firefox.windowTabs(source).map(t => t.url), ["about:blank"]);
  // The placeholder is what the window now shows, so it is what the context saves.
  assert.deepEqual(h.firefox.storage["contexts.v1"].work.tabs.map(t => t.url), ["about:blank"]);
});

test("invalid moves are rejected before any tab changes window", async () => {
  const h = setup({contexts: {
    work: {id: "work", name: "Work", tabs: [tab("w", null, {active: true}), tab("shared")]},
    later: {id: "later", name: "Later", tabs: [tab("shared", null, {active: true})]},
  }, live: ["work"]});
  const windowId = windowOf(h, "work");
  const move = params => h.request("tab.move", {windowId, contextId: "later", tabIds: ["w"], ...params});
  assert.match((await move({contextId: "work"})).error, /Choose another context/);
  assert.match((await move({contextId: "missing"})).error, /Context not found/);
  assert.match((await move({tabIds: []})).error, /Select at least one tab/);
  assert.match((await move({tabIds: ["gone"]})).error, /no longer here/);
  assert.match((await move({tabIds: ["shared"]})).error, /already has one of these tabs/);
  assert.match((await move({windowId: 999})).error, /Source window not found/);
  assert.equal(h.firefox.windows.size, 1);
});

test("undo restores a closed branch in place with its tree links", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: branchy()}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  assert.deepEqual((await h.request("tab.close", {windowId, tabIds: ["a1"], includeDescendants: true})).result, {closed: 2});
  assert.deepEqual(links(await liveTree(h, windowId)), [["a", null], ["a2", "a"], ["b", null]]);
  const reply = await h.request("branch.undo");
  assert.deepEqual(reply.result, {windowId, restored: 2});
  assert.deepEqual(links(await liveTree(h, windowId)), links(branchy()));
  assert.equal(h.firefox.storage["branchUndo.v1"], undefined);
  assert.deepEqual(await h.request("branch.undo"), {ok: false, error: "No closed branch to restore.", code: "noClosedBranch", params: []});
});

test("undo reopens a context that was parked after the branch closed", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: branchy()}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  await h.request("tab.close", {windowId, tabIds: ["a1"], includeDescendants: true});
  assert.equal((await h.request("context.park", {windowId})).ok, true);
  assert.equal(windowOf(h, "work"), undefined);
  const reply = await h.request("branch.undo");
  assert.equal(reply.ok, true, reply.error);
  assert.equal(windowOf(h, "work"), reply.result.windowId);
  assert.deepEqual(links(await liveTree(h, reply.result.windowId)), links(branchy()));
});

test("undo after closing a whole named window restores it without duplicating saved tabs", async () => {
  const tabs = [tab("r", null, {active: true}), tab("c", "r")];
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
  h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const windowId = windowOf(h, "work");
  assert.equal((await h.request("tab.close", {windowId, tabIds: ["r"], includeDescendants: true})).ok, true);
  assert.equal(h.firefox.windows.has(windowId), false);
  const reply = await h.request("branch.undo");
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(links(await liveTree(h, reply.result.windowId)), [["r", null], ["c", "r"]]);
});

test("undo restores a page Firefox cannot reopen in a branch as a placeholder", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {url: "https://example.com/stay"},
    {url: "https://example.com/keep", active: true},
    {url: "about:debugging", title: "Debugging"},
  ]);
  const [, keep, debug] = (await liveTree(h, windowId)).map(row => row.id);
  await h.request("tab.reparent", {windowId, tabId: debug, parentId: keep});
  assert.equal((await h.request("tab.close", {windowId, tabIds: [keep], includeDescendants: true})).ok, true);
  const reply = await h.request("branch.undo");
  assert.equal(reply.ok, true, reply.error);
  const rows = await liveTree(h, windowId);
  assert.deepEqual(rows.slice(1).map(row => [row.id, row.parentId, row.url]),
    [[keep, null, "https://example.com/keep"], [debug, keep, "about:debugging"]]);
  assert.match(h.firefox.windowTabs(windowId)[2].url, /^moz-extension:\/\/test\/placeholder\.html#/);
});
