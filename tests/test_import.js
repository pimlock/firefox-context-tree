"use strict";

// context.import (import.js): validation, ID remapping, group pages and containers.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

function setup(contexts = {}) {
  const firefox = createFirefox({contexts});
  return {firefox, ...loadBackground(firefox)};
}

const row = (id, parentId = null, extra = {}) => ({
  id,
  parentId,
  title: id,
  url: `https://example.com/${id}`,
  active: false,
  pinned: false,
  folded: false,
  containerId: null,
  ...extra,
});
const container = (id, name = id) => ({id, name, color: "blue", icon: "briefcase"});

test("an imported context is saved parked with fresh IDs and its tree, selection and group pages intact", async () => {
  const h = setup();
  const reply = await h.request("context.import", {
    name: " Research ",
    tabs: [
      row("pin", null, {pinned: true}),
      row("group", null, {group: true, title: "Reading list", url: undefined, folded: true}),
      row("child", "group", {active: true, label: "Short"}),
    ],
  });
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual({...reply.result, id: undefined}, {id: undefined, name: "Research", tabs: 3, containers: 0});
  assert.equal(h.firefox.windows.size, 0, "importing never opens a window");
  const saved = h.firefox.storage["contexts.v1"][reply.result.id];
  const [pin, group, child] = saved.tabs;
  assert.equal(new Set(saved.tabs.map(t => t.id)).size, 3);
  assert.equal(
    saved.tabs.some(t => ["pin", "group", "child"].includes(t.id)),
    false,
  );
  assert.equal(child.parentId, group.id);
  assert.equal(group.url, "moz-extension://test/group.html#Reading%20list");
  assert.equal(group.label, "Reading list");
  assert.equal(child.label, "Short");
  assert.deepEqual(
    saved.tabs.map(t => [t.pinned, t.active, t.folded, t.cookieStoreId]),
    [
      [true, false, false, "firefox-default"],
      [false, false, true, "firefox-default"],
      [false, true, false, "firefox-default"],
    ],
  );
  assert.equal(pin.parentId, null);
  assert.equal(
    (await h.request("context.import", {name: "research", tabs: [row("x", null, {active: true})]})).error,
    "That context name is already in use.",
  );
});

test("an imported tab keeps its page title next to its name, and files without page titles still import", async () => {
  const h = setup();
  const named = {title: "Spec", label: "Spec"};
  const reply = await h.request("context.import", {
    name: "Research",
    tabs: [
      row("open", null, {active: true}),
      row("new", null, {...named, pageTitle: "Real page title"}),
      row("old", null, named),
      row("url", null, {...named, pageTitle: "https://example.com/url"}),
    ],
  });
  assert.equal(reply.ok, true, reply.error);
  const {windowId} = (await h.request("context.open", {contextId: reply.result.id})).result;
  await h.idle();
  assert.deepEqual(
    h.firefox
      .windowTabs(windowId)
      .slice(1)
      .map(({title, discarded}) => [title, discarded]),
    [
      ["Real page title", true],
      ["https://example.com/old", true],
      ["https://example.com/url", true],
    ],
    "Firefox's tab strip shows the page title, or the URL while it is unknown",
  );
  const tree = (await h.request("tree.get", {windowId})).result;
  assert.deepEqual(
    tree.slice(1).map(({title, label, pageTitle}) => [title, label, pageTitle]),
    [
      ["Spec", "Spec", "Real page title"],
      ["Spec", "Spec", null],
      ["Spec", "Spec", null],
    ],
  );
});

const invalid = {
  "no tabs": [[], [], /at least one tab/],
  "duplicate tab IDs": [[row("a", null, {active: true}), row("a")], [], /Tab IDs must be unique/],
  "a tab without a URL": [[row("a", null, {active: true, url: null})], [], /needs a URL/],
  "a missing parent": [[row("a", "ghost", {active: true})], [], /missing parent/],
  "a parent cycle": [[row("a", "b", {active: true}), row("b", "a")], [], /cycle/],
  "pinned after unpinned": [
    [row("a", null, {active: true}), row("b", null, {pinned: true})],
    [],
    /Pinned tabs must precede/,
  ],
  "no selected tab": [[row("a")], [], /exactly one selected tab/],
  "two selected tabs": [
    [row("a", null, {active: true}), row("b", null, {active: true})],
    [],
    /exactly one selected tab/,
  ],
  "non-boolean flags": [[row("a", null, {active: "yes"})], [], /must be booleans/],
  "a page title that is not text": [[row("a", null, {active: true, pageTitle: 7})], [], /Invalid page title/],
  "an unknown container": [[row("a", null, {active: true, containerId: "c9"})], [], /Invalid container assignment/],
  "duplicate container IDs": [
    [row("a", null, {active: true})],
    [container("c"), container("c")],
    /Container IDs must be unique/,
  ],
  "an incomplete container": [
    [row("a", null, {active: true})],
    [{id: "c", name: "Work", color: "", icon: "x"}],
    /needs a name, color, and icon/,
  ],
};
test("import keeps pages Firefox cannot reopen so they come back as placeholders", async () => {
  const h = setup();
  const reply = await h.request("context.import", {
    name: "Local",
    containers: [],
    tabs: [row("a", null, {active: true}), row("f", "a", {url: "file:///Users/me/report.pdf"})],
  });
  assert.equal(reply.ok, true, reply.error);
  const saved = h.firefox.storage["contexts.v1"][reply.result.id];
  assert.deepEqual(
    saved.tabs.map(t => t.url),
    ["https://example.com/a", "file:///Users/me/report.pdf"],
  );
});

for (const [label, [tabs, containers, error]] of Object.entries(invalid)) {
  test(`import rejects ${label} without saving anything`, async () => {
    const h = setup({existing: {id: "existing", name: "Existing", tabs: [tab("e")]}});
    const reply = await h.request("context.import", {name: "New", tabs, containers});
    assert.equal(reply.ok, false);
    assert.match(reply.error, error);
    assert.deepEqual(Object.keys(h.firefox.storage["contexts.v1"]), ["existing"]);
    assert.equal(h.firefox.identities.length, 0);
  });
}

test("import maps containers by name, color and icon and creates missing ones only on request", async () => {
  const h = setup();
  h.firefox.identities.push({name: "Work", color: "blue", icon: "briefcase", cookieStoreId: "firefox-container-7"});
  const tabs = [row("a", null, {active: true, containerId: "w"}), row("b", null, {containerId: "p"})];
  const containers = [container("w", "Work"), container("p", "Personal")];
  const refused = await h.request("context.import", {name: "Mixed", tabs, containers});
  assert.match(refused.error, /Create the missing "Personal" container/);
  assert.equal(h.firefox.identities.length, 1);
  const reply = await h.request("context.import", {name: "Mixed", tabs, containers, createContainers: true});
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(
    h.firefox.identities.map(i => i.name),
    ["Work", "Personal"],
  );
  const saved = h.firefox.storage["contexts.v1"][reply.result.id];
  assert.deepEqual(
    saved.tabs.map(t => t.cookieStoreId),
    ["firefox-container-7", h.firefox.identities[1].cookieStoreId],
  );
});

test("import refuses ambiguous destination containers", async () => {
  const h = setup();
  for (const id of [1, 2])
    h.firefox.identities.push({name: "Work", color: "blue", icon: "briefcase", cookieStoreId: `c${id}`});
  const reply = await h.request("context.import", {
    name: "Work tabs",
    tabs: [row("a", null, {active: true, containerId: "w"})],
    containers: [container("w", "Work")],
  });
  assert.match(reply.error, /Several destination containers match "Work"/);
});

test("the local socket cannot import contexts", async () => {
  const h = setup();
  const reply = await h.socket("context.import", {name: "Sneaky", tabs: [row("a", null, {active: true})]});
  assert.equal(reply.ok, false);
  assert.deepEqual(h.firefox.storage["contexts.v1"], {});
});
