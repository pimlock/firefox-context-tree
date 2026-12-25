"use strict";

// "Go to previous tab": its key and its palette command show the tab viewed before the current one in the window.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {sortContexts} = require("../extension/context-order.js");
const {createClock, createFirefox, loadBackground, tab} = require("./helpers/firefox");

const node = (id, lastUsedAt = null) => ({id, parentId: null, folded: false, label: null, lastUsedAt, note: ""});
const page = (id, lastUsedAt, extra = {}) => ({
  url: `https://example.com/${id}`,
  title: id,
  metadata: node(id, lastUsedAt),
  ...extra,
});

// Firefox reports each tab it shows, with the tab that was shown before.
function setup(options = {}) {
  const firefox = createFirefox({clock: createClock(Date.UTC(2026, 0, 15, 12)), ...options});
  const {update} = firefox.browser.tabs;
  firefox.browser.tabs.update = async (id, changes) => {
    const {windowId, active} = await firefox.browser.tabs.get(id);
    const [previous] = await firefox.browser.tabs.query({windowId, active: true});
    const result = await update(id, changes);
    if (changes.active && !active) {
      firefox.events.tabs.onActivated.fire({windowId, tabId: id, previousTabId: previous?.id});
    }
    return result;
  };
  const h = {firefox, ...loadBackground(firefox)};
  const idOf = title => [...firefox.tabs.values()].find(item => item.title === title).id;
  return {
    ...h,
    idOf,
    view: async title => {
      firefox.clock.advance(1000);
      await firefox.browser.tabs.update(idOf(title), {active: true});
      await h.idle();
    },
    press: windowId => {
      firefox.clock.advance(1000);
      firefox.events.commands.onCommand.fire("previous-tab", {windowId});
      return h.idle();
    },
    shown: windowId => firefox.windowTabs(windowId).find(item => item.active)?.metadata.id,
  };
}

function threeTabs(h, options = {focused: true}) {
  return h.firefox.openWindow([page("a", 1, {active: true}), page("b"), page("c")], options).windowId;
}

test("the key goes to the tab viewed before, and back again", async () => {
  const h = setup();
  const windowId = threeTabs(h);
  for (const title of ["b", "c", "a"]) await h.view(title);
  const seen = [];
  for (let i = 0; i < 3; i++) {
    await h.press(windowId);
    seen.push(h.shown(windowId));
  }
  assert.deepEqual(seen, ["c", "a", "c"]);
});

test("the key pressed again before Firefox reports the first switch still goes back", async () => {
  const h = setup();
  const windowId = threeTabs(h);
  for (const title of ["b", "c", "a"]) await h.view(title);
  h.firefox.events.commands.onCommand.fire("previous-tab", {windowId});
  await h.press(windowId);
  assert.equal(h.shown(windowId), "a");
});

test("each tab that was shown counts as viewed, however short", async () => {
  const h = setup();
  const windowId = threeTabs(h);
  for (const title of ["b", "c"]) {
    h.firefox.clock.advance(1);
    await h.firefox.browser.tabs.update(h.idOf(title), {active: true});
  }
  await h.press(windowId);
  assert.equal(h.shown(windowId), "b");
});

test("a closed tab that comes back in the background is not the previous one", async () => {
  for (const way of ["Reopen closed tab", "the sidebar's undo"]) {
    const h = setup();
    const pages = [page("a", 1, {active: true}), page("b"), page("c"), page("now")];
    const {windowId} = h.firefox.openWindow(pages, {focused: true});
    for (const title of ["b", "a", "c", "now"]) await h.view(title);
    const {restore} = h.firefox.browser.sessions;
    h.firefox.browser.sessions.restore = async id => {
      const result = await restore(id);
      h.firefox.events.tabs.onActivated.fire({windowId, tabId: result.tab.id, previousTabId: h.idOf("now")});
      return result;
    };
    const times = () => h.request("tree.get", {windowId}).then(({result}) => result.find(({id}) => id === "a"));
    const {lastUsedAt} = await times();
    const {record} = (await h.request("tab.close", {windowId, tabIds: ["a"], record: true})).result;
    h.firefox.clock.advance(1000);
    const reply =
      way === "Reopen closed tab"
        ? await h.request("tab.closed.restore", {windowId, latest: true})
        : await h.request("branch.undo", {record});
    assert.equal(reply.ok, true, reply.error);
    await h.idle();
    assert.equal(h.shown(windowId), "now", way);
    assert.equal((await times()).lastUsedAt, lastUsedAt, way);
    await h.press(windowId);
    assert.equal(h.shown(windowId), "c", way);
  }
});

test("tabs of other windows are left alone, also when they were viewed later", async () => {
  const h = setup();
  const first = threeTabs(h);
  await h.view("b");
  const {windowId: second} = h.firefox.openWindow([page("x", 1, {active: true}), page("y")]);
  await h.firefox.browser.windows.update(second, {focused: true});
  await h.view("y");
  await h.firefox.browser.windows.update(first, {focused: true});
  await h.press(first);
  assert.deepEqual([h.shown(first), h.shown(second)], ["a", "y"]);
});

test("closed, hidden and never viewed tabs are skipped, and an unloaded one is shown", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow(
    [
      page("now", 60, {active: true}),
      page("closed", 50),
      page("hidden", 40, {hidden: true}),
      page("unloaded", 30, {discarded: true}),
      page("older", 20),
      page("new"),
    ],
    {focused: true},
  );
  await h.firefox.browser.tabs.remove(h.idOf("closed"));
  await h.press(windowId);
  assert.equal(h.shown(windowId), "unloaded");
});

test("without another viewed tab nothing changes, and the palette is told why", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([page("a", 1, {active: true}), page("new")], {focused: true});
  await h.press(windowId);
  assert.equal(h.shown(windowId), "a");
  const reply = await h.request("tab.previous", {windowId});
  assert.deepEqual([reply.ok, reply.code], [false, "noPreviousTab"]);
});

test("a private window's tabs are never shown", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([page("a", 2, {active: true}), page("b", 1)], {incognito: true});
  await h.press(windowId);
  assert.equal(h.shown(windowId), "a");
  assert.equal((await h.request("tab.previous", {windowId})).code, "privateWindow");
});

test("a restarted background still knows the tab", async () => {
  const h = setup();
  const windowId = threeTabs(h);
  for (const title of ["c", "b"]) await h.view(title);
  for (const events of Object.values(h.firefox.events)) for (const event of Object.values(events)) event.listeners = [];
  loadBackground(h.firefox);
  await h.press(windowId);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.shown(windowId), "c");
});

test("a reopened context goes to the tab viewed before it was parked", async () => {
  const h = setup({
    contexts: {
      work: {
        id: "work",
        name: "Work",
        tabs: [
          tab("a", null, {active: true, lastUsedAt: 300}),
          tab("b", null, {lastUsedAt: 100}),
          tab("c", null, {lastUsedAt: 200}),
        ],
      },
    },
  });
  const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
  await h.idle();
  const before = h.shown(windowId);
  await h.press(windowId);
  assert.deepEqual([before, h.shown(windowId)], ["a", "c"]);
});

// Of two tabs with the same time, one was left as the other was shown, in a window that later lost the focus.
test("tabs viewed at the same time are told apart by when Firefox last showed them", async () => {
  const h = setup();
  const {windowId} = h.firefox.openWindow([
    page("left", 100, {lastAccessed: 100}),
    page("shown", 100, {lastAccessed: 200}),
    page("now", null, {active: true}),
  ]);
  await h.press(windowId);
  assert.equal(h.shown(windowId), "shown");
});

const HOUR = 3600000;
const times = (h, windowId) =>
  Object.fromEntries(h.firefox.windowTabs(windowId).map(item => [item.metadata.id, item.metadata.lastUsedAt]));

test("while the clock is behind, the times of tabs viewed before stay, and the key goes back view by view (#420, #344)", async () => {
  const h = setup();
  const windowId = threeTabs(h);
  for (const title of ["c", "b", "a"]) await h.view(title);
  const before = times(h, windowId);
  h.firefox.clock.advance(-HOUR);
  await h.view("b");
  assert.equal(times(h, windowId).c, before.c, "nobody has viewed it since");
  await h.press(windowId);
  assert.equal(h.shown(windowId), "a", "the tab viewed before the change is still the previous one");
  await h.view("b");
  await h.view("a");
  await h.press(windowId);
  assert.equal(h.shown(windowId), "b");
  const now = h.firefox.clock.now();
  const {a, b, c} = times(h, windowId);
  assert.ok(a <= now && b <= now, "viewed since, by the clock as it is");
  assert.equal(c, before.c);
  // The clock is right again, and so is the time.
  h.firefox.clock.advance(HOUR);
  await h.view("a");
  const after = times(h, windowId);
  assert.equal(after.c, before.c);
  assert.ok(after.a > after.c && after.b > after.c);
  await h.press(windowId);
  assert.equal(h.shown(windowId), "b");
});

test("after the clock was ahead, the key goes back view by view also when it gets to that time again (#344)", async () => {
  const h = setup();
  const windowId = threeTabs(h);
  h.firefox.clock.advance(HOUR);
  await h.view("c");
  await h.view("a");
  h.firefox.clock.advance(-HOUR);
  await h.view("b");
  await h.view("a");
  await h.press(windowId);
  assert.equal(h.shown(windowId), "b");
  h.firefox.clock.advance(2 * HOUR);
  await h.view("a");
  await h.press(windowId);
  assert.equal(h.shown(windowId), "b");
});

test("a background that starts while the clock is behind takes the tabs viewed since for the latest", async () => {
  const h = setup();
  const now = h.firefox.clock.now();
  const {windowId} = h.firefox.openWindow(
    [page("a", now - 1000, {active: true}), page("old", now + HOUR), page("b", now - 2000), page("c", now - 3000)],
    {focused: true},
  );
  await h.press(windowId);
  assert.equal(h.shown(windowId), "b");
  const {result} = await h.request("palette.tabs", {windowId, recent: true, includeUnnamed: true});
  assert.equal(result.at(-1).title, "old");
});

test("a closed tab that comes back keeps its place among the views", async () => {
  const h = setup();
  const windowId = threeTabs(h);
  for (const title of ["c", "b", "a"]) await h.view(title);
  await h.firefox.browser.tabs.remove(h.idOf("b"));
  const {tab: closed} = h.firefox.recentlyClosed[0];
  await h.firefox.browser.sessions.restore(closed.sessionId);
  await h.idle();
  await h.view("a");
  await h.press(windowId);
  assert.equal(h.shown(windowId), "b");
});

test("a context used while the clock is behind comes first, and the others keep their times (#420, #344)", async () => {
  const clock = createClock(Date.UTC(2026, 0, 15, 12));
  const names = ["one", "two", "three"];
  const contexts = Object.fromEntries(names.map(id => [id, {id, name: id, tabs: [tab(id)]}]));
  const firefox = createFirefox({clock, contexts, live: names});
  const h = loadBackground(firefox);
  await h.idle();
  const use = async id => {
    clock.advance(1000);
    firefox.events.windows.onFocusChanged.fire([...firefox.windows.values()].find(win => win.contextId === id).id);
    await h.idle();
  };
  const order = async () => sortContexts((await h.request("context.list")).result, "en", clock.now()).map(({id}) => id);
  for (const id of ["one", "three", "two"]) await use(id);
  const before = structuredClone(firefox.storage["contextUsage.v1"]);
  clock.advance(-HOUR);
  await use("one");
  assert.deepEqual(await order(), ["one", "two", "three"]);
  const {one, ...others} = firefox.storage["contextUsage.v1"];
  assert.ok(one <= clock.now());
  assert.deepEqual(others, {two: before.two, three: before.three});
  await use("three");
  assert.deepEqual(await order(), ["three", "one", "two"]);
  clock.advance(HOUR);
  await use("three");
  assert.equal(firefox.storage["contextUsage.v1"].two, before.two);
  assert.equal((await order())[0], "three");
});

// Firefox tells about a tab that opens as the current one with two events. The background gets to them some
// milliseconds later, and until then the tab counts as viewed at every moment that someone asks.
function setupSlowly() {
  const h = setup();
  const {firefox} = h;
  const {tabs} = firefox.browser;
  const {query, get} = tabs;
  const seenNow = tab => {
    if (!tab.active) return tab;
    // Firefox's own object has the time too, for copies and closed tabs.
    firefox.tabs.get(tab.id).lastAccessed = firefox.clock.now();
    return {...tab, lastAccessed: firefox.clock.now()};
  };
  tabs.query = async info => {
    firefox.clock.advance(3);
    return (await query(info)).map(seenNow);
  };
  tabs.get = async id => {
    firefox.clock.advance(3);
    return seenNow(await get(id));
  };
  const windowId = threeTabs(h);
  // Right after onCreated comes onActivated, before the background has done anything about either.
  for (const method of ["create", "duplicate"]) {
    const make = tabs[method];
    tabs[method] = async (...args) => {
      const previous = firefox.windowTabs(windowId).find(item => item.active);
      const made = await make(...args);
      if (made.active) for (const item of firefox.tabs.values()) item.active = item.id === made.id;
      firefox.events.tabs.onCreated.fire({status: "loading", ...made});
      if (made.active) {
        firefox.events.tabs.onActivated.fire({windowId, tabId: made.id, previousTabId: previous.id});
      }
      return made;
    };
  }
  const current = () => firefox.windowTabs(windowId).find(item => item.active);
  return {
    ...h,
    windowId,
    current,
    // `open` makes a tab that is the current one. Returns the tabs' titles, viewed last first, and whether times tie.
    opened: async open => {
      firefox.clock.advance(1000);
      const previous = current();
      await open();
      await h.idle();
      const made = current();
      assert.notEqual(made.id, previous.id);
      const {result} = await h.request("tree.get", {windowId});
      const viewed = result.filter(tab => tab.lastUsedAt).sort((x, y) => y.lastUsedAt - x.lastUsedAt);
      assert.equal(new Set(viewed.map(tab => tab.lastUsedAt)).size, viewed.length, "no two at the same time");
      assert.ok(viewed[0].lastUsedAt <= firefox.clock.now());
      return {first: viewed[0].tabId === made.id, second: viewed[1].tabId === previous.id};
    },
  };
}

const newPage = {url: "https://example.com/new", title: "new"};
const waysToOpen = {
  "another program or extension": h => h.firefox.browser.tabs.create({windowId: h.windowId, active: true, ...newPage}),
  "a link": h =>
    h.firefox.browser.tabs.create({windowId: h.windowId, active: true, openerTabId: h.current().id, ...newPage}),
  "a new tab": h => h.firefox.browser.tabs.create({windowId: h.windowId, active: true, url: "about:newtab"}),
  "a copy by Firefox": h => h.firefox.browser.tabs.duplicate(h.current().id),
  "a copy by Context Tree": h => h.request("tab.duplicate", {windowId: h.windowId, tabIds: [h.current().metadata.id]}),
  "Context Tree's new tab": h => h.request("tab.open", {windowId: h.windowId, url: newPage.url}),
  "a tab that Firefox reopens": h =>
    h.firefox.browser.tabs.create({
      windowId: h.windowId,
      active: true,
      ...newPage,
      metadata: {id: "closed", parentId: null, openedAt: 5, lastUsedAt: 6},
    }),
};
for (const [way, open] of Object.entries(waysToOpen)) {
  test(`a tab that opens as the current one was viewed last: ${way} (#414)`, async () => {
    const h = setupSlowly();
    for (const title of ["b", "a"]) await h.view(title);
    for (let time = 0; time < 2; time++) {
      assert.deepEqual(await h.opened(() => open(h)), {first: true, second: true});
    }
    const before = h.current().id;
    await h.press(h.windowId);
    assert.notEqual(h.current().id, before);
    await h.press(h.windowId);
    assert.equal(h.current().id, before, "Go to previous tab goes back and forth");
  });
}

test("a tab that opens behind the current one was never viewed, and the one that is left was viewed before the next (#414)", async () => {
  const h = setupSlowly();
  for (const title of ["b", "a"]) await h.view(title);
  await h.firefox.browser.tabs.create({windowId: h.windowId, active: false, ...newPage});
  await h.firefox.browser.tabs.duplicate(h.idOf("b"), {active: false});
  await h.idle();
  const {result} = await h.request("tree.get", {windowId: h.windowId});
  assert.deepEqual(
    result.filter(tab => !tab.lastUsedAt).map(tab => tab.title),
    ["c", "new", "b"],
  );
  const time = title => h.firefox.tabs.get(h.idOf(title)).metadata.lastUsedAt;
  assert.ok(time("a") > time("b"));
  await h.view("c");
  assert.ok(time("c") > time("a"), "a switch gives them different times");
});

test("a view that waited its turn does not change the time of a later one (#414)", async () => {
  const h = setup();
  const windowId = threeTabs(h);
  for (const title of ["b", "a"]) await h.view(title);
  const later = h.firefox.clock.now();
  h.firefox.clock.advance(50);
  h.call("recordTabUse", windowId, h.idOf("c"), later - 5);
  await h.idle();
  const time = title => h.firefox.tabs.get(h.idOf(title)).metadata.lastUsedAt;
  assert.deepEqual([time("a"), time("c")], [later, later - 5]);
});

test("a context used while an earlier use waits its turn stays the latest (#414)", async () => {
  const clock = createClock(Date.UTC(2026, 0, 15, 12));
  const contexts = Object.fromEntries(["one", "two"].map(id => [id, {id, name: id, tabs: [tab(id)]}]));
  const firefox = createFirefox({clock, contexts, live: ["one", "two"]});
  const h = loadBackground(firefox);
  await h.idle();
  const first = clock.now();
  clock.advance(5);
  await h.call("rememberContextUse", "two", clock.now());
  await h.call("rememberContextUse", "one", first);
  assert.deepEqual({...firefox.storage["contextUsage.v1"]}, {two: first + 5, one: first});
});

test("going back by key counts as the same local activity as from the palette", async () => {
  const h = setup();
  const windowId = threeTabs(h);
  await h.view("b");
  await h.press(windowId);
  await h.request("tab.previous", {windowId});
  assert.deepEqual(Object.values(h.firefox.storage["actionAnalytics.v1"]), [{"tab.previous": 2}]);
});
