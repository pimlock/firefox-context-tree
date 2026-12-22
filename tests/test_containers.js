"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

const WORK = "firefox-container-1";
const PERSONAL = "firefox-container-2";

async function setup(tabs, {live = ["home"], firefox: options = {}, extra = {}} = {}) {
  const contexts = {home: {id: "home", name: "Home", tabs}, ...extra};
  const firefox = createFirefox({contexts, live, enforceContainers: true, ...options});
  for (const name of ["Work", "Personal"]) {
    await firefox.browser.contextualIdentities.create({name, color: "blue", icon: "circle"});
  }
  const background = loadBackground(firefox);
  const windowId = [...firefox.windows.keys()][0];
  const request = async (method, params = {}) => {
    const reply = await background.request(method, {windowId, ...params});
    assert.equal(reply.ok, true, `${method}: ${reply.error}`);
    return reply.result;
  };
  const strip = (id = windowId) =>
    firefox
      .windowTabs(id)
      .map(item => [item.metadata?.id ?? "?", item.cookieStoreId.replace("firefox-", "")].join(" "));
  const tree = async () => new Map((await request("tree.get", {appearance: true})).map(node => [node.id, node]));
  return {firefox, background, windowId, request, strip, tree};
}

test("a new tab opens in the chosen container, or in none", async () => {
  const {firefox, request, windowId} = await setup([tab("a", null, {cookieStoreId: WORK}), tab("b")]);
  const opened = async params => {
    const {tabId} = await request("tab.open", {url: "about:newtab", ...params});
    return firefox.tabs.get(tabId);
  };
  const inside = await opened({afterId: "a", containerId: PERSONAL});
  assert.equal(inside.cookieStoreId, PERSONAL);
  assert.equal(inside.index, 1, "below the tab it was opened from");
  assert.equal((await opened({parentId: "a", containerId: "firefox-default"})).cookieStoreId, "firefox-default");
  assert.equal(firefox.windowTabs(windowId).length, 4);
});

test("a container that no longer exists opens no tab", async () => {
  const {background, firefox, windowId} = await setup([tab("a")]);
  for (const [method, params] of [
    ["tab.open", {url: "about:newtab"}],
    ["tab.reopen-in-container", {tabIds: ["a"]}],
  ]) {
    const reply = await background.request(method, {windowId, containerId: "firefox-container-9", ...params});
    assert.equal(reply.code, "containerMissing", method);
  }
  assert.equal(firefox.windowTabs(windowId).length, 1);
});

test("a tab reopened in a container stays the same tab of the tree", async () => {
  const {firefox, request, strip, tree, windowId} = await setup([
    tab("a"),
    tab("b", "a", {note: "Read", label: "Mine", folded: true, openedAt: 5, lastUsedAt: 7}),
    tab("b1", "b"),
    tab("c", null, {active: true}),
  ]);
  const before = (await tree()).get("b");
  assert.deepEqual(await request("tab.reopen-in-container", {tabIds: ["b", "c"], containerId: WORK}), {reopened: 2});

  assert.deepEqual(strip(), ["a default", "b container-1", "b1 default", "c container-1"]);
  const after = await tree();
  const {tabId: _, cookieStoreId: __, pageTitle: _p, ...kept} = after.get("b");
  const {tabId: ___, cookieStoreId: ____, pageTitle: _q, ...expected} = before;
  assert.deepEqual(kept, expected);
  assert.equal(after.get("b1").parentId, "b");
  assert.equal(after.get("c").active, true, "the active tab stays active");
  assert.deepEqual(
    firefox.recentlyClosed.map(entry => entry.tab.title),
    ["c", "b"],
    "Firefox can bring the old tabs back",
  );
  assert.equal(firefox.windowTabs(windowId).length, 4);
});

test("a tab reopened in a container keeps its group, pin, mute, and unloaded state", async () => {
  const {firefox, request, strip, tree} = await setup([
    tab("p", null, {pinned: true}),
    tab("g"),
    tab("h"),
    tab("u", null, {discarded: true}),
  ]);
  const group = await request("group.create", {tabIds: ["g"], title: "Trip"});
  await request("tab.mute", {tabIds: ["g"], muted: true});
  await request("tab.reopen-in-container", {tabIds: ["p", "g", "u"], containerId: PERSONAL});

  assert.deepEqual(strip(), ["p container-2", "g container-2", "h default", "u container-2"]);
  const after = await tree();
  assert.equal(after.get("p").pinned, true);
  assert.equal(after.get("g").groupId, group.id, "a group whose only tab reopens does not close");
  assert.equal((await request("group.list"))[0].title, "Trip");
  assert.equal(firefox.tabs.get(after.get("g").tabId).muted, true);
  assert.equal(after.get("u").discarded, true, "an unloaded tab does not load");
});

test("reopening skips tabs already in the container and pages Firefox does not open in one", async () => {
  const {background, firefox, request, windowId} = await setup([
    tab("a", null, {cookieStoreId: WORK}),
    tab("b", null, {url: "about:config"}),
    tab("c"),
  ]);
  const ids = firefox.windowTabs(windowId).map(item => item.id);
  assert.deepEqual(await request("tab.reopen-in-container", {tabIds: ["a", "b", "c"], containerId: WORK}), {
    reopened: 1,
  });
  assert.deepEqual(
    firefox
      .windowTabs(windowId)
      .slice(0, 2)
      .map(item => item.id),
    ids.slice(0, 2),
  );
  const reply = await background.request("tab.reopen-in-container", {windowId, tabIds: ["b"], containerId: WORK});
  assert.equal(reply.code, "containerPages");
});

test("a tab whose page asks to stay keeps its place, and no copy is left", async () => {
  const {firefox, request, strip, windowId} = await setup([tab("a", null, {active: true}), tab("a1", "a"), tab("b")]);
  const [kept] = firefox.windowTabs(windowId);
  const {remove} = firefox.browser.tabs;
  firefox.browser.tabs.remove = async id => (id === kept.id ? undefined : remove(id));
  assert.deepEqual(await request("tab.reopen-in-container", {tabIds: ["a"], containerId: WORK}), {reopened: 0});
  assert.deepEqual(strip(), ["a default", "a1 default", "b default"]);
  assert.equal(firefox.tabs.get(kept.id).active, true);
});

test("a saved context opens when a tab's container was deleted, and its window is told once", async () => {
  const tabs = [
    tab("a", null, {cookieStoreId: "firefox-container-9", active: true, note: "n"}),
    tab("b", "a", {cookieStoreId: WORK}),
  ];
  const {firefox, request, strip} = await setup([tab("x")], {extra: {trip: {id: "trip", name: "Trip", tabs}}});
  const {windowId: opened} = await request("context.open", {contextId: "trip"});
  assert.deepEqual(strip(opened), ["a default", "b container-1"]);
  assert.equal(firefox.windowTabs(opened)[0].metadata.note, "n");
  assert.deepEqual(await request("container.lost", {windowId: opened}), {tabs: 1});
  assert.deepEqual(await request("container.lost", {windowId: opened}), {tabs: 0});
});

test("a context whose tabs fail to open for another reason still fails", async () => {
  const {firefox, background, windowId} = await setup([tab("x")], {
    extra: {trip: {id: "trip", name: "Trip", tabs: [tab("a", null, {cookieStoreId: WORK})]}},
  });
  firefox.browser.tabs.create = async () => {
    throw new Error("Firefox said no");
  };
  const reply = await background.request("context.open", {windowId, contextId: "trip"});
  assert.equal(reply.ok, false);
  assert.match(reply.error, /Firefox said no/);
});
