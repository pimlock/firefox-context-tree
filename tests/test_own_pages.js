"use strict";

// The extension's own pages, which Firefox closes when it updates the extension while it runs (#421,
// extension/own-pages.js). tests/e2e/scenarios/update-keeps-own-pages.mjs does it in a real Firefox.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

const BASE = "moz-extension://test/";
const group = name => `${BASE}group.html#${name}`;
const stands = url => `${BASE}placeholder.html#${new URLSearchParams({url, title: url})}`;
const isOwn = item => item.url.startsWith(BASE);

function createWork(tabs, extra = {}) {
  const contexts = {work: {id: "work", name: "Work", tabs, savedAt: new Date(0).toISOString(), ...extra}};
  const firefox = createFirefox({contexts, live: ["work"]});
  const windowId = [...firefox.windows.keys()][0];
  firefox.windows.get(windowId).focused = true;
  firefox.clock.advance(3600000);
  return {firefox, windowId};
}

function stopOld(firefox) {
  for (const event of Object.values(firefox.events).flatMap(Object.values)) event.listeners.length = 0;
}

// As Firefox does: it closes the pages one by one, and shows the next tab when the current one goes. The old version no
// longer runs.
async function closePages(firefox) {
  stopOld(firefox);
  for (const {id} of [...firefox.tabs.values()].filter(isOwn)) {
    const {windowId, index, active} = firefox.tabs.get(id);
    await firefox.browser.tabs.remove(id);
    const left = firefox.windowTabs(windowId);
    if (active && left.length) {
      Object.assign(firefox.tabs.get((left[index] ?? left.at(-1)).id), {
        active: true,
        lastAccessed: firefox.clock.now(),
      });
    }
    firefox.clock.advance(3);
  }
}

async function startNew(firefox, {reason = "update", wait = 400} = {}) {
  firefox.clock.advance(wait);
  const h = loadBackground(firefox);
  if (reason) firefox.events.runtime.onInstalled.fire({reason, previousVersion: "0.30.0"});
  await h.idle();
  return h;
}

const shape = (firefox, windowId) =>
  firefox.windowTabs(windowId).map(item => ({
    id: item.metadata?.id,
    parentId: item.metadata?.parentId ?? null,
    label: item.metadata?.label ?? null,
    note: item.metadata?.note ?? "",
    url: item.url,
    pinned: item.pinned,
    active: item.active,
    container: item.cookieStoreId,
  }));
const ids = (firefox, windowId) => shape(firefox, windowId).map(item => item.id);

const TABS = [
  tab("pin", null, {url: stands("about:config"), pinned: true}),
  tab("a", null, {active: true}),
  tab("research", "a", {url: group("Research"), note: "Read first", folded: true}),
  tab("b", "research"),
  tab("prefs", null, {url: stands("about:preferences"), label: "My settings", cookieStoreId: "firefox-container-1"}),
  tab("settings", null, {url: `${BASE}options.html#tabs`}),
  tab("c"),
];

test("after an update the pages it closed are back once, in place, with what they had (#421)", async () => {
  const {firefox, windowId} = createWork(TABS);
  const before = shape(firefox, windowId);
  await closePages(firefox);
  assert.deepEqual(ids(firefox, windowId), ["a", "b", "c"]);
  await startNew(firefox);
  assert.deepEqual(shape(firefox, windowId), before);
  assert.equal(firefox.recentlyClosed.length, 0);
  assert.equal(firefox.storage["reopeningOwnPages.v1"], undefined);
});

test("a second update right after the first brings them back again (#421)", async () => {
  const {firefox, windowId} = createWork(TABS);
  const before = shape(firefox, windowId);
  for (let i = 0; i < 2; i++) {
    firefox.clock.advance(5000);
    await closePages(firefox);
    await startNew(firefox);
  }
  assert.deepEqual(shape(firefox, windowId), before);

  // The second one comes while the first is still opening them: one page is back, and the others closed long before it.
  firefox.clock.advance(5000);
  await closePages(firefox);
  const {restore} = firefox.browser.sessions;
  let restored = 0;
  firefox.browser.sessions.restore = async id => {
    if (restored++) return new Promise(() => {});
    return restore(id);
  };
  firefox.clock.advance(400);
  loadBackground(firefox);
  firefox.events.runtime.onInstalled.fire({reason: "update"});
  await new Promise(resolve => setTimeout(resolve, 50));
  firefox.browser.sessions.restore = restore;
  firefox.clock.advance(5000);
  await closePages(firefox);
  await startNew(firefox);
  assert.deepEqual(new Set(ids(firefox, windowId)), new Set(before.map(item => item.id)));
  assert.equal(firefox.windowTabs(windowId).length, before.length);
});

test("nothing opens at a start of Firefox, after the extension was off, or for a page closed long ago (#421)", async () => {
  for (const options of [{reason: null}, {reason: "browser_update"}, {reason: "install"}, {wait: 60000}]) {
    const {firefox, windowId} = createWork(TABS);
    await closePages(firefox);
    await startNew(firefox, options);
    assert.deepEqual(ids(firefox, windowId), ["a", "b", "c"], JSON.stringify(options));
  }
});

test("a page that the user closed before the update stays closed (#421)", async () => {
  // With other pages open at the update, and with none.
  for (const others of [true, false]) {
    const {firefox, windowId} = createWork(TABS);
    const old = loadBackground(firefox);
    await old.idle();
    await old.request("tab.close", {windowId, tabIds: others ? ["prefs"] : ["pin", "research", "prefs", "settings"]});
    await old.idle();
    firefox.clock.advance(others ? 200 : 3000);
    await closePages(firefox);
    await startNew(firefox);
    const left = others ? ["pin", "a", "research", "b", "settings", "c"] : ["a", "b", "c"];
    assert.deepEqual(ids(firefox, windowId), left);
    assert.equal(firefox.windowTabs(windowId).find(item => item.active).metadata.id, "a");
  }
});

test("a page that was current is shown again, unless the user went on (#421)", async () => {
  const tabs = [
    tab("a"),
    tab("shown", null, {url: group("Shown"), active: true}),
    tab("next", null, {url: group("Next")}),
    tab("b"),
  ];
  const active = ({firefox, windowId}) => firefox.windowTabs(windowId).find(item => item.active).metadata.id;
  const h = createWork(tabs);
  await closePages(h.firefox);
  assert.equal(active(h), "b");
  await startNew(h.firefox);
  assert.deepEqual([ids(h.firefox, h.windowId), active(h)], [["a", "shown", "next", "b"], "shown"]);

  const moved = createWork(tabs);
  await closePages(moved.firefox);
  moved.firefox.clock.advance(400);
  const background = loadBackground(moved.firefox);
  const first = moved.firefox.windowTabs(moved.windowId)[0].id;
  await moved.firefox.browser.tabs.update(first, {active: true});
  moved.firefox.events.tabs.onActivated.fire({windowId: moved.windowId, tabId: first});
  moved.firefox.events.runtime.onInstalled.fire({reason: "update"});
  await background.idle();
  assert.deepEqual([ids(moved.firefox, moved.windowId), active(moved)], [["a", "shown", "next", "b"], "a"]);
});

test("a group that had only such pages is made again, and a collapsed group stays collapsed (#421)", async () => {
  const record = {note: "", color: "green"};
  const groups = [
    {id: 5, title: "Trip", collapsed: true, ...record},
    {id: 6, title: "Ours", collapsed: false, ...record, note: "Why"},
  ];
  const tabs = [
    tab("a", null, {active: true}),
    tab("trip", null, {groupId: 5}),
    tab("inner", null, {url: group("Inner"), groupId: 5}),
    tab("first", null, {url: group("First"), groupId: 6}),
    tab("second", null, {url: group("Second"), groupId: 6}),
    tab("b"),
  ];
  const {firefox, windowId} = createWork(tabs, {groups});
  const native = new Map(firefox.windowTabs(windowId).map(item => [item.metadata.id, item.id]));
  for (const item of firefox.tabs.values()) item.groupId = undefined;
  const {tabs: api, tabGroups} = firefox.browser;
  const made = new Map();
  for (const {id, title, color, collapsed} of groups) {
    const members = tabs.filter(item => item.groupId === id).map(item => native.get(item.id));
    made.set(id, await api.group({tabIds: members, createProperties: {windowId}}));
    await tabGroups.update(made.get(id), {title, color, collapsed});
  }
  const context = firefox.storage["contexts.v1"].work;
  for (const item of [...context.groups, ...context.tabs]) {
    if (made.has(item.groupId)) item.groupId = made.get(item.groupId);
    if (made.has(item.id)) item.id = made.get(item.id);
  }
  await closePages(firefox);
  const h = await startNew(firefox);
  assert.deepEqual(ids(firefox, windowId), ["a", "trip", "inner", "first", "second", "b"]);
  const {result} = await h.request("group.list", {windowId});
  assert.deepEqual(
    result.map(({title, color, collapsed, note}) => ({title, color, collapsed, note})),
    groups.map(({title, color, collapsed, note}) => ({title, color, collapsed, note})),
  );
  const members = result.map(({id}) => firefox.windowTabs(windowId).filter(item => item.groupId === id));
  assert.deepEqual(
    members.map(list => list.map(item => item.metadata.id)),
    [
      ["trip", "inner"],
      ["first", "second"],
    ],
  );
});

test("the context keeps the pages when the user parks at once, or closes the window (#421)", async () => {
  const {firefox, windowId} = createWork(TABS);
  await closePages(firefox);
  firefox.clock.advance(400);
  const h = loadBackground(firefox);
  firefox.events.runtime.onInstalled.fire({reason: "update"});
  const parked = await h.request("context.park", {windowId});
  assert.equal(parked.ok, true);
  await h.idle();
  const saved = () => firefox.storage["contexts.v1"].work.tabs.map(item => item.id);
  assert.deepEqual(
    saved(),
    TABS.map(item => item.id),
  );

  const closing = createWork(TABS);
  await closePages(closing.firefox);
  await closing.firefox.browser.tabs.remove(closing.firefox.windowTabs(closing.windowId).map(item => item.id));
  await startNew(closing.firefox);
  assert.deepEqual(
    closing.firefox.storage["contexts.v1"].work.tabs.map(item => item.id),
    TABS.map(item => item.id),
  );
  assert.equal(closing.firefox.windows.size, 0);
});

test("an auto-save never sees the window without the pages (#421)", async () => {
  const {firefox, windowId} = createWork(TABS);
  await closePages(firefox);
  const seen = [];
  const {set} = firefox.browser.storage.local;
  firefox.browser.storage.local.set = async values => {
    if (values["contexts.v1"]) seen.push(structuredClone(values["contexts.v1"].work.tabs.map(item => item.id)));
    return set(values);
  };
  const h = await startNew(firefox);
  await h.run(`saveOpenContexts([${windowId}])`);
  const all = TABS.map(item => item.id);
  for (const list of seen) assert.deepEqual(list, all);
  assert.deepEqual(
    firefox.storage["contexts.v1"].work.tabs.map(item => [item.id, item.active === true]),
    all.map(id => [id, id === "a"]),
  );
});

test("the approval screen does not come back, and Chrome opens nothing (#421)", async () => {
  const {firefox, windowId} = createWork([
    tab("a", null, {active: true}),
    tab("approve", null, {url: `${BASE}options.html#approval-screen`}),
  ]);
  await closePages(firefox);
  await startNew(firefox);
  assert.deepEqual(ids(firefox, windowId), ["a"]);

  const chrome = createWork(TABS);
  delete chrome.firefox.browser.runtime.getBrowserInfo;
  await closePages(chrome.firefox);
  await startNew(chrome.firefox);
  assert.deepEqual(ids(chrome.firefox, chrome.windowId), ["a", "b", "c"]);
});
