"use strict";

// Tree, opener and tab-command behaviour of background.js, exercised through
// the internal request() API and the browser event listeners.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createClock, createFirefox, loadBackground, tab} = require("./helpers/firefox");

function setup({contexts = {}, live = [], storage, time = Date.UTC(2026, 0, 15, 12), restoreTabsLazily} = {}) {
  const firefox = createFirefox({contexts, live, storage, clock: createClock(time), restoreTabsLazily});
  return {firefox, ...loadBackground(firefox)};
}

const node = (id, parentId = null, extra = {}) => ({
  id,
  parentId,
  folded: false,
  label: null,
  openedAt: null,
  lastUsedAt: null,
  note: "",
  ...extra,
});
const page = (id, extra = {}) => ({url: `https://example.com/${id}`, title: id, ...extra});

async function tree(h, windowId) {
  const reply = await h.request("tree.get", {windowId});
  assert.equal(reply.ok, true, reply.error);
  return reply.result;
}
const DAY_MS = 86400000;
const links = rows => rows.map(row => [row.id, row.parentId]);
// Row IDs in the order the sidebar shows them: each tab followed by its branch.
function displayOrder(rows) {
  const children = Map.groupBy(rows, row => row.parentId);
  const walk = parentId => (children.get(parentId) ?? []).flatMap(row => [row.id, ...walk(row.id)]);
  return walk(null);
}
const stripOrder = (h, windowId) => h.firefox.windowTabs(windowId).map(tab => tab.metadata?.id);

// a
// ├─ b
// │  └─ c
// └─ d
// z
function branchWindow(h) {
  return h.firefox.openWindow([
    {...page("a"), metadata: node("a")},
    {...page("b"), metadata: node("b", "a")},
    {...page("c"), metadata: node("c", "b")},
    {...page("d"), metadata: node("d", "a")},
    {...page("z"), active: true, metadata: node("z")},
  ]);
}
const branchLinks = [
  ["a", null],
  ["b", "a"],
  ["c", "b"],
  ["d", "a"],
  ["z", null],
];

test("a new tab opened from a link is placed under its opener and records its opening time", async () => {
  const h = setup();
  const {
    windowId,
    tabIds: [openerId],
  } = h.firefox.openWindow([{...page("a"), active: true, metadata: node("a")}]);
  const created = await h.firefox.browser.tabs.create({windowId, ...page("b"), openerTabId: openerId});
  h.firefox.events.tabs.onCreated.fire(created);
  h.firefox.clock.advance(5000);
  await h.idle();
  const stored = h.firefox.tabs.get(created.id).metadata;
  assert.equal(stored.parentId, "a");
  assert.equal(stored.openedAt, Date.UTC(2026, 0, 15, 12));
  assert.deepEqual(links(await tree(h, windowId)), [
    ["a", null],
    [stored.id, "a"],
  ]);
});

test("stored tree links take precedence over Firefox opener IDs", async () => {
  const h = setup();
  const {
    windowId,
    tabIds: [first],
  } = h.firefox.openWindow([
    {...page("a"), metadata: node("a")},
    {...page("b"), metadata: node("b")},
  ]);
  h.firefox.tabs.get(first + 1).openerTabId = first;
  assert.deepEqual(links(await tree(h, windowId)), [
    ["a", null],
    ["b", null],
  ]);
});

test("a pinned child moves out of its branch and goes back when it is unpinned", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("parent"), metadata: node("parent")},
    {...page("child"), metadata: node("child", "parent")},
  ]);
  const pin = pinned => h.request("tab.pin", {windowId, tabId: "child", pinned});
  for (const pinned of [true, false]) {
    assert.equal((await pin(pinned)).ok, true);
    const child = (await tree(h, windowId)).find(tab => tab.id === "child");
    assert.equal(child.pinned, pinned);
    assert.equal(child.parentId, pinned ? null : "parent");
    assert.deepEqual(stripTitles(h, windowId), pinned ? ["child", "parent"] : ["parent", "child"]);
  }
});

test("damaged tree metadata is repaired: duplicate IDs, missing parents and cycles", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow([
    {...page("a"), metadata: node("a", "b")},
    {...page("b"), metadata: node("b", "a")},
    {...page("dup"), metadata: node("a")},
    {...page("orphan"), metadata: node("orphan", "gone")},
  ]);
  const rows = await tree(h, windowId);
  assert.equal(new Set(rows.map(row => row.id)).size, 4, "IDs must be unique");
  assert.deepEqual(links(rows.slice(0, 2)), [
    ["a", null],
    ["b", "a"],
  ]);
  assert.notEqual(rows[2].id, "a");
  assert.equal(rows[3].parentId, null);
  // The repairs are persisted so the sidebar and the CLI agree on the tree.
  assert.equal(h.firefox.tabs.get(tabIds[2]).metadata.id, rows[2].id);
  assert.equal(h.firefox.tabs.get(tabIds[0]).metadata.parentId, null);
});

test("a tab without its own stored ID keeps one generated ID across reads that don't write", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow([
    {...page("a"), metadata: node("a")},
    {...page("copy"), metadata: node("a")},
    {...page("unloaded"), discarded: true},
  ]);
  const quiet = async () => {
    h.sandbox.__windowId = windowId;
    return (await h.run("windowTree(__windowId, false, false)")).map(row => row.id);
  };
  const first = await quiet();
  assert.equal(new Set(first).size, 3);
  assert.deepEqual(await quiet(), first);
  assert.equal(h.firefox.writes(), 0);
  assert.deepEqual(
    (await tree(h, windowId)).map(row => row.id),
    first,
  );
  assert.deepEqual(
    tabIds.map(id => h.firefox.tabs.get(id).metadata.id),
    first,
  );
  await h.firefox.browser.tabs.remove(tabIds[0]);
  h.firefox.events.tabs.onRemoved.fire(tabIds[0], {windowId, isWindowClosing: false});
  assert.deepEqual(await quiet(), first.slice(1), "a stored ID stays once the duplicate's original closes");
});

test("tree.get labels, falls back to URL titles and flags group pages when appearance is requested", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("a"), metadata: node("a", null, {label: "Renamed"})},
    {url: "https://example.com/untitled", title: "", metadata: node("b")},
    {url: "moz-extension://test/group.html#Work", title: "Work", metadata: node("g")},
  ]);
  const rows = (await h.request("tree.get", {windowId, appearance: true})).result;
  assert.deepEqual(
    rows.map(row => row.title),
    ["Renamed", "https://example.com/untitled", "Work"],
  );
  assert.deepEqual(
    rows.map(row => row.group),
    [false, false, true],
  );
  assert.equal((await tree(h, windowId))[0].group, undefined);
});

test("private windows are never read", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([page("secret")], {incognito: true});
  assert.deepEqual(await h.request("tree.get", {windowId}), {
    ok: false,
    error: "Private windows are unavailable.",
    code: "privateWindow",
    params: [],
  });
});

test("tab.place moves before, after and inside a branch and unfolds the new parent", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("a"), metadata: node("a")},
    {...page("a1"), metadata: node("a1", "a")},
    {...page("b"), metadata: node("b", null, {folded: true})},
    {...page("c"), metadata: node("c")},
  ]);
  const place = (tabId, targetId, position) => h.request("tab.place", {windowId, tabId, targetId, position});
  assert.equal((await place("c", "a", "before")).ok, true);
  assert.deepEqual(links(await tree(h, windowId)), [
    ["c", null],
    ["a", null],
    ["a1", "a"],
    ["b", null],
  ]);
  assert.equal((await place("c", "a1", "after")).ok, true);
  assert.deepEqual(links(await tree(h, windowId)), [
    ["a", null],
    ["a1", "a"],
    ["c", "a"],
    ["b", null],
  ]);
  assert.equal((await place("a1", "b", "inside")).ok, true);
  const rows = await tree(h, windowId);
  assert.equal(rows.find(row => row.id === "a1").parentId, "b");
  assert.equal(rows.find(row => row.id === "b").folded, false);
  assert.match((await place("a", "c", "inside")).error, /own branch/);
  assert.match((await place("a", "b", "sideways")).error, /Invalid tab placement/);
});

test("tab.place moves the tab's branch in Firefox's tab strip to where the tree shows it", async () => {
  const h = setup();
  const {windowId} = branchWindow(h);
  const place = async (tabId, targetId, position) => {
    const reply = await h.request("tab.place", {windowId, tabId, targetId, position});
    assert.equal(reply.ok, true, reply.error);
    const rows = await tree(h, windowId);
    assert.deepEqual(stripOrder(h, windowId), displayOrder(rows), `${tabId} ${position} ${targetId}`);
    return displayOrder(rows);
  };
  assert.deepEqual(await place("z", "a", "after"), ["a", "b", "c", "d", "z"], "after the target's whole branch");
  assert.deepEqual(await place("z", "b", "after"), ["a", "b", "c", "z", "d"]);
  assert.deepEqual(await place("b", "z", "after"), ["a", "z", "b", "c", "d"], "a tab moves with its branch");
  assert.deepEqual(await place("b", "a", "before"), ["b", "c", "a", "z", "d"]);
  assert.deepEqual(await place("b", "a", "inside"), ["a", "z", "d", "b", "c"], "inside makes the last child");
  assert.deepEqual(await place("z", "d", "inside"), ["a", "d", "z", "b", "c"]);
  assert.deepEqual(await place("c", "a", "after"), ["a", "d", "z", "b", "c"], "out of its parent, after the branch");
  assert.deepEqual(links(await tree(h, windowId)).at(-1), ["c", null]);
});

test("tab.place keeps pinned and unpinned tabs apart in Firefox's tab strip", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("pin"), pinned: true, metadata: node("pin")},
    {...page("pinned child"), pinned: true, metadata: node("pinned child", "pin")},
    {...page("a"), metadata: node("a")},
    {...page("b"), metadata: node("b")},
  ]);
  assert.equal((await h.request("tab.place", {windowId, tabId: "b", targetId: "pin", position: "inside"})).ok, true);
  assert.deepEqual(stripOrder(h, windowId), ["pin", "pinned child", "b", "a"]);
  assert.equal((await tree(h, windowId)).find(row => row.id === "b").parentId, "pin");
});

test("tab.reparent rejects cycles and unknown parents and can make a root", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("a"), metadata: node("a")},
    {...page("b"), metadata: node("b", "a")},
    {...page("c"), metadata: node("c", "b")},
  ]);
  const reparent = (tabId, parentId) => h.request("tab.reparent", {windowId, tabId, parentId});
  assert.match((await reparent("a", "c")).error, /own branch/);
  assert.match((await reparent("a", "missing")).error, /Parent tab not found/);
  assert.equal((await reparent("c", null)).ok, true);
  assert.equal((await reparent("b", "c")).ok, true);
  assert.deepEqual(links(await tree(h, windowId)), [
    ["a", null],
    ["c", null],
    ["b", "c"],
  ]);
});

test("tab.fold requires a boolean and keeps notes and other metadata", async () => {
  const h = setup();
  const {
    windowId,
    tabIds: [id],
  } = h.firefox.openWindow([{...page("a"), metadata: node("a", null, {note: "n", openedAt: 1})}]);
  assert.equal((await h.request("tab.fold", {windowId, tabId: "a", folded: "yes"})).ok, false);
  assert.equal((await h.request("tab.fold", {windowId, tabId: "a", folded: true})).ok, true);
  assert.deepEqual(h.firefox.tabs.get(id).metadata, node("a", null, {folded: true, note: "n", openedAt: 1}));
});

test("tab.open links the new tab to its parent and refuses pages Context Tree cannot reopen", async () => {
  const h = setup();
  const {
    windowId,
    tabIds: [parentTab],
  } = h.firefox.openWindow([{...page("a"), active: true, metadata: node("a")}]);
  const reply = await h.request("tab.open", {windowId, url: "https://example.com/new", parentId: "a", active: false});
  assert.equal(reply.ok, true, reply.error);
  const created = h.firefox.tabs.get(reply.result.tabId);
  assert.equal(created.openerTabId, parentTab);
  assert.equal(created.active, false);
  assert.equal(created.metadata.parentId, "a");
  assert.equal(created.metadata.openedAt, h.firefox.clock.now());
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "about:config", "data:text/html,x"]) {
    assert.equal((await h.request("tab.open", {windowId, url})).ok, false, url);
  }
  assert.match(
    (await h.request("tab.open", {windowId, url: "https://example.com", parentId: "nope"})).error,
    /Parent tab/,
  );
});

test("tab.open with afterId adds a sibling after the tab's branch, and after pinned tabs", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("pin1"), pinned: true, metadata: node("pin1")},
    {...page("pin2"), pinned: true, metadata: node("pin2")},
    {...page("root"), metadata: node("root")},
    {
      ...page("clicked"),
      active: true,
      cookieStoreId: "firefox-container-1",
      metadata: node("clicked", "root", {folded: true}),
    },
    {...page("child"), metadata: node("child", "clicked")},
    {...page("last"), metadata: node("last", "root")},
  ]);
  const open = async afterId => {
    const reply = await h.request("tab.open", {windowId, url: "about:newtab", afterId});
    assert.equal(reply.ok, true, reply.error);
    return reply.result.id;
  };
  const siblings = async parentId =>
    (await tree(h, windowId)).filter(tab => tab.parentId === parentId).map(tab => tab.id);

  const added = await open("clicked");
  assert.deepEqual(await siblings("root"), ["clicked", added, "last"]);
  assert.deepEqual(await siblings("clicked"), ["child"], "the branch stays whole");
  const created = h.firefox.windowTabs(windowId).find(tab => tab.metadata.id === added);
  assert.equal(created.cookieStoreId, "firefox-default");

  assert.deepEqual(stripOrder(h, windowId), displayOrder(await tree(h, windowId)), "Firefox's tab strip agrees");
  assert.equal(stripOrder(h, windowId)[5], added);

  const afterPinned = await open("pin1");
  assert.deepEqual(await siblings(null), ["pin1", "pin2", afterPinned, "root"]);
  const gone = await h.request("tab.open", {windowId, url: "about:newtab", afterId: "gone"});
  assert.equal(gone.code, "tabMissing");
});

test("tab.open with parentId places the child at the end of the branch, unfolds a folded parent, and respects pinned tabs", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("pin1"), pinned: true, metadata: node("pin1")},
    {...page("pin2"), pinned: true, metadata: node("pin2")},
    {...page("root"), metadata: node("root")},
    {...page("folded"), active: true, metadata: node("folded", "root", {folded: true})},
    {...page("child"), metadata: node("child", "folded")},
    {...page("after"), metadata: node("after", "root")},
  ]);
  const openChild = async parentId => {
    const reply = await h.request("tab.open", {windowId, url: "about:newtab", parentId});
    assert.equal(reply.ok, true, reply.error);
    return reply.result.id;
  };

  const added = await openChild("folded");
  const rows = await tree(h, windowId);
  assert.equal(rows.find(row => row.id === "folded").folded, false, "unfolds a folded parent");
  assert.deepEqual(
    rows.filter(row => row.parentId === "folded").map(row => row.id),
    ["child", added],
  );
  assert.deepEqual(stripOrder(h, windowId), displayOrder(rows), "Firefox's tab strip agrees");
  assert.equal(stripOrder(h, windowId)[5], added);

  const pinnedChild = await openChild("pin1");
  const rowsAfterPin = await tree(h, windowId);
  assert.equal(rowsAfterPin.find(row => row.id === pinnedChild).parentId, "pin1");
  assert.equal(stripOrder(h, windowId)[2], pinnedChild, "placed after all pinned tabs");
});

test("newTabPosition.v1 places Cmd+T new tabs as child or below the active tab, while root leaves them at the end", async () => {
  const createFirefoxNewTab = async (h, windowId, previousTabId, overrides = {}) => {
    const created = await h.firefox.browser.tabs.create({
      windowId,
      url: "about:newtab",
      active: true,
      ...overrides,
    });
    h.firefox.events.tabs.onCreated.fire(created);
    if (created.active) h.firefox.events.tabs.onActivated.fire({windowId, tabId: created.id, previousTabId});
    return created;
  };

  for (const mode of ["root", "child", "below"]) {
    const h = setup({storage: {"newTabPosition.v1": mode}});
    const {windowId, tabIds} = h.firefox.openWindow([
      {...page("root"), metadata: node("root")},
      {...page("branch"), active: true, metadata: node("branch", "root", {folded: true})},
      {...page("leaf"), metadata: node("leaf", "branch")},
      {...page("tail"), metadata: node("tail", "root")},
    ]);
    h.firefox.events.tabs.onActivated.fire({windowId, tabId: tabIds[1]});

    const created = await createFirefoxNewTab(h, windowId, tabIds[1]);
    const rows = await tree(h, windowId);
    const createdRow = rows.find(row => row.tabId === created.id);
    assert.ok(createdRow);
    if (mode === "root") {
      assert.equal(createdRow.parentId, null);
      assert.equal(stripOrder(h, windowId).at(-1), createdRow.id);
      assert.equal(rows.find(row => row.id === "branch").folded, true);
    } else if (mode === "child") {
      assert.equal(createdRow.parentId, "branch");
      assert.equal(rows.find(row => row.id === "branch").folded, false, "unfolds folded parent");
      assert.deepEqual(stripOrder(h, windowId), ["root", "branch", "leaf", createdRow.id, "tail"]);
    } else {
      assert.equal(createdRow.parentId, "root");
      assert.equal(rows.find(row => row.id === "branch").folded, true);
      assert.deepEqual(stripOrder(h, windowId), ["root", "branch", "leaf", createdRow.id, "tail"]);
    }
  }
});

test("newTabPosition.v1 seeds active tabs on startup and ignores non-Cmd+T tabs, extension-opened tabs, and closed active tabs", async () => {
  const contexts = {
    work: {
      id: "work",
      name: "Work",
      tabs: [
        {...tab("https://example.com/a", "a", {id: "a"}), active: false},
        {...tab("https://example.com/b", "b", {id: "b"}), active: true},
        {...tab("https://example.com/c", "c", {id: "c"}), active: false},
      ],
    },
  };
  const h = setup({contexts, live: ["work"], storage: {"newTabPosition.v1": "child"}});
  // Let startup activeTabs seeding resolve before creating a tab.
  await new Promise(resolve => setImmediate(resolve));
  const [win] = await h.firefox.browser.windows.getAll();
  const windowId = win.id;
  const activeNativeId = h.firefox.windowTabs(windowId).find(item => item.active).id;

  // Startup-seeded active tab works even without a prior onActivated event, and accepts about:blank.
  const blank = await h.firefox.browser.tabs.create({windowId, url: "about:blank", active: true});
  h.firefox.events.tabs.onCreated.fire(blank);
  h.firefox.events.tabs.onActivated.fire({windowId, tabId: blank.id, previousTabId: activeNativeId});
  let rows = await tree(h, windowId);
  assert.equal(rows.find(row => row.tabId === blank.id).parentId, "b");

  // Re-activate "a" for the guard checks.
  const tabA = h.firefox.windowTabs(windowId).find(item => item.metadata?.id === "a");
  h.firefox.events.tabs.onActivated.fire({windowId, tabId: tabA.id, previousTabId: blank.id});

  // 1. Extension-opened root tab (sidebar + New tab / palette New tab) stays root at the end.
  const extReply = await h.request("tab.open", {windowId, url: "about:newtab"});
  assert.equal(extReply.ok, true);
  h.firefox.events.tabs.onCreated.fire(h.firefox.tabs.get(extReply.result.tabId));
  rows = await tree(h, windowId);
  assert.equal(rows.find(row => row.id === extReply.result.id).parentId, null);

  // 2. Tab with openerTabId, inactive tab, non-newtab URL, pinned tab, discarded tab, restored tab are ignored.
  const ignoredCases = [
    {url: "about:newtab", active: true, openerTabId: tabA.id},
    {url: "about:newtab", active: false},
    {url: "https://example.com/direct", active: true},
    {url: "about:newtab", active: true, pinned: true},
    {url: "about:newtab", active: true, discarded: true},
  ];
  for (const spec of ignoredCases) {
    h.firefox.events.tabs.onActivated.fire({windowId, tabId: tabA.id});
    const item = await h.firefox.browser.tabs.create({windowId, ...spec});
    h.firefox.events.tabs.onCreated.fire(item);
    rows = await tree(h, windowId);
    const row = rows.find(entry => entry.tabId === item.id);
    if (spec.openerTabId) assert.equal(row.parentId, "a", "openerTabId is handled by windowTree, not Cmd+T");
    else assert.equal(row.parentId, null, `ignored ${JSON.stringify(spec)}`);
  }

  // 3. Restored tab with stored metadata is not moved.
  h.firefox.events.tabs.onActivated.fire({windowId, tabId: tabA.id});
  const restored = await h.firefox.browser.tabs.create({windowId, url: "about:newtab", active: true});
  await h.firefox.browser.sessions.setTabValue(restored.id, "node", node("restored-id", null, {openedAt: 100}));
  h.firefox.events.tabs.onCreated.fire(restored);
  rows = await tree(h, windowId);
  assert.equal(rows.find(row => row.id === "restored-id").parentId, null);

  // 4. Removing the tracked active tab clears activeTabs for that window.
  h.firefox.events.tabs.onActivated.fire({windowId, tabId: tabA.id});
  h.firefox.events.tabs.onRemoved.fire(tabA.id, {windowId, isWindowClosing: false});
  const afterRemove = await h.firefox.browser.tabs.create({windowId, url: "about:newtab", active: true});
  h.firefox.events.tabs.onCreated.fire(afterRemove);
  rows = await tree(h, windowId);
  assert.equal(rows.find(row => row.tabId === afterRemove.id).parentId, null);

  // 5. Detaching the tracked active tab clears activeTabs for the old window.
  h.firefox.events.tabs.onActivated.fire({windowId, tabId: tabA.id});
  h.firefox.events.tabs.onDetached.fire(tabA.id, {oldWindowId: windowId, oldPosition: 0});
  const afterDetach = await h.firefox.browser.tabs.create({windowId, url: "about:newtab", active: true});
  h.firefox.events.tabs.onCreated.fire(afterDetach);
  rows = await tree(h, windowId);
  assert.equal(rows.find(row => row.tabId === afterDetach.id).parentId, null);
});

test("newTabPosition.v1 tracks newly created windows without onActivated and respects pinned active tabs", async () => {
  // New window (Cmd+N): onCreated fires for the initial active tab without a prior onActivated.
  const h = setup({storage: {"newTabPosition.v1": "child"}});
  const {windowId, tabIds} = h.firefox.openWindow([{...page("first"), active: true, metadata: node("first")}]);
  h.firefox.events.tabs.onCreated.fire(h.firefox.tabs.get(tabIds[0]));

  const created = await h.firefox.browser.tabs.create({windowId, url: "about:newtab", active: true});
  h.firefox.events.tabs.onCreated.fire(created);
  const rows = await tree(h, windowId);
  assert.equal(rows.find(row => row.tabId === created.id).parentId, "first");

  // Pinned active tab with both "child" and "below" keeps the new tab after pinned tabs.
  for (const mode of ["child", "below"]) {
    const pinnedH = setup({storage: {"newTabPosition.v1": mode}});
    const pinnedWin = pinnedH.firefox.openWindow([
      {...page("pin1"), pinned: true, active: true, metadata: node("pin1")},
      {...page("pin2"), pinned: true, metadata: node("pin2")},
      {...page("root"), metadata: node("root")},
    ]);
    pinnedH.firefox.events.tabs.onActivated.fire({windowId: pinnedWin.windowId, tabId: pinnedWin.tabIds[0]});
    const next = await pinnedH.firefox.browser.tabs.create({
      windowId: pinnedWin.windowId,
      url: "about:newtab",
      active: true,
    });
    pinnedH.firefox.events.tabs.onCreated.fire(next);
    const pinnedRows = await tree(pinnedH, pinnedWin.windowId);
    const nextRow = pinnedRows.find(row => row.tabId === next.id);
    assert.equal(nextRow.parentId, mode === "child" ? "pin1" : null);
    assert.deepEqual(stripOrder(pinnedH, pinnedWin.windowId), ["pin1", "pin2", nextRow.id, "root"]);
  }
});

test("tab.reload reloads every given tab, including unloaded ones, and nothing when one is gone", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("a"), active: true, pinned: true, metadata: node("a")},
    {...page("b"), discarded: true, metadata: node("b")},
    {...page("c"), metadata: node("c", "b")},
  ]);
  const reloads = () => h.firefox.windowTabs(windowId).map(tab => tab.reloads ?? 0);
  assert.equal((await h.request("tab.reload", {windowId, tabIds: ["a", "gone"]})).ok, false);
  assert.deepEqual(reloads(), [0, 0, 0]);
  assert.deepEqual((await h.request("tab.reload", {windowId, tabIds: ["a", "b"]})).result, {reloaded: 2});
  assert.deepEqual(reloads(), [1, 1, 0]);
});

test("tab.mute gives every tab the same state, counts the changed ones, and tree.get reports it", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("a"), active: true, metadata: node("a")},
    {...page("b"), mutedInfo: {muted: true}, metadata: node("b")},
    {...page("c"), discarded: true, metadata: node("c")},
  ]);
  const muted = async () => (await h.request("tree.get", {windowId, appearance: true})).result.map(tab => tab.muted);
  assert.deepEqual(await muted(), [false, true, false]);
  const tabIds = ["a", "b", "c"];
  assert.deepEqual((await h.request("tab.mute", {windowId, tabIds, muted: true})).result, {changed: 2});
  assert.deepEqual(await muted(), [true, true, true]);
  assert.deepEqual((await h.request("tab.mute", {windowId, tabIds: ["b"], muted: false})).result, {changed: 1});
  assert.deepEqual(await muted(), [true, false, true]);
  assert.equal((await h.request("tab.mute", {windowId, tabIds})).code, "mutedBoolean");
});

test("tab.duplicate gives the copy its own ID while preserving the source's parent, note, and label", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("root"), metadata: node("root")},
    {...page("source"), metadata: node("source", "root", {note: "A note", label: "Label", folded: true, openedAt: 1})},
    {...page("child"), metadata: node("child", "source")},
  ]);
  const duplicate = tabIds => h.request("tab.duplicate", {windowId, tabIds});
  assert.equal((await duplicate(["source", "missing"])).ok, false);
  assert.equal((await tree(h, windowId)).length, 3);
  assert.equal((await duplicate(["source"])).result.duplicated, 1);
  const rows = await tree(h, windowId);
  const copy = rows.find(tab => tab.active);
  assert.equal(rows.length, 4);
  assert.notEqual(copy.id, "source");
  assert.equal(copy.url, "https://example.com/source");
  assert.equal(copy.parentId, "root");
  assert.equal(copy.note, "A note");
  assert.equal(copy.label, "Label");
  assert.equal(copy.folded, false);
  assert.equal(copy.openedAt, h.firefox.clock.now());
  assert.equal(rows.find(tab => tab.id === "child").parentId, "source");
});

const stripTitles = (h, windowId) => h.firefox.windowTabs(windowId).map(tab => tab.title);
// The strip's titles in the order the sidebar shows the rows, which it has to match.
const treeTitles = async (h, windowId) => {
  const rows = await tree(h, windowId);
  const titles = new Map(rows.map(row => [row.id, row.title]));
  return displayOrder(rows).map(id => titles.get(id));
};

test("tab.duplicate puts each copy after its source's branch in the tab strip and activates the last one (#102)", async () => {
  for (const [tabIds, expected, active] of [
    [["b"], ["a", "b", "c", "b", "d", "z"], 3],
    [["a"], ["a", "b", "c", "d", "a", "z"], 4],
    [["z"], ["a", "b", "c", "d", "z", "z"], 5],
    [["a", "b", "z"], ["a", "b", "c", "b", "d", "a", "z", "z"], 7],
    [["z", "c"], ["a", "b", "c", "c", "d", "z", "z"], 3],
  ]) {
    const h = setup();
    const {windowId} = branchWindow(h);
    assert.deepEqual((await h.request("tab.duplicate", {windowId, tabIds})).result, {duplicated: tabIds.length});
    assert.deepEqual(stripTitles(h, windowId), expected, `duplicated ${tabIds}`);
    assert.deepEqual(await treeTitles(h, windowId), expected, `the tree after ${tabIds}`);
    assert.deepEqual(
      h.firefox.windowTabs(windowId).flatMap((tab, index) => (tab.active ? [index] : [])),
      [active],
    );
  }
});

test("tab.duplicate places the copies of folded, pinned and container tabs after their branches (#102)", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("pin"), pinned: true, metadata: node("pin")},
    {...page("pin2"), pinned: true, metadata: node("pin2")},
    {...page("under pin"), metadata: node("under pin", "pin")},
    {...page("work"), cookieStoreId: "firefox-container-1", metadata: node("work", null, {folded: true})},
    {...page("hidden"), metadata: node("hidden", "work")},
    {...page("z"), active: true, metadata: node("z")},
  ]);
  const duplicate = id => h.request("tab.duplicate", {windowId, tabIds: [id]});
  assert.equal((await duplicate("pin")).ok, true);
  assert.equal((await duplicate("pin2")).ok, true);
  assert.equal((await duplicate("work")).ok, true);
  assert.deepEqual(stripTitles(h, windowId), [
    "pin",
    "pin2",
    "under pin",
    "pin2",
    "pin",
    "work",
    "hidden",
    "work",
    "z",
  ]);
  const native = h.firefox.windowTabs(windowId);
  assert.deepEqual(
    native.map(tab => tab.pinned),
    [true, true, ...Array(7).fill(false)],
  );
  assert.equal(native[7].cookieStoreId, "firefox-container-1");
  assert.equal(native[5].metadata.folded, true, "the source stays folded");
  assert.equal(native[7].metadata.folded, false);
});

test("tab.duplicate keeps the copy in the source's tab group and never splits another group (#102)", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow([
    {...page("root"), active: true, metadata: node("root")},
    {...page("g1"), metadata: node("g1")},
    {...page("g2"), metadata: node("g2", "g1")},
    {...page("g3"), metadata: node("g3")},
    {...page("end"), metadata: node("end", "root")},
    {...page("z"), metadata: node("z")},
  ]);
  const groupId = await h.firefox.browser.tabs.group({tabIds: tabIds.slice(1, 4), createProperties: {windowId}});
  const strip = () => h.firefox.windowTabs(windowId).map(tab => tab.title + (tab.groupId === groupId ? ":G" : ""));
  const duplicate = id => h.request("tab.duplicate", {windowId, tabIds: [id]});
  await duplicate("g1");
  assert.deepEqual(strip(), ["root", "g1:G", "g2:G", "g1:G", "g3:G", "end", "z"]);
  await duplicate("g3");
  assert.deepEqual(strip(), ["root", "g1:G", "g2:G", "g1:G", "g3:G", "g3:G", "end", "z"]);
  await duplicate("root");
  assert.deepEqual(strip(), ["root", "g1:G", "g2:G", "g1:G", "g3:G", "g3:G", "end", "root", "z"]);
  await h.request("tab.close", {windowId, tabIds: ["end"]});
  await duplicate("root");
  assert.deepEqual(strip(), ["root", "root", "g1:G", "g2:G", "g1:G", "g3:G", "g3:G", "root", "z"]);
});

test("closing a parent promotes its children to the nearest surviving ancestor", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("root"), active: true, metadata: node("root")},
    {...page("mid"), metadata: node("mid", "root")},
    {...page("leaf"), metadata: node("leaf", "mid")},
    {...page("leaf2"), metadata: node("leaf2", "mid")},
  ]);
  assert.deepEqual((await h.request("tab.close", {windowId, tabIds: ["mid"]})).result, {closed: 1});
  assert.deepEqual(links(await tree(h, windowId)), [
    ["root", null],
    ["leaf", "root"],
    ["leaf2", "root"],
  ]);
  assert.equal(h.firefox.storage["branchUndo.v1"], undefined, "closing a single tab offers no branch undo");
});

// root
// └─ mid
//    ├─ leaf
//    └─ leaf2
function midWindow(h) {
  return h.firefox.openWindow([
    {...page("root"), active: true, metadata: node("root")},
    {...page("mid"), metadata: node("mid", "root")},
    {...page("leaf"), metadata: node("leaf", "mid")},
    {...page("leaf2"), metadata: node("leaf2", "mid")},
  ]);
}
const midLinks = [
  ["root", null],
  ["mid", "root"],
  ["leaf", "mid"],
  ["leaf2", "mid"],
];
const reopenLatest = async (h, windowId) => {
  const reply = await h.request("tab.closed.restore", {windowId, latest: true});
  assert.equal(reply.ok, true, reply.error);
  await h.idle();
};

test("closing a parent from Firefox's tab strip attaches its children to the grandparent until it reopens (#103)", async () => {
  const h = setup();
  const {windowId, tabIds} = midWindow(h);
  await tree(h, windowId);
  await h.firefox.browser.tabs.remove(tabIds[1]);
  await h.idle();
  assert.deepEqual(links(await tree(h, windowId)), [
    ["root", null],
    ["leaf", "root"],
    ["leaf2", "root"],
  ]);
  await reopenLatest(h, windowId);
  assert.deepEqual(links(await tree(h, windowId)), midLinks);
});

test("a parent closed with Close tab gets its children back when it reopens (#103)", async () => {
  const h = setup();
  const {windowId} = midWindow(h);
  assert.deepEqual((await h.request("tab.close", {windowId, tabIds: ["mid"]})).result, {closed: 1});
  await reopenLatest(h, windowId);
  assert.deepEqual(links(await tree(h, windowId)), midLinks);
});

test("children of parents closed one after another move up to the nearest open ancestor (#103)", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow([
    {...page("p"), active: true, metadata: node("p")},
    {...page("c"), metadata: node("c", "p")},
    {...page("g"), metadata: node("g", "c")},
    {...page("h"), metadata: node("h", "g")},
  ]);
  await tree(h, windowId);
  await h.firefox.browser.tabs.remove(tabIds[1]);
  await h.firefox.browser.tabs.remove(tabIds[2]);
  await h.idle();
  assert.deepEqual(links(await tree(h, windowId)), [
    ["p", null],
    ["h", "p"],
  ]);
  await reopenLatest(h, windowId);
  assert.deepEqual(Object.fromEntries(links(await tree(h, windowId))), {p: null, g: "p", h: "g"});
  await reopenLatest(h, windowId);
  assert.deepEqual(Object.fromEntries(links(await tree(h, windowId))), {p: null, c: "p", g: "c", h: "g"});
});

test("children stay under the grandparent and rejoin their reopened parent after the background restarts (#103)", async () => {
  const h = setup();
  const {windowId, tabIds} = midWindow(h);
  await tree(h, windowId);
  await h.firefox.browser.tabs.remove(tabIds[1]);
  await h.idle();
  const restarted = loadBackground(h.firefox);
  await restarted.idle();
  assert.deepEqual(links(await tree(restarted, windowId)), [
    ["root", null],
    ["leaf", "root"],
    ["leaf2", "root"],
  ]);
  await reopenLatest(restarted, windowId);
  assert.deepEqual(links(await tree(restarted, windowId)), midLinks);
});

test("the closed parents Context Tree remembers are capped, except those an open tab still leads to (#103)", async () => {
  const h = setup();
  const {windowId, tabIds} = midWindow(h);
  const others = h.firefox.openWindow(
    Array.from({length: 205}, (_, i) => ({...page(`o${i}`), metadata: node(`o${i}`)})),
  );
  await tree(h, windowId);
  await tree(h, others.windowId);
  await h.firefox.browser.tabs.remove(tabIds[1]);
  for (const tabId of others.tabIds.slice(0, -1)) await h.firefox.browser.tabs.remove(tabId);
  await h.idle();
  const remembered = new Map(h.firefox.storage["closedTabParents.v1"]);
  assert.equal(remembered.size, 201);
  assert.equal(remembered.get("mid"), "root");
  assert.equal(remembered.has("o0"), false);
  assert.deepEqual(links(await tree(h, windowId)), [
    ["root", null],
    ["leaf", "root"],
    ["leaf2", "root"],
  ]);
});

test("a child moved while its parent is closed stays where it was moved when the parent reopens (#103)", async () => {
  const h = setup();
  const {windowId} = midWindow(h);
  await h.request("tab.close", {windowId, tabIds: ["mid"]});
  assert.equal((await h.request("tab.reparent", {windowId, tabId: "leaf", parentId: null})).ok, true);
  assert.equal((await h.request("tab.reparent", {windowId, tabId: "leaf2", parentId: "root"})).ok, true);
  await reopenLatest(h, windowId);
  assert.deepEqual(Object.fromEntries(links(await tree(h, windowId))), {
    root: null,
    mid: "root",
    leaf: null,
    leaf2: "root",
  });
});

test("children reordered while their parent is closed go back under it in the new order (#135)", async () => {
  const h = setup();
  const {windowId, tabIds} = midWindow(h);
  await tree(h, windowId);
  await h.firefox.browser.tabs.remove(tabIds[1]);
  await h.idle();
  const place = async params => {
    const reply = await h.request("tab.place", {windowId, ...params});
    assert.equal(reply.ok, true, reply.error);
  };
  await place({tabId: "leaf2", targetId: "leaf", position: "before"});
  assert.deepEqual(links(await tree(h, windowId)), [
    ["root", null],
    ["leaf2", "root"],
    ["leaf", "root"],
  ]);
  await reopenLatest(h, windowId);
  assert.deepEqual(links(await tree(h, windowId)), [
    ["root", null],
    ["mid", "root"],
    ["leaf2", "mid"],
    ["leaf", "mid"],
  ]);
});

test("a child placed next to a tab of another parent while its parent is closed stays there when the parent reopens (#135)", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow([
    {...page("root"), active: true, metadata: node("root")},
    {...page("mid"), metadata: node("mid", "root")},
    {...page("leaf"), metadata: node("leaf", "mid")},
    {...page("leaf2"), metadata: node("leaf2", "mid")},
    {...page("leaf3"), metadata: node("leaf3", "mid")},
    {...page("other"), metadata: node("other", "root")},
  ]);
  await tree(h, windowId);
  await h.firefox.browser.tabs.remove(tabIds[1]);
  await h.idle();
  const place = async params => {
    const reply = await h.request("tab.place", {windowId, ...params});
    assert.equal(reply.ok, true, reply.error);
  };
  await place({tabId: "leaf2", targetId: "other", position: "after"});
  await place({tabId: "leaf3", targetId: "root", position: "after"});
  await place({tabId: "leaf", targetId: "other", position: "inside"});
  await reopenLatest(h, windowId);
  assert.deepEqual(Object.fromEntries(links(await tree(h, windowId))), {
    root: null,
    mid: "root",
    other: "root",
    leaf: "other",
    leaf2: "root",
    leaf3: null,
  });
});

test("a reopened parent takes its children along in Firefox's tab strip, past a tab opened while it was closed (#136)", async () => {
  const h = setup();
  const {windowId, tabIds} = midWindow(h);
  await tree(h, windowId);
  await h.firefox.browser.tabs.remove(tabIds[1]);
  await h.idle();
  const opened = await h.request("tab.open", {windowId, url: "https://example.com/below", afterId: "leaf"});
  assert.equal(opened.ok, true, opened.error);
  const below = opened.result.id;
  assert.deepEqual(links(await tree(h, windowId)), [
    ["root", null],
    ["leaf", "root"],
    [below, "root"],
    ["leaf2", "root"],
  ]);
  await reopenLatest(h, windowId);
  assert.deepEqual(links(await tree(h, windowId)), [...midLinks, [below, "root"]]);
});

test("a reopened parent and its children go to the parent's place in the tree after another branch moved above it (#136)", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow([
    {...page("root"), active: true, metadata: node("root")},
    {...page("mid"), metadata: node("mid", "root")},
    {...page("leaf"), metadata: node("leaf", "mid")},
    {...page("leaf2"), metadata: node("leaf2", "mid")},
    {...page("b"), metadata: node("b")},
    {...page("b1"), metadata: node("b1", "b")},
  ]);
  await tree(h, windowId);
  await h.firefox.browser.tabs.remove(tabIds[1]);
  await h.idle();
  const placed = await h.request("tab.place", {windowId, tabId: "b", targetId: "root", position: "before"});
  assert.equal(placed.ok, true, placed.error);
  await reopenLatest(h, windowId);
  assert.deepEqual(links(await tree(h, windowId)), [
    ["b", null],
    ["b1", "b"],
    ["root", null],
    ["mid", "root"],
    ["leaf", "mid"],
    ["leaf2", "mid"],
  ]);
});

for (const [variant, active, restoreTabsLazily] of [
  ["loaded parent", "kilo", true],
  ["discarded parent", "child", true],
  ["every tab loaded", "kilo", false],
]) {
  test(`a parent reopened with its window is handled at the reopen, so a later unrelated change moves nothing (${variant}, #146)`, async () => {
    const h = setup({restoreTabsLazily});
    const other = h.firefox.openWindow([
      {...page("other"), active: true, metadata: node("other")},
      {...page("o1"), metadata: node("o1", "other")},
      {...page("o11"), metadata: node("o11", "o1")},
    ]);
    const {windowId} = h.firefox.openWindow([
      {...page("kilo"), active: active === "kilo", metadata: node("kilo")},
      {...page("child"), active: active === "child", metadata: node("child", "kilo")},
      {...page("child2"), metadata: node("child2", "kilo")},
    ]);
    await tree(h, windowId);
    const closed = await h.request("tab.close", {windowId, tabIds: ["kilo"], includeDescendants: true});
    assert.equal(closed.ok, true, closed.error);
    assert.equal(h.firefox.windows.has(windowId), false);
    assert.equal(
      (await h.request("tab.close", {windowId: other.windowId, tabIds: ["o1"], includeDescendants: true})).ok,
      true,
    );
    assert.equal((await h.request("branch.undo")).ok, true);
    await h.idle();
    assert.equal(h.firefox.storage["branchUndo.v1"], undefined, "no undo record is pending");
    assert.ok(new Map(h.firefox.storage["closedTabParents.v1"]).has("kilo"));

    const {window: reopened} = await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
    await h.idle();
    assert.equal(new Map(h.firefox.storage["closedTabParents.v1"]).has("kilo"), false, "handled at the reopen");
    const zulu = await h.firefox.browser.tabs.create({
      windowId: reopened.id,
      index: 1,
      url: "https://example.com/zulu",
    });
    h.firefox.events.tabs.onCreated.fire(zulu);
    await h.idle();
    const zuluId = (await tree(h, reopened.id)).find(row => row.tabId === zulu.id).id;
    const strip = stripOrder(h, reopened.id);
    assert.deepEqual(strip, ["kilo", zuluId, "child", "child2"]);

    const extra = await h.firefox.browser.tabs.create({windowId: other.windowId, url: "https://example.com/extra"});
    h.firefox.events.tabs.onCreated.fire(extra);
    await h.idle();
    await h.firefox.browser.tabs.remove(extra.id);
    h.firefox.events.sessions.onChanged.fire();
    await h.idle();
    assert.deepEqual(stripOrder(h, reopened.id), strip, "an unrelated close in another window moves nothing");
  });
}

// Close branch remembers every tab it closes, so in Firefox the reopened window's loaded tab is remembered too, and
// the check of loaded tabs handles the window. This seeds a remembered parent that comes back discarded next to a
// loaded tab that isn't remembered, so only the check of discarded tabs can handle it.
test("a remembered parent that comes back discarded next to a loaded tab that isn't remembered is handled at the reopen (#146)", async () => {
  const h = setup({storage: {"closedTabParents.v1": [["kilo", null]]}});
  h.firefox.openWindow([{...page("other"), active: true, metadata: node("other")}]);
  const {windowId, tabIds} = h.firefox.openWindow([
    {...page("loose"), active: true, metadata: node("loose")},
    {...page("kilo"), metadata: node("kilo")},
    {...page("child"), metadata: node("child", "kilo")},
  ]);
  await h.firefox.browser.tabs.remove(tabIds);
  await h.idle();
  assert.equal(h.firefox.windows.has(windowId), false);
  const {window: reopened} = await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  assert.deepEqual(
    reopened.tabs.map(tab => tab.discarded),
    [false, true, true],
  );
  await h.idle();
  assert.equal(new Map(h.firefox.storage["closedTabParents.v1"]).has("kilo"), false, "handled at the reopen");
});

test("reopening a closed branch tab by tab puts every tab back in the branch", async () => {
  const h = setup();
  const {windowId} = branchWindow(h);
  assert.deepEqual((await h.request("tab.close", {windowId, tabIds: ["a"], includeDescendants: true})).result, {
    closed: 4,
  });
  const reopen = async () => {
    const reply = await h.request("tab.closed.restore", {windowId, latest: true});
    assert.equal(reply.ok, true, reply.error);
    return links(await tree(h, windowId));
  };
  // Firefox reopens the last closed tab first, so children come back before their parents.
  assert.deepEqual(await reopen(), [
    ["d", null],
    ["z", null],
  ]);
  assert.deepEqual(await reopen(), [
    ["c", null],
    ["d", null],
    ["z", null],
  ]);
  assert.deepEqual(await reopen(), [
    ["b", null],
    ["c", "b"],
    ["d", null],
    ["z", null],
  ]);
  assert.deepEqual(await reopen(), branchLinks);
  assert.deepEqual(stripOrder(h, windowId), ["a", "b", "c", "d", "z"]);
});

test("tabs of a closed branch reopened in any order go back to their places in the branch", async () => {
  const h = setup();
  const {windowId} = branchWindow(h);
  await h.request("tab.close", {windowId, tabIds: ["a"], includeDescendants: true});
  const order = ["c", "a", "d", "b"];
  for (const entry of h.firefox.recentlyClosed) {
    entry.lastModified -= order.indexOf(entry.tab.url.split("/").at(-1));
  }
  const reopened = [];
  for (let i = 0; i < 4; i++) {
    const known = new Set(h.firefox.tabs.keys());
    assert.equal((await h.request("tab.closed.restore", {windowId, latest: true})).ok, true);
    const created = [...h.firefox.tabs.values()].find(item => !known.has(item.id));
    await h.idle();
    reopened.push(created.metadata.id);
    assert.deepEqual(
      stripOrder(h, windowId),
      ["a", "b", "c", "d", "z"].filter(id => id === "z" || reopened.includes(id)),
      `after reopening ${reopened}`,
    );
  }
  assert.deepEqual(reopened, order);
  const rows = await tree(h, windowId);
  assert.deepEqual(links(rows), branchLinks);
  assert.deepEqual(stripOrder(h, windowId), displayOrder(rows));
});

// Reopens closed tabs with Context Tree's Reopen closed tab ("tree") or the first tab of Firefox's own list ("firefox").
async function reopenWith(h, windowId, commands) {
  for (const command of commands) {
    if (command === "tree") {
      assert.equal((await h.request("tab.closed.restore", {windowId, latest: true})).ok, true);
    } else {
      await h.firefox.browser.sessions.restore(h.firefox.recentlyClosed.find(entry => entry.tab).tab.sessionId);
    }
    await h.idle();
  }
}

test("of tabs that closed in the same millisecond, the one that closed last reopens first (#238)", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow(
    ["a", "b", "c", "d", "z"].map(id => ({...page(id), active: id === "z", metadata: node(id)})),
  );
  // Firefox itself closes them, so Context Tree has no record of the close.
  await h.firefox.browser.tabs.remove(tabIds.slice(1, 4));
  await reopenWith(h, windowId, ["tree"]);
  assert.deepEqual(stripOrder(h, windowId), ["a", "d", "z"]);
  await reopenWith(h, windowId, ["tree", "tree"]);
  assert.deepEqual(stripOrder(h, windowId), ["a", "b", "c", "d", "z"]);
});

for (const [how, move] of [
  [
    "is dragged to the top in Firefox",
    (h, windowId, tabIds) => h.firefox.browser.tabs.move(tabIds[3], {windowId, index: 0}),
  ],
  ["is pinned in Firefox", (h, _windowId, tabIds) => h.firefox.browser.tabs.update(tabIds[3], {pinned: true})],
  [
    "is dropped at the top in the sidebar",
    (h, windowId) => h.request("tab.place", {windowId, tabId: "d", targetId: "a", position: "before"}),
  ],
]) {
  test(`a reopened tab keeps its place when the tab before it ${how} (#260)`, async () => {
    for (const isRead of [true, false]) {
      const h = setup();
      const {windowId, tabIds} = h.firefox.openWindow(
        ["a", "b", "c", "d", "x", "e", "f"].map(id => ({...page(id), active: id === "f", metadata: node(id)})),
      );
      await tree(h, windowId);
      await h.firefox.browser.tabs.remove(tabIds[4]);
      await h.idle();
      await move(h, windowId, tabIds);
      if (isRead) await tree(h, windowId);
      await h.idle();
      await reopenWith(h, windowId, ["firefox"]);
      assert.deepEqual(stripOrder(h, windowId), ["d", "a", "b", "c", "x", "e", "f"]);
    }
  });
}

test("a reopened tab goes back among the tabs that moved around it together (#260)", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow(
    ["a", "b", "c", "x", "d", "e", "z"].map(id => ({...page(id), active: id === "z", metadata: node(id)})),
  );
  await tree(h, windowId);
  await h.firefox.browser.tabs.remove(tabIds[3]);
  await h.idle();
  for (const index of [0, 1, 2, 4, 5]) await h.firefox.browser.tabs.move(tabIds[index], {windowId, index: -1});
  await h.idle();
  await reopenWith(h, windowId, ["firefox"]);
  assert.deepEqual(stripOrder(h, windowId), ["z", "a", "b", "c", "x", "d", "e"]);
});

test("closed tabs keep their places when Firefox reopens another one at a wrong place (#260)", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow(
    ["a", "b", "c", "d", "e", "z"].map(id => ({...page(id), active: id === "z", metadata: node(id)})),
  );
  await tree(h, windowId);
  await h.firefox.browser.tabs.remove([tabIds[1], tabIds[2], tabIds[4]]);
  await h.idle();
  for (const [id, index] of [
    ["b", 1],
    ["c", 3],
    ["e", 1],
  ]) {
    const {tab: closed} = h.firefox.recentlyClosed.find(entry => entry.tab.url === page(id).url);
    closed.index = index;
    await h.firefox.browser.sessions.restore(closed.sessionId);
    await h.idle();
    const shown = stripOrder(h, windowId);
    assert.deepEqual(
      shown,
      ["a", "b", "c", "d", "e", "z"].filter(name => shown.includes(name)),
    );
  }
});

test("a reopened tab keeps its place when the tabs on both sides of it changed places (#260)", async () => {
  for (const [from, to, expected] of [
    [3, 1, ["a", "d", "b", "x", "e"]],
    [1, 2, ["a", "x", "d", "b", "e"]],
  ]) {
    const h = setup();
    const {windowId, tabIds} = h.firefox.openWindow(
      ["a", "b", "x", "d", "e"].map(id => ({...page(id), active: id === "e", metadata: node(id)})),
    );
    await tree(h, windowId);
    await h.firefox.browser.tabs.remove(tabIds[2]);
    await h.idle();
    // The user moves it after the animation, so the index counts the open tabs.
    h.firefox.finishClosing();
    await h.firefox.browser.tabs.move(tabIds[from], {windowId, index: to});
    await h.idle();
    await reopenWith(h, windowId, ["firefox"]);
    assert.deepEqual(stripOrder(h, windowId), expected);
  }
});

test("a tab keeps its ID when the window is read before Firefox reports a new one with the same ID before it", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow(
    ["a", "b"].map(id => ({...page(id), active: id === "a", metadata: node(id)})),
  );
  await tree(h, windowId);
  const created = await h.firefox.browser.tabs.create({windowId, url: page("b").url, index: 0, active: false});
  await h.firefox.browser.sessions.setTabValue(created.id, "node", node("b"));
  const rows = await tree(h, windowId);
  assert.equal(rows.find(row => row.id === "b").tabId, tabIds[1]);
  assert.equal(new Set(rows.map(row => row.id)).size, 3);
});

test("many moves do not make Context Tree ask for the window's tabs each time (#260)", async () => {
  const h = setup();
  const names = [...Array(40).keys()].map(index => `t${index}`);
  const {windowId, tabIds} = h.firefox.openWindow(
    names.map(id => ({...page(id), active: id === "t0", metadata: node(id)})),
  );
  await tree(h, windowId);
  const {query} = h.firefox.browser.tabs;
  let asked = 0;
  h.firefox.browser.tabs.query = (...args) => {
    asked++;
    return query(...args);
  };
  for (const id of tabIds.slice(1, 31)) {
    await h.firefox.browser.tabs.move(id, {windowId, index: -1});
    await h.idle();
  }
  assert.ok(asked < 10, `asked ${asked} times`);
  // The places are still right.
  const before = stripOrder(h, windowId);
  await h.firefox.browser.tabs.remove([tabIds[4], tabIds[5], tabIds[6]]);
  await h.idle();
  const oldest = h.firefox.recentlyClosed.find(({tab}) => tab.title === "t4" || tab.url.endsWith("/t4"));
  await h.firefox.browser.sessions.restore(oldest.tab.sessionId);
  await h.idle();
  await reopenWith(h, windowId, ["tree", "tree"]);
  assert.deepEqual(stripOrder(h, windowId), before);
});

for (const [how, close] of [
  ["together", async (firefox, ids) => firefox.browser.tabs.remove(ids)],
  [
    "one by one",
    async (firefox, ids) => {
      for (const id of ids) {
        await firefox.browser.tabs.remove(id);
        firefox.clock.advance(1000);
      }
    },
  ],
]) {
  for (const commands of [
    ["oldest", "tree", "tree"],
    ["oldest", "oldest", "tree"],
    ["tree", "oldest", "tree"],
    ["tree", "tree", "tree"],
  ]) {
    test(`tabs closed ${how} in Firefox go back to their places when reopened with ${commands.join(", ")} (#260)`, async () => {
      for (const order of [
        [1, 2, 4],
        [4, 2, 1],
        [2, 4, 1],
      ]) {
        const h = setup();
        const {windowId, tabIds} = h.firefox.openWindow(
          ["a", "b", "c", "d", "e", "z"].map(id => ({...page(id), active: id === "z", metadata: node(id)})),
        );
        await tree(h, windowId);
        // The user has moved a tab since anything read the window's tabs.
        await h.firefox.browser.tabs.move(tabIds[3], {windowId, index: 0});
        await h.idle();
        await close(
          h.firefox,
          order.map(index => tabIds[index]),
        );
        await h.idle();
        assert.deepEqual(stripOrder(h, windowId), ["d", "a", "z"]);
        for (const command of commands) {
          if (command === "tree") await reopenWith(h, windowId, ["tree"]);
          else {
            const [oldest] = h.firefox.recentlyClosed.map(entry => entry.tab).sort((x, y) => x.sessionId - y.sessionId);
            await h.firefox.browser.sessions.restore(oldest.sessionId);
            await h.idle();
          }
          const shown = stripOrder(h, windowId);
          assert.deepEqual(
            shown,
            ["d", "a", "b", "c", "e", "z"].filter(id => shown.includes(id)),
            `${order}`,
          );
        }
        assert.equal(stripOrder(h, windowId).length, 6);
      }
    });
  }
}

for (const commands of [
  ["tree", "tree", "tree"],
  ["firefox", "tree", "tree"],
  ["tree", "firefox", "firefox"],
  ["firefox", "tree", "firefox"],
  ["firefox", "firefox", "firefox"],
]) {
  test(`a closed selection goes back to its places when reopened with ${commands.join(", ")} (#238)`, async () => {
    const h = setup();
    const {windowId} = h.firefox.openWindow(
      ["a", "b", "c", "d", "e", "f", "z"].map(id => ({...page(id), active: id === "z", metadata: node(id)})),
    );
    await h.request("tab.close", {windowId, tabIds: ["b", "c", "d"]});
    h.firefox.clock.advance(1000);
    await h.request("tab.close", {windowId, tabIds: ["e", "f"]});
    await reopenWith(h, windowId, ["firefox", "tree"]);
    assert.deepEqual(stripOrder(h, windowId), ["a", "e", "f", "z"]);
    await reopenWith(h, windowId, commands);
    assert.deepEqual(stripOrder(h, windowId), ["a", "b", "c", "d", "e", "f", "z"]);
  });
}

for (const branch of [false, true]) {
  const kind = branch ? "branch" : "selection";
  test(`a tab of a closed ${kind} that was open in another window stays where the user puts it (#238)`, async () => {
    const h = setup();
    const {windowId} = h.firefox.openWindow(
      ["a", "b", "c", "d", "z"].map(id => ({
        ...page(id),
        active: id === "z",
        metadata: node(id, branch && id === "c" ? "b" : null),
      })),
    );
    const other = h.firefox.openWindow([{...page("other"), active: true, metadata: node("other")}]);
    await h.request("tab.close", {windowId, tabIds: branch ? ["b"] : ["b", "c"], includeDescendants: branch});
    // Firefox's History menu in the other window reopens a tab there.
    const {tab: closed} = h.firefox.recentlyClosed[0];
    closed.windowId = other.windowId;
    const {tab: reopened} = await h.firefox.browser.sessions.restore(closed.sessionId);
    await h.idle();
    await h.firefox.browser.tabs.move(reopened.id, {windowId, index: -1});
    await h.idle();
    const placed = stripOrder(h, windowId);
    assert.deepEqual(placed, ["a", "d", "z", "b"]);
    const tab = await h.firefox.browser.tabs.create({windowId, url: "https://example.com/new"});
    h.firefox.events.tabs.onCreated.fire(tab);
    await h.idle();
    assert.deepEqual(stripOrder(h, windowId).slice(0, 4), placed);
    await reopenWith(h, windowId, ["tree"]);
    assert.deepEqual(
      stripOrder(h, windowId).filter(id => id === "b" || id === "z"),
      ["z", "b"],
    );
  });
}

test("a reopened tab of a closed selection that the user moved stays where it is (#238)", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow(
    ["a", "b", "c", "z"].map(id => ({...page(id), active: id === "z", metadata: node(id)})),
  );
  await h.request("tab.close", {windowId, tabIds: ["b", "c"]});
  await reopenWith(h, windowId, ["tree"]);
  await h.request("tab.place", {windowId, tabId: "c", targetId: "z", position: "after"});
  await reopenWith(h, windowId, ["tree"]);
  assert.equal(stripOrder(h, windowId).at(-1), "c");
});

test("a reopened tab whose parent is still closed keeps its parent through notes and folding", async () => {
  const h = setup();
  const {windowId} = branchWindow(h);
  await h.request("tab.close", {windowId, tabIds: ["a"], includeDescendants: true});
  await h.request("tab.closed.restore", {windowId, latest: true});
  assert.equal((await h.request("tab.note.set", {windowId, tabId: "d", note: "Compare"})).ok, true);
  assert.equal((await h.request("tab.fold", {windowId, tabId: "d", folded: true})).ok, true);
  for (let i = 0; i < 3; i++) await h.request("tab.closed.restore", {windowId, latest: true});
  const rows = await tree(h, windowId);
  assert.deepEqual(links(rows), branchLinks);
  assert.deepEqual([rows[3].note, rows[3].folded], ["Compare", true]);
});

test("a tab placed elsewhere while its parent is closed stays there when the parent reopens", async () => {
  const h = setup();
  const {windowId} = branchWindow(h);
  await h.request("tab.close", {windowId, tabIds: ["a"], includeDescendants: true});
  await h.request("tab.closed.restore", {windowId, latest: true});
  assert.equal((await h.request("tab.place", {windowId, tabId: "d", targetId: "z", position: "inside"})).ok, true);
  await h.request("tab.closed.restore", {windowId, latest: true});
  assert.equal((await h.request("tab.place", {windowId, tabId: "c", targetId: "z", position: "after"})).ok, true);
  for (let i = 0; i < 2; i++) await h.request("tab.closed.restore", {windowId, latest: true});
  assert.deepEqual(Object.fromEntries(links(await tree(h, windowId))), {a: null, b: "a", c: null, d: "z", z: null});
  const strip = stripOrder(h, windowId);
  assert.equal(strip.indexOf("d"), strip.indexOf("z") + 1, "a reopened tab moves to its place only once");
});

test("closing a folded parent closes its hidden descendants only when requested", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("keep"), active: true, metadata: node("keep")},
    {...page("folded"), metadata: node("folded", null, {folded: true})},
    {...page("hidden"), metadata: node("hidden", "folded")},
  ]);
  assert.deepEqual((await h.request("tab.close", {windowId, tabIds: ["folded"], includeFoldedBranches: true})).result, {
    closed: 2,
  });
  assert.deepEqual(links(await tree(h, windowId)), [["keep", null]]);
});

test("tab.unload discards background tabs and reports the active tab as skipped", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    {...page("a"), active: true, metadata: node("a")},
    {...page("b"), metadata: node("b")},
    {...page("c"), discarded: true, metadata: node("c")},
  ]);
  assert.deepEqual((await h.request("tab.unload", {windowId, tabIds: ["a", "b", "c"]})).result, {
    unloaded: 1,
    skipped: 2,
  });
  assert.deepEqual((await h.request("tab.unload", {windowId, tabIds: ["a"]})).result, {unloaded: 0, skipped: 1});
});

test("activating a tab records last use only in the focused window", async () => {
  const h = setup();
  const focused = h.firefox.openWindow([{...page("a"), metadata: node("a")}], {focused: true});
  const background = h.firefox.openWindow([{...page("b"), metadata: node("b")}]);
  h.firefox.clock.advance(1000);
  h.firefox.events.tabs.onActivated.fire({windowId: focused.windowId, tabId: focused.tabIds[0]});
  h.firefox.events.tabs.onActivated.fire({windowId: background.windowId, tabId: background.tabIds[0]});
  h.firefox.events.tabs.onActivated.fire({windowId: -1, tabId: 0});
  await h.idle();
  assert.equal(h.firefox.tabs.get(focused.tabIds[0]).metadata.lastUsedAt, h.firefox.clock.now());
  assert.equal(h.firefox.tabs.get(background.tabIds[0]).metadata.lastUsedAt, null);
});

test("switching tabs also records when the previous tab was last viewed", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow(
    [
      {...page("a"), active: true, metadata: node("a", null, {lastUsedAt: 1})},
      {...page("b"), metadata: node("b", null, {lastUsedAt: 2})},
    ],
    {focused: true},
  );
  h.firefox.clock.advance(60000);
  h.firefox.events.tabs.onActivated.fire({windowId, tabId: tabIds[1], previousTabId: tabIds[0]});
  await h.idle();
  const now = h.firefox.clock.now();
  assert.equal(h.firefox.tabs.get(tabIds[0]).metadata.lastUsedAt, now - 1, "right before the other one");
  assert.equal(h.firefox.tabs.get(tabIds[1]).metadata.lastUsedAt, now);
});

test("a tab's last viewed time survives parking and reopening its context", async () => {
  const h = setup({
    contexts: {
      work: {
        id: "work",
        name: "Work",
        tabs: [tab("a", null, {active: true, lastUsedAt: 100}), tab("b", null, {lastUsedAt: 200})],
      },
    },
  });
  const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
  await h.idle();
  const before = await tree(h, windowId);
  assert.deepEqual(
    before.map(row => [row.id, row.lastUsedAt]),
    [
      ["a", 100],
      ["b", 200],
    ],
  );
  await h.firefox.browser.windows.update(windowId, {focused: true});
  h.firefox.clock.advance(5000);
  const viewedAt = h.firefox.clock.now();
  const nativeB = h.firefox.windowTabs(windowId)[1].id;
  h.firefox.events.tabs.onActivated.fire({windowId, tabId: nativeB});
  await h.idle();
  assert.equal((await tree(h, windowId)).find(row => row.id === "b").lastUsedAt, viewedAt);

  assert.equal((await h.request("context.park", {windowId})).ok, true);
  assert.deepEqual(
    h.firefox.storage["contexts.v1"].work.tabs.map(row => [row.id, row.lastUsedAt]),
    [
      ["a", 100],
      ["b", viewedAt],
    ],
  );
  const reopened = (await h.request("context.open", {contextId: "work"})).result.windowId;
  await h.idle();
  assert.deepEqual(
    (await tree(h, reopened)).map(row => [row.id, row.lastUsedAt]),
    [
      ["a", 100],
      ["b", viewedAt],
    ],
  );
});

// Creates a tab as an extension does, and tells the background about it.
async function createUnloaded(h, windowId, id, extra = {}) {
  const created = await h.firefox.browser.tabs.create({windowId, ...page(id), discarded: true, ...extra});
  h.firefox.events.tabs.onCreated.fire(created);
  return created.id;
}

test("a tab created unloaded gets its opening time then, and no last viewed time until it is viewed (#90)", async () => {
  for (const readFirst of [false, true]) {
    const h = setup();
    const {windowId, tabIds} = h.firefox.openWindow([{...page("a"), active: true, metadata: node("a")}], {
      focused: true,
    });
    const openedAt = h.firefox.clock.now();
    const id = await createUnloaded(h, windowId, "lazy", {openerTabId: tabIds[0]});
    const row = async () => (await tree(h, windowId)).find(item => item.tabId === id);
    h.firefox.clock.advance(5000);
    // The sidebar can read the window before or after the background stores the time.
    if (readFirst) assert.equal((await row()).openedAt, openedAt);
    await h.idle();
    h.firefox.clock.advance(DAY_MS);
    assert.equal(h.firefox.tabs.get(id).metadata.openedAt, openedAt);
    assert.equal((await row()).openedAt, openedAt);
    assert.equal((await row()).lastUsedAt, null);
    assert.equal((await row()).parentId, "a");
    const inPalette = (await h.request("palette.tabs", {windowId})).result.find(item => item.title === "lazy");
    assert.deepEqual([inPalette.openedAt, inPalette.lastUsedAt], [openedAt, null]);
    const overview = (await h.request("tab.overview")).result.find(item => item.title === "lazy");
    assert.equal(overview.openedAt, openedAt);

    await h.firefox.browser.tabs.update(id, {active: true});
    h.firefox.events.tabs.onActivated.fire({windowId, tabId: id, previousTabId: tabIds[0]});
    await h.idle();
    assert.deepEqual([(await row()).openedAt, (await row()).lastUsedAt], [openedAt, h.firefox.clock.now()]);
  }
});

test("unloaded tabs of a reopened window keep their times, and stay without one when it is unknown (#90)", async () => {
  const h = setup();
  const {windowId, tabIds} = h.firefox.openWindow([
    {...page("a"), active: true, metadata: node("a", null, {openedAt: 100, lastUsedAt: 200})},
    {...page("b"), metadata: node("b", null, {openedAt: 300, lastUsedAt: 400})},
    {...page("legacy"), metadata: node("legacy")},
    // A tab from before Context Tree was installed, which nothing has read since.
    page("unread"),
  ]);
  h.firefox.openWindow([{...page("other"), active: true, metadata: node("other")}]);
  const viewed = h.firefox.clock.now();
  h.firefox.clock.advance(DAY_MS);
  await h.firefox.browser.tabs.remove(tabIds);
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await h.idle();
  const reopened = [...h.firefox.windows.keys()].at(-1);
  assert.deepEqual(
    h.firefox.windowTabs(reopened).map(item => item.discarded),
    [false, true, true, true],
  );
  assert.deepEqual(
    (await tree(h, reopened)).map(row => [row.title, row.openedAt, row.lastUsedAt]),
    [
      ["a", 100, 200],
      ["b", 300, 400],
      ["legacy", null, null],
      ["unread", null, viewed],
    ],
  );
});

test("focusing a named window records context use for the context picker", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: [tab("w")]}}, live: ["work"]});
  const [windowId] = h.firefox.windows.keys();
  h.firefox.events.windows.onFocusChanged.fire(windowId);
  await h.idle();
  assert.deepEqual(h.firefox.storage["contextUsage.v1"], {work: h.firefox.clock.now()});
  const listed = (await h.request("context.list")).result;
  assert.deepEqual(
    listed.map(c => [c.id, c.tabs, c.windowId, c.lastUsedAt]),
    [["work", 1, windowId, h.firefox.clock.now()]],
  );
});

test("context list counts an open context's tabs in its window and a parked context's saved tabs (#144)", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]},
      trip: {id: "trip", name: "Trip", tabs: [tab("t1", null, {active: true}), tab("t2")]},
    },
    live: ["work"],
  });
  const [windowId] = h.firefox.windows.keys();
  await h.request("tab.open", {windowId, url: "https://example.com/two", active: false});
  await h.request("tab.open", {windowId, url: "https://example.com/three", active: false});
  h.firefox.storage["contexts.v1"].work.tabs = [];
  const counts = async () =>
    Object.fromEntries((await h.request("context.list")).result.map(({id, tabs}) => [id, tabs]));
  assert.deepEqual(await counts(), {work: 3, trip: 2});

  await h.request("tab.close", {windowId, tabIds: ["w1"]});
  assert.deepEqual(await counts(), {work: 2, trip: 2});
});

test("recently closed tabs exclude windows and private tabs, newest first, capped at 50", async () => {
  const h = setup();
  h.firefox.recentlyClosed.push(
    {lastModified: 1, tab: {sessionId: "old", title: "", url: "https://example.com/old"}},
    {lastModified: 3, tab: {sessionId: "private", title: "P", url: "https://example.com/p", incognito: true}},
    {lastModified: 2, window: {sessionId: "window"}},
    ...Array.from({length: 55}, (_, i) => ({lastModified: 10 + i, tab: {sessionId: `s${i}`, title: `T${i}`}})),
  );
  const list = (await h.request("tab.closed.list")).result;
  assert.equal(list.length, 50);
  assert.equal(list[0].sessionId, "s54");
  assert.equal(
    list.some(item => ["private", "window", "old"].includes(item.sessionId)),
    false,
  );
  assert.equal(list.at(-1).title, "T5");
  assert.equal(list.at(-1).url, null);
});

test("restoring a closed tab focuses its window and rejects stale or window sessions", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([page("a")]);
  h.firefox.recentlyClosed.push(
    {lastModified: 1, tab: {sessionId: "t", url: "https://example.com/t", windowId}},
    {lastModified: 2, window: {sessionId: "w"}},
  );
  assert.equal((await h.request("tab.closed.restore", {sessionId: "t"})).result.windowId, windowId);
  assert.equal(h.firefox.windows.get(windowId).focused, true);
  assert.match((await h.request("tab.closed.restore", {sessionId: "t"})).error, /no longer available/);
  assert.match((await h.request("tab.closed.restore", {sessionId: "w"})).error, /no longer available/);
  assert.match((await h.request("tab.closed.restore", {})).error, /session ID/);
});

test("reopening the latest closed tab stays in its window and skips closed windows", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([page("a")]);
  const other = h.firefox.openWindow([page("b")]).windowId;
  const closed = (sessionId, lastModified, id) => ({
    lastModified,
    tab: {sessionId, url: `https://example.com/${sessionId}`, windowId: id},
  });
  h.firefox.recentlyClosed.push(
    closed("older", 1, windowId),
    closed("elsewhere", 4, other),
    closed("latest", 2, windowId),
    {lastModified: 5, window: {sessionId: "window"}},
  );
  const reopen = () => h.request("tab.closed.restore", {windowId, latest: true});
  assert.deepEqual((await reopen()).result, {windowId});
  assert.deepEqual((await reopen()).result, {windowId});
  assert.deepEqual(
    h.firefox.windowTabs(windowId).map(tab => tab.url),
    ["a", "latest", "older"].map(id => `https://example.com/${id}`),
  );
  assert.equal((await reopen()).code, "noClosedTab");
  assert.equal(h.firefox.recentlyClosed.length, 2, "the other window's tab and the closed window stay closed");
});

test("reopening the latest closed tab accepts one whose window Chrome does not tell", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([page("a")]);
  const closed = (sessionId, id) => ({
    lastModified: 1000,
    tab: {sessionId, url: `https://example.com/${sessionId}`, windowId: id},
  });
  h.firefox.recentlyClosed.push(closed("8", 0), closed("9", windowId + 1), closed("7", 0));
  const restored = [];
  h.firefox.browser.sessions.restore = async sessionId => {
    restored.push(sessionId);
    return {tab: {id: h.firefox.windowTabs(windowId)[0].id, windowId}};
  };
  assert.deepEqual((await h.request("tab.closed.restore", {windowId, latest: true})).result, {windowId});
  assert.deepEqual(restored, ["8"], "the last one closed in the same second, and none of another known window");
});

test("a context reopens extension pages: any in Firefox, only Context Tree's own in the Chrome build", async () => {
  // [the build's own scheme, the pages that open, the pages that become a placeholder]
  for (const [scheme, opens, stays] of [
    [
      "moz-extension",
      ["moz-extension://test/options.html#tabs", "moz-extension://other/page.html"],
      "chrome-extension",
    ],
    ["chrome-extension", ["chrome-extension://test/options.html#tabs"], "moz-extension"],
  ]) {
    const refused = [
      `${stays}://test/options.html`,
      "chrome-extension://other/page.html",
      "chrome-extension://test.other/",
    ];
    const urls = [...opens, ...refused];
    const tabs = urls.map((url, index) => tab(`t${index}`, null, {url, active: index === 0}));
    const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}});
    h.firefox.browser.runtime.getURL = path => `${scheme}://test/${path}`;
    const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
    const opened = h.firefox.windowTabs(windowId).map(item => item.url);
    assert.deepEqual(opened.slice(0, opens.length), opens);
    for (const url of opened.slice(opens.length)) assert.match(url, /\/\/test\/placeholder\.html#/);
    assert.equal((await h.request("tab.open", {windowId, url: refused[1]})).code, "unsupportedUrl");
  }
});

test("naming a window validates the name and saves every tab, including pages Firefox cannot reopen", async () => {
  const h = setup({contexts: {other: {id: "other", name: "Research", tabs: [tab("r")]}}});
  const {windowId} = h.firefox.openWindow(
    [
      {...page("a"), active: true, metadata: node("a")},
      {url: "about:debugging", title: "Debugging", metadata: node("debug", "a")},
      {...page("c"), metadata: node("c", "debug")},
    ],
    {focused: true},
  );
  for (const name of ["", "   ", "x".repeat(81), "research"]) {
    assert.equal((await h.request("context.bind", {windowId, name})).ok, false, JSON.stringify(name));
  }
  const reply = (await h.request("context.bind", {windowId, name: "  Work  "})).result;
  assert.equal(reply.name, "Work");
  assert.equal(reply.tabs, 3);
  const saved = h.firefox.storage["contexts.v1"][reply.id];
  assert.deepEqual(links(saved.tabs), [
    ["a", null],
    ["debug", "a"],
    ["c", "debug"],
  ]);
  assert.equal(saved.tabs[1].url, "about:debugging");
  assert.equal(h.firefox.windows.get(windowId).contextId, reply.id);
  assert.equal(h.firefox.storage["contextUsage.v1"][reply.id], h.firefox.clock.now());
});

test("pages Firefox cannot reopen come back as placeholders that keep their place, URL and title", async () => {
  const local = "file:///Users/me/notes & plans #1.pdf";
  const h = setup({
    contexts: {
      work: {
        id: "work",
        name: "Work",
        tabs: [
          tab("a", null, {active: true}),
          tab("settings", "a", {url: "about:preferences", title: "Settings"}),
          tab("file", "settings", {url: local, title: "notes & plans #1.pdf", pinned: true}),
        ],
      },
    },
  });
  const opened = await h.request("context.open", {contextId: "work"});
  assert.equal(opened.ok, true, opened.error);
  const {windowId} = opened.result;
  const native = h.firefox.windowTabs(windowId);
  assert.ok(
    [native[0], native[2]].every(item => item.url.startsWith("moz-extension://test/placeholder.html#")),
    "Firefox gets an extension page instead of the refused URL",
  );
  assert.equal(native[0].pinned, true);
  const rows = await tree(h, windowId);
  assert.deepEqual(
    rows.map(row => [row.id, row.parentId, row.url]),
    [
      ["file", null, local],
      ["a", null, "https://example.com/a"],
      ["settings", "a", "about:preferences"],
    ],
  );
  assert.deepEqual(
    [rows[2], rows[0]].map(row => row.title),
    ["Settings", "notes & plans #1.pdf"],
  );

  const parked = await h.request("context.park", {windowId});
  assert.equal(parked.ok, true, parked.error);
  assert.equal(h.firefox.windows.has(windowId), false, "the whole window closes; nothing is left behind");
  assert.deepEqual(
    h.firefox.storage["contexts.v1"].work.tabs.map(row => [row.id, row.url]),
    [
      ["file", local],
      ["a", "https://example.com/a"],
      ["settings", "about:preferences"],
    ],
  );
});

test("renaming a context keeps its tabs, validates the name, and works while it is closed", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true}), tab("w2", "w1")]},
      home: {id: "home", name: "Home", tabs: [tab("h1")]},
    },
    live: ["work"],
  });
  for (const name of ["", "x".repeat(81), " home "]) {
    assert.equal((await h.request("context.rename", {contextId: "work", name})).ok, false, JSON.stringify(name));
  }
  assert.equal((await h.request("context.rename", {contextId: "missing", name: "X"})).error, "Context not found.");
  const before = h.firefox.storage["contexts.v1"].work;
  const reply = await h.request("context.rename", {contextId: "work", name: "  Deep work "});
  assert.deepEqual(JSON.parse(JSON.stringify(reply.result)), {id: "work", name: "Deep work"});
  const after = h.firefox.storage["contexts.v1"].work;
  assert.equal(after.name, "Deep work");
  assert.deepEqual(after.tabs, before.tabs);
  assert.equal((await h.request("context.rename", {contextId: "home", name: "Home (saved)"})).ok, true);
  assert.equal(h.firefox.storage["contexts.v1"].home.name, "Home (saved)");
  assert.equal(
    (await h.request("context.rename", {contextId: "work", name: "deep WORK"})).ok,
    true,
    "a context can change the case of its own name",
  );
});

test("palette tabs report each tab's parent, pinned and folded state", async () => {
  const h = setup({
    contexts: {home: {id: "home", name: "Home", tabs: [tab("h1", null, {folded: true}), tab("h2", "h1")]}},
  });
  const {windowId} = h.firefox.openWindow(
    [
      {...page("a"), active: true, pinned: true, metadata: node("a", null, {folded: true})},
      {...page("b"), metadata: node("b", "a")},
    ],
    {focused: true},
  );
  const tabs = (await h.request("palette.tabs", {windowId, all: true, includeUnnamed: true})).result;
  assert.deepEqual(
    tabs.map(item => [item.tabId, item.parentId, item.pinned, item.folded]),
    [
      ["a", null, true, true],
      ["b", "a", false, false],
      ["h1", null, false, true],
      ["h2", "h1", false, false],
    ],
  );
});

test("switching contexts saves the source, opens the destination and closes the source window", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true}), tab("w2", "w1")]},
      home: {id: "home", name: "Home", tabs: [tab("h1"), tab("h2", null, {active: true})]},
    },
    live: ["work"],
  });
  const [source] = h.firefox.windows.keys();
  await h.firefox.browser.tabs.create({windowId: source, url: "https://example.com/new", title: "new"});
  const reply = await h.request("context.switch", {windowId: source, contextId: "home"});
  assert.equal(reply.ok, true, reply.error);
  assert.equal(h.firefox.windows.has(source), false);
  const target = reply.result.windowId;
  assert.equal(h.firefox.windows.get(target).contextId, "home");
  assert.deepEqual(
    h.firefox.windowTabs(target).map(t => [t.url, t.active]),
    [
      ["https://example.com/h1", false],
      ["https://example.com/h2", true],
    ],
  );
  assert.equal(h.firefox.windowTabs(target)[0].discarded, true, "background tabs reopen unloaded");
  assert.equal(h.firefox.storage["contexts.v1"].work.tabs.length, 3);
});

test("parking the last open window keeps Firefox open with a blank window", async () => {
  const h = setup({
    contexts: {work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]}},
    live: ["work"],
  });
  const [windowId] = h.firefox.windows.keys();
  assert.equal((await h.request("context.park", {windowId})).ok, true);
  assert.equal(h.firefox.windows.has(windowId), false);
  assert.equal(h.firefox.windows.size, 1);
  assert.deepEqual(
    h.firefox.windowTabs([...h.firefox.windows.keys()][0]).map(t => t.url),
    ["about:blank"],
  );
});

// A page's leave prompt is open: windows.remove settles only when the user answers Leave, and never after
// "Stay on page" (#86). `leave()` answers Leave.
function promptOnClose(h, windowId) {
  const remove = h.firefox.browser.windows.remove;
  let leave;
  const answered = new Promise(resolve => {
    leave = resolve;
  });
  h.firefox.browser.windows.remove = id => (id === windowId ? answered.then(() => remove(id)) : remove(id));
  return () => {
    leave();
    return answered;
  };
}

function setupWithShortWaits(options) {
  const firefox = createFirefox(options);
  return {firefox, ...loadBackground(firefox, {globals: {setTimeout: callback => setTimeout(callback, 0)}})};
}

test("while a page asks whether to leave, parking the last window ends with an explanation, keeps a spare window, and parks on a late Leave (#86)", async () => {
  const h = setupWithShortWaits({
    contexts: {work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]}},
    live: ["work"],
  });
  const [windowId] = h.firefox.windows.keys();
  const leave = promptOnClose(h, windowId);
  const parked = await h.request("context.park", {windowId});
  assert.equal(parked.ok, false);
  assert.equal(parked.code, "windowNotClosed");
  assert.match(parked.error, /still open\. If a page asks whether to leave, choose Leave page to park the context\./);
  assert.equal(h.firefox.windows.size, 2, "the spare blank window stays, in case the window still closes");
  const list = await h.request("context.list");
  assert.equal(list.ok, true, "later requests are answered");
  assert.deepEqual(
    list.result.map(({id, windowId: open, tabs}) => [id, open, tabs]),
    [["work", windowId, 1]],
    "the context stays open in its window, with its tabs saved",
  );
  assert.ok(h.firefox.storage["contexts.v1"].work.savedAt);

  await leave();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.firefox.windows.has(windowId), false);
  assert.deepEqual(
    h.firefox.windowTabs([...h.firefox.windows.keys()][0]).map(t => t.url),
    ["about:blank"],
    "Firefox keeps a window after the late Leave",
  );
  assert.deepEqual(
    (await h.request("context.list")).result.map(({id, windowId: open, tabs}) => [id, open, tabs]),
    [["work", null, 1]],
    "the late Leave parks the context",
  );
});

test("when a page keeps its window open, switching ends with an explanation and both windows stay (#86)", async () => {
  const h = setupWithShortWaits({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]},
      home: {id: "home", name: "Home", tabs: [tab("h1", null, {active: true})]},
    },
    live: ["work"],
  });
  const [windowId] = h.firefox.windows.keys();
  promptOnClose(h, windowId);
  const switched = await h.request("context.switch", {windowId, contextId: "home"});
  assert.equal(switched.code, "windowNotClosed");
  const list = (await h.request("context.list")).result;
  assert.equal(list.find(item => item.id === "work").windowId, windowId);
  assert.notEqual(list.find(item => item.id === "home").windowId, null);
});

// Pages hear a window start closing, so the palette in it can close and leave Firefox's leave prompt visible, and
// hear when the window stays open, so its sidebar can say so (#111, #98).
function recordBroadcasts(h) {
  const sent = [];
  h.firefox.browser.runtime.sendMessage = async message => {
    sent.push(structuredClone(message));
  };
  return sent;
}

test("parking announces the window closing, and when it stays open, leaves a one-time notice for that window (#111)", async () => {
  const h = setupWithShortWaits({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]},
      home: {id: "home", name: "Home", tabs: [tab("h1", null, {active: true})]},
    },
    live: ["work", "home"],
  });
  const [windowId, otherId] = h.firefox.windows.keys();
  const sent = recordBroadcasts(h);
  promptOnClose(h, windowId);
  assert.equal((await h.request("context.park", {windowId})).code, "windowNotClosed");
  assert.deepEqual(
    sent.filter(message => !("tabNodeChanged" in message)),
    [{windowClosing: windowId}, {windowStillOpen: windowId, name: "Work"}],
  );
  assert.deepEqual((await h.request("palette.notice", {windowId: otherId})).result, null, "other windows have none");
  assert.deepEqual((await h.request("palette.notice", {windowId})).result, {name: "Work"});
  assert.deepEqual((await h.request("palette.notice", {windowId})).result, null, "the palette shows it once");

  promptOnClose(h, windowId);
  await h.request("context.park", {windowId});
  h.firefox.events.windows.onRemoved.fire(windowId);
  assert.deepEqual((await h.request("palette.notice", {windowId})).result, null, "closing the window drops it");
});

test("a window that closes when parked leaves no notice (#111)", async () => {
  const h = setup({
    contexts: {work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]}},
    live: ["work"],
  });
  const [windowId] = h.firefox.windows.keys();
  const sent = recordBroadcasts(h);
  assert.equal((await h.request("context.park", {windowId})).ok, true);
  assert.deepEqual(
    sent.filter(message => !("tabNodeChanged" in message)),
    [{windowClosing: windowId}],
  );
  assert.deepEqual((await h.request("palette.notice", {windowId})).result, null);
});

test("when a page keeps its window open, switching focuses that window again and leaves its notice (#98)", async () => {
  const h = setupWithShortWaits({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]},
      home: {id: "home", name: "Home", tabs: [tab("h1", null, {active: true})]},
    },
    live: ["work"],
  });
  const [windowId] = h.firefox.windows.keys();
  const sent = recordBroadcasts(h);
  promptOnClose(h, windowId);
  assert.equal((await h.request("context.switch", {windowId, contextId: "home"})).code, "windowNotClosed");
  assert.equal(h.firefox.windows.get(windowId).focused, true, "the window with the prompt is in front");
  assert.deepEqual(sent.at(-1), {windowStillOpen: windowId, name: "Work"});
  assert.deepEqual((await h.request("palette.notice", {windowId})).result, {name: "Work"});
});

test("switching does not pull focus back to a window that had focus while it waited (#98)", async () => {
  const h = setupWithShortWaits({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]},
      home: {id: "home", name: "Home", tabs: [tab("h1", null, {active: true})]},
    },
    live: ["work"],
  });
  const [windowId] = h.firefox.windows.keys();
  const {browser} = h.firefox;
  const remove = browser.windows.remove;
  const listening = h.firefox.events.windows.onFocusChanged.listeners.length;
  // The prompt brings its window to the front, the user answers Stay on page and moves to the target window.
  browser.windows.remove = async id => {
    if (id !== windowId) return remove(id);
    h.firefox.events.windows.onFocusChanged.fire(windowId);
    const target = [...h.firefox.windows.keys()].find(other => other !== windowId);
    await browser.windows.update(target, {focused: true});
    h.firefox.events.windows.onFocusChanged.fire(target);
    return new Promise(() => {});
  };
  assert.equal((await h.request("context.switch", {windowId, contextId: "home"})).code, "windowNotClosed");
  assert.equal(h.firefox.windows.get(windowId).focused, false, "focus stays where the user put it");
  assert.equal(h.firefox.events.windows.onFocusChanged.listeners.length, listening, "the wait stops listening");
});

test("unknown methods and API versions are rejected without side effects", async () => {
  const h = setup();
  assert.deepEqual(await h.request("tab.explode"), {
    ok: false,
    error: "Unknown method.",
    code: "unknownMethod",
    params: [],
  });
  const reply = await h.call("request", {v: 2, method: "context.list"});
  assert.deepEqual(JSON.parse(JSON.stringify(reply)), {
    ok: false,
    error: "Expected API version 1.",
    code: "apiVersion",
    params: [],
  });
  assert.equal(h.firefox.storage["actionAnalytics.v1"], undefined);
});

test("reopening a saved context keeps recorded opening times even though Firefox reports new tabs", async () => {
  const opened = Date.UTC(2025, 11, 24);
  const h = setup({
    contexts: {
      work: {
        id: "work",
        name: "Work",
        tabs: [
          tab("w1", null, {active: true, openedAt: opened}),
          tab("w2", "w1", {openedAt: opened + 1}),
          tab("legacy", null),
        ],
      },
    },
  });
  const create = h.firefox.browser.tabs.create;
  h.firefox.browser.tabs.create = async options => {
    const created = await create(options);
    h.firefox.events.tabs.onCreated.fire(created);
    return created;
  };
  h.firefox.clock.advance(DAY_MS);
  const reply = await h.request("context.open", {contextId: "work"});
  assert.equal(reply.ok, true, reply.error);
  await h.idle();
  const rows = await tree(h, reply.result.windowId);
  assert.deepEqual(
    rows.map(row => [row.id, row.parentId, row.openedAt]),
    [
      ["w1", null, opened],
      ["w2", "w1", opened + 1],
      ["legacy", null, null],
    ],
  );
});

test("context.note.get and context.note.set store, list, validate, clear, and preserve context notes", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]},
      parked: {id: "parked", name: "Parked", tabs: [tab("p1", null, {active: true})]},
    },
    live: ["work"],
  });
  const [windowId] = h.firefox.windows.keys();

  assert.deepEqual((await h.request("context.note.get", {contextId: "work"})).result, {note: ""});
  const listedEmpty = (await h.request("context.list")).result;
  assert.equal(listedEmpty.find(c => c.id === "work").note, "");
  assert.equal(listedEmpty.find(c => c.id === "parked").note, "");

  const setOpen = await h.request("context.note.set", {contextId: "work", note: "Sprint 42\nReview auth PRs"});
  assert.equal(setOpen.ok, true, setOpen.error);
  assert.deepEqual(setOpen.result, {note: "Sprint 42\nReview auth PRs"});
  assert.deepEqual((await h.request("context.note.get", {contextId: "work"})).result, {
    note: "Sprint 42\nReview auth PRs",
  });
  assert.equal(h.firefox.storage["contexts.v1"].work.note, "Sprint 42\nReview auth PRs");

  const setParked = await h.request("context.note.set", {contextId: "parked", note: "Revisit next week"});
  assert.equal(setParked.ok, true, setParked.error);
  assert.equal((await h.request("context.list")).result.find(c => c.id === "parked").note, "Revisit next week");

  // Analytics counts context.note.set.
  const counts = Object.values(h.firefox.storage["actionAnalytics.v1"] ?? {});
  assert.equal(
    counts.reduce((sum, day) => sum + (day["context.note.set"] ?? 0), 0),
    2,
  );

  // Length validation reuses noteLength error.
  const tooLong = await h.request("context.note.set", {contextId: "work", note: "x".repeat(10001)});
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, "noteLength");
  const notString = await h.request("context.note.set", {contextId: "work", note: 123});
  assert.equal(notString.ok, false);
  assert.equal(notString.code, "noteLength");

  // Note survives rename and park/open.
  assert.equal((await h.request("context.rename", {contextId: "work", name: "Work 2"})).ok, true);
  assert.equal((await h.request("context.note.get", {contextId: "work"})).result.note, "Sprint 42\nReview auth PRs");
  assert.equal((await h.request("context.park", {windowId})).ok, true);
  assert.equal(h.firefox.storage["contexts.v1"].work.note, "Sprint 42\nReview auth PRs");

  // Clearing removes the note property from storage.
  const cleared = await h.request("context.note.set", {contextId: "work", note: ""});
  assert.equal(cleared.ok, true, cleared.error);
  assert.deepEqual(cleared.result, {note: ""});
  assert.equal(Object.hasOwn(h.firefox.storage["contexts.v1"].work, "note"), false);
  assert.equal((await h.request("context.list")).result.find(c => c.id === "work").note, "");
});
