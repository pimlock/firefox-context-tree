"use strict";

// Auto-save of open contexts (auto-save.js, #161): what is saved, when, and what no save may lose.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createClock, createFirefox, loadBackground, tab} = require("./helpers/firefox");

const page = id => `https://example.com/${id}`;
// root
// ├─ a
// │  └─ a1
// └─ b
// other
const tree = () => [
  tab("root", null, {active: true}),
  tab("a", "root", {folded: true, note: "Two bikes"}),
  tab("a1", "a", {label: "First"}),
  tab("b", "root", {cookieStoreId: "firefox-container-1"}),
  tab("other"),
];

function setup({tabs = tree(), contexts = {work: {id: "work", name: "Work", tabs}}, live = ["work"], ...options} = {}) {
  const firefox = createFirefox({contexts, live, clock: createClock(Date.UTC(2026, 2, 1)), ...options});
  firefox.openWindow([{url: page("elsewhere"), active: true}]);
  const timers = [];
  const globals = {
    setTimeout: (run, ms) => {
      const timer = {run, at: firefox.clock.now() + (ms ?? 0)};
      timers.push(timer);
      return timer;
    },
    clearTimeout: timer => {
      if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1);
    },
  };
  const writes = [];
  firefox.fault.storageSet = values => {
    if (values["contexts.v1"]) writes.push(structuredClone(values["contexts.v1"]));
    return false;
  };
  const h = {firefox, timers, writes, globals, ...loadBackground(firefox, {globals})};
  return h;
}

const windowOf = (h, id = "work") => [...h.firefox.windows.values()].find(win => win.contextId === id)?.id;
const stored = (h, id = "work") => h.firefox.storage["contexts.v1"][id];
const ids = (h, id) => stored(h, id).tabs.map(node => node.id);
const urls = (h, id) => stored(h, id).tabs.map(node => node.url.replace("https://example.com/", ""));
const shape = context =>
  context.tabs.map(({id, parentId, url, title, label, note, folded, pinned, cookieStoreId, active, groupId}) => {
    return {id, parentId, url, title, label, note, folded, pinned, cookieStoreId, active: active === true, groupId};
  });

// Lets `ms` pass, running each timer when it is due.
async function pass(h, ms) {
  await h.idle();
  const end = h.firefox.clock.now() + ms;
  for (;;) {
    const next = h.timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    h.timers.splice(h.timers.indexOf(next), 1);
    h.firefox.clock.set(Math.max(next.at, h.firefox.clock.now()));
    next.run();
    await h.idle();
  }
  h.firefox.clock.set(end);
}
// Past the start of the background, when no window counts as new.
async function settled(h) {
  await pass(h, 20000);
  h.writes.length = 0;
  return h;
}

const native = (h, id) => [...h.firefox.tabs.values()].find(item => item.metadata?.id === id);
async function open(h, url, {windowId = windowOf(h), ...options} = {}) {
  const created = await h.firefox.browser.tabs.create({windowId, url, title: url, ...options});
  h.firefox.events.tabs.onCreated.fire(created);
  await h.idle();
  return created;
}
async function update(h, tabId, values, changes = values) {
  Object.assign(h.firefox.tabs.get(tabId), values);
  h.firefox.events.tabs.onUpdated.fire(tabId, changes, structuredClone(h.firefox.tabs.get(tabId)));
  await h.idle();
}
const close = (h, ...tabs) => h.firefox.browser.tabs.remove(tabs.map(id => native(h, id).id));
const closeWindow = (h, windowId = windowOf(h)) =>
  h.firefox.browser.tabs.remove(h.firefox.windowTabs(windowId).map(item => item.id));

test("tabs opened since the last save are saved, so closing the window normally keeps them", async () => {
  const h = await settled(setup());
  const [root] = h.firefox.windowTabs(windowOf(h));
  await open(h, page("new"));
  await open(h, page("child"), {openerTabId: root.id, index: 1});
  assert.equal(h.writes.length, 0, "not before the changes stop");
  await pass(h, 500);
  assert.deepEqual(urls(h), ["root", "child", "a", "a1", "b", "other", "new"]);
  assert.equal(stored(h).tabs[1].parentId, "root");
  await closeWindow(h);
  await pass(h, 20000);
  assert.deepEqual(urls(h), ["root", "child", "a", "a1", "b", "other", "new"]);
  assert.equal(h.writes.length, 1);
});

test("a burst of changes is one write, and nothing is written when nothing changed", async () => {
  const h = await settled(setup());
  for (let i = 0; i < 40; i++) await open(h, page(`new-${i}`));
  await pass(h, 1000);
  assert.equal(h.writes.length, 1);
  assert.equal(ids(h).length, 45);
  h.firefox.events.tabs.onMoved.fire(native(h, "a").id, {windowId: windowOf(h), fromIndex: 1, toIndex: 1});
  await update(h, native(h, "a").id, {status: "complete"});
  h.firefox.events.tabs.onActivated.fire({windowId: windowOf(h), tabId: native(h, "root").id});
  await pass(h, 60000);
  assert.equal(h.writes.length, 1);
});

test("a burst that does not end is saved now and then", async () => {
  const h = await settled(setup());
  for (let i = 0; i < 40; i++) {
    await open(h, page(`new-${i}`));
    await pass(h, 300);
  }
  assert.ok(h.writes.length >= 2 && h.writes.length <= 3, `${h.writes.length} writes in 12 seconds`);
});

test("a page that keeps changing its title, and switching tabs, cause few writes", async () => {
  const h = await settled(setup());
  const {id} = native(h, "b");
  for (let i = 0; i < 300; i++) {
    await update(h, id, {title: `(${i}) Inbox`});
    await pass(h, 100);
  }
  assert.ok(h.writes.length <= 2, `${h.writes.length} writes in 30 seconds`);
  await h.firefox.browser.tabs.update(id, {active: true});
  h.firefox.events.tabs.onActivated.fire({windowId: windowOf(h), tabId: id});
  await pass(h, 15000);
  assert.equal(stored(h).tabs.find(node => node.active).id, "b");
  assert.equal(stored(h).tabs.find(node => node.id === "b").title, "(299) Inbox");
});

test("after a slow save the next one waits longer", async () => {
  const h = await settled(setup());
  const {storageSet} = h.firefox.fault;
  h.firefox.fault.storageSet = values => {
    h.firefox.clock.advance(400);
    return storageSet(values);
  };
  await open(h, page("one"));
  await pass(h, 1000);
  assert.equal(h.writes.length, 1);
  await open(h, page("two"));
  await pass(h, 2500);
  assert.equal(h.writes.length, 1);
  await pass(h, 2500);
  assert.equal(h.writes.length, 2);
  assert.equal(ids(h).length, 7);
});

// The time that the background's work takes, as on a busy computer.
function slowDown(h, ms) {
  const {windows} = h.firefox.browser;
  const {getAll} = windows;
  windows.getAll = (...args) => {
    h.firefox.clock.advance(ms());
    return getAll(...args);
  };
}

test("a slow look at the windows that saves nothing does not delay the next save", async () => {
  const h = await settled(setup());
  let ms = 300;
  slowDown(h, () => ms);
  // A tab that opens and closes at once leaves nothing to save.
  const {id} = await open(h, "about:blank");
  await h.firefox.browser.tabs.remove(id);
  await pass(h, 1000);
  assert.equal(h.writes.length, 0);
  ms = 0;
  await update(h, native(h, "b").id, {url: page("latest"), title: "Latest"});
  await pass(h, 600);
  assert.equal(nodeOf(h, "b").url, page("latest"));
});

test("a page's title is saved soon after its address", async () => {
  const h = await settled(setup());
  const created = await open(h, page("slow"));
  await update(h, created.id, {url: page("slow"), title: "example.com/slow"});
  await pass(h, 500);
  await update(h, created.id, {title: "Slow page"});
  await pass(h, 500);
  assert.equal(stored(h).tabs.at(-1).title, "Slow page");
});

test("changed names, notes, folding, parents, pins, order and groups are saved", async () => {
  const h = await settled(setup());
  const windowId = windowOf(h);
  const change = async (method, params) => {
    const reply = await h.request(method, {windowId, ...params});
    assert.equal(reply.ok, true, reply.error);
    await pass(h, 500);
    return reply.result;
  };
  const node = id => stored(h).tabs.find(item => item.id === id);
  await change("tab.name.set", {tabId: "b", name: "Bee"});
  assert.equal(node("b").label, "Bee");
  await change("tab.note.set", {tabId: "b", note: "Honey"});
  assert.equal(node("b").note, "Honey");
  await change("tab.fold", {tabId: "a", folded: false});
  assert.equal(node("a").folded, false);
  await change("tab.reparent", {tabId: "b", parentId: null});
  assert.equal(node("b").parentId, null);
  const {id} = await change("group.create", {tabIds: ["other"], title: "Trip", color: "red"});
  assert.equal(node("other").groupId, id);
  await change("group.note.set", {groupId: id, note: "Book"});
  assert.deepEqual(
    stored(h).groups.map(({title, note}) => [title, note]),
    [["Trip", "Book"]],
  );
  await change("group.ungroup", {groupId: id});
  assert.equal(node("other").groupId, undefined);
  assert.equal(stored(h).groups, undefined);
});

test("closing tabs keeps them saved, one by one up to the last (#212)", async () => {
  const h = await settled(setup());
  await open(h, page("new"));
  await pass(h, 500);
  const before = shape(stored(h));
  for (const id of ["a", "root", "other", "b"]) {
    await close(h, id);
    await pass(h, 600);
  }
  // A change in what is left does not drop the closed ones.
  await update(h, native(h, "a1").id, {url: page("a2"), title: "Next"});
  await pass(h, 20000);
  const after = shape(stored(h));
  const plain = list => list.map(node => ({...node, active: null}));
  assert.deepEqual(plain(after), plain(before.map(n => (n.id === "a1" ? {...n, url: page("a2"), title: "First"} : n))));
  assert.equal(after.filter(node => node.active).length, 1);
  await closeWindow(h);
  await pass(h, 20000);
  assert.deepEqual(shape(stored(h)), after);
});

// A window with the tree the user saved, and the pages that only auto-saves have saved.
async function withAutoSaved(pages, options) {
  const h = await settled(setup(options));
  const opened = [];
  for (const url of pages) opened.push((await open(h, page(url))).id);
  await pass(h, 500);
  h.writes.length = 0;
  return {h, opened, remove: (...tabs) => h.firefox.browser.tabs.remove(tabs)};
}
const SAVED = ["root", "a", "a1", "b", "other"];
const marked = (h, id) =>
  stored(h, id)
    .tabs.filter(node => node.autoSaved)
    .map(node => node.url.replace("https://example.com/", ""));

test("a tab that only auto-saves had saved leaves the context when the user closes it; one the user saved stays", async () => {
  const {h, opened, remove} = await withAutoSaved(["one", "two", "three"]);
  assert.deepEqual(marked(h), ["one", "two", "three"]);
  await remove(opened[0]);
  await pass(h, 500);
  assert.deepEqual(urls(h), [...SAVED, "two", "three"]);
  assert.equal(h.writes.length, 1);
  await close(h, "b");
  await pass(h, 20000);
  assert.equal(h.writes.length, 1, "closing a tab the user saved writes nothing");
  await remove(opened[1]);
  await pass(h, 500);
  assert.deepEqual(urls(h), [...SAVED, "three"]);
  await closeWindow(h);
  await pass(h, 20000);
  assert.deepEqual(urls(h), [...SAVED, "three"]);
});

test("an explicit save makes auto-saved tabs the user's, and parking leaves no mark", async () => {
  for (const method of ["context.save", "context.bind"]) {
    const {h, opened, remove} = await withAutoSaved(["one", "two"]);
    const reply = await h.request(method, {windowId: windowOf(h), name: "Work"});
    assert.equal(reply.ok, true, reply.error);
    assert.deepEqual(marked(h), []);
    await open(h, page("three"));
    await pass(h, 500);
    assert.deepEqual(marked(h), ["three"], "a later auto-save marks only the new tab");
    await remove(...opened);
    await pass(h, 20000);
    assert.deepEqual(urls(h), [...SAVED, "one", "two", "three"], method);
  }
  const {h} = await withAutoSaved(["one"]);
  await h.request("context.park", {windowId: windowOf(h)});
  assert.deepEqual(urls(h), [...SAVED, "one"]);
  assert.deepEqual(marked(h), []);
});

test("closing auto-saved tabs one by one keeps the last, whose closing closes the window", async () => {
  const contexts = {work: {id: "work", name: "Work", tabs: [{...tab("only", null, {active: true}), autoSaved: true}]}};
  const {h, opened, remove} = await withAutoSaved(["one", "two"], {contexts});
  await close(h, "only");
  await pass(h, 700);
  await remove(opened[0]);
  await pass(h, 700);
  assert.deepEqual(urls(h), ["two"]);
  await remove(opened[1]);
  assert.equal(windowOf(h), undefined);
  await pass(h, 20000);
  assert.deepEqual(urls(h), ["two"]);
});

test("tabs that close right before their window stay saved: closing the window can be what closed them", async () => {
  const {h, opened, remove} = await withAutoSaved(["one", "two"]);
  await remove(opened[0]);
  await pass(h, 300);
  await closeWindow(h);
  await pass(h, 20000);
  assert.deepEqual(urls(h), [...SAVED, "one", "two"]);

  // Firefox can report the tabs of a closing window as if they closed one by one.
  const all = await withAutoSaved(["one", "two"]);
  for (const {id} of all.h.firefox.windowTabs(windowOf(all.h))) await all.remove(id);
  await pass(all.h, 20000);
  assert.deepEqual(urls(all.h), [...SAVED, "one", "two"]);
});

test("Close selected and Close group on the whole window keep the auto-saved tabs", async () => {
  const {h} = await withAutoSaved(["one"]);
  const windowId = windowOf(h);
  const tabIds = (await h.request("tree.get", {windowId})).result.map(node => node.id);
  assert.equal((await h.request("tab.close", {windowId, tabIds})).result.closed, 6);
  await pass(h, 20000);
  assert.deepEqual(urls(h), [...SAVED, "one"]);
});

test("an auto-saved tab that the user did not close stays saved", async () => {
  const {h, opened} = await withAutoSaved(["crashed", "unloaded", "contained"], {
    enforceContainers: true,
    tabs: tree().map(node => ({...node, cookieStoreId: "firefox-default"})),
  });
  const [crashed, unloaded, contained] = opened;
  const windowId = windowOf(h);
  await h.firefox.browser.tabs.discard(unloaded);
  await update(h, unloaded, {discarded: true});
  // It is no longer there, and Firefox never said that it closed.
  h.firefox.tabs.delete(crashed);
  // The old tab closes when a tab in the container takes its place.
  const {cookieStoreId} = await h.firefox.browser.contextualIdentities.create({name: "Work", color: "blue", icon: "x"});
  const node = (await h.request("tree.get", {windowId})).result.find(item => item.tabId === contained);
  const reply = await h.request("tab.reopen-in-container", {windowId, tabIds: [node.id], containerId: cookieStoreId});
  assert.equal(reply.ok, true, reply.error);
  assert.equal(h.firefox.tabs.has(contained), false);
  await pass(h, 20000);
  assert.deepEqual(urls(h).sort(), [...SAVED, "crashed", "unloaded", "contained"].sort());
  assert.equal(stored(h).tabs.find(item => item.id === node.id).cookieStoreId, cookieStoreId);
});

test("Undo close branch and Reopen closed tab bring auto-saved tabs back, saved again", async () => {
  const {h, opened} = await withAutoSaved(["one", "two"]);
  const windowId = windowOf(h);
  const nodes = (await h.request("tree.get", {windowId})).result;
  const [one, two] = opened.map(id => nodes.find(node => node.tabId === id).id);
  await h.request("tab.reparent", {windowId, tabId: two, parentId: one});
  await pass(h, 500);
  await h.request("tab.close", {windowId, tabIds: [one], includeDescendants: true});
  await pass(h, 700);
  assert.deepEqual(urls(h), SAVED);
  assert.equal((await h.request("branch.undo")).result.restored, 2);
  await pass(h, 20000);
  assert.deepEqual(urls(h), [...SAVED, "one", "two"]);
  assert.equal(stored(h).tabs.at(-1).parentId, one);
  assert.deepEqual(marked(h), ["one", "two"]);

  await close(h, two);
  await pass(h, 700);
  assert.deepEqual(urls(h), [...SAVED, "one"]);
  assert.equal((await h.request("tab.closed.restore", {windowId, latest: true})).ok, true);
  h.firefox.events.tabs.onCreated.fire(structuredClone(native(h, two)));
  await pass(h, 20000);
  assert.deepEqual(urls(h), [...SAVED, "one", "two"]);
  assert.equal(stored(h).tabs.at(-1).parentId, one);

  // Reopened before the auto-save that would have dropped it.
  await close(h, two);
  await h.request("tab.closed.restore", {windowId, latest: true});
  h.firefox.events.tabs.onCreated.fire(structuredClone(native(h, two)));
  await pass(h, 20000);
  assert.deepEqual(urls(h), [...SAVED, "one", "two"]);
});

for (const way of ["Reopen Closed Window", "Undo close branch"]) {
  test(`${way} brings back a closed whole branch, and each tab is still auto-saved or the user's`, async () => {
    const tabs = [tab("root", null, {active: true}), tab("a", "root")];
    const {h} = await withAutoSaved([], {tabs});
    await open(h, page("new"), {openerTabId: native(h, "root").id});
    await pass(h, 500);
    // One more that no save has seen yet.
    await open(h, page("newer"), {openerTabId: native(h, "root").id});
    const closedId = windowOf(h);
    await h.request("tab.close", {windowId: closedId, tabIds: ["root"], includeDescendants: true});
    await pass(h, 20000);
    assert.deepEqual(urls(h), []);
    if (way === "Undo close branch") assert.equal((await h.request("branch.undo")).ok, true);
    else await h.firefox.browser.sessions.restore(`closed-window-${closedId}`);
    await pass(h, 30000);
    assert.deepEqual(urls(h), ["root", "a", "new", "newer"]);
    assert.deepEqual(marked(h), ["new", "newer"]);
    await close(h, "a");
    await close(h, stored(h).tabs[2].id);
    await pass(h, 700);
    assert.deepEqual(urls(h), ["root", "a", "newer"]);
  });
}

test("a window with auto-saved tabs that closes normally comes back with them, and they can still leave", async () => {
  const {h} = await withAutoSaved(["one", "two"]);
  const closedId = windowOf(h);
  await closeWindow(h);
  await h.firefox.browser.sessions.restore(`closed-window-${closedId}`);
  await pass(h, 30000);
  assert.deepEqual(urls(h), [...SAVED, "one", "two"]);
  assert.deepEqual(marked(h), ["one", "two"]);
  await close(h, stored(h).tabs.at(-1).id);
  await pass(h, 700);
  assert.deepEqual(urls(h), [...SAVED, "one"]);
});

test("the mark survives a stopped background; a tab closed just before it stopped stays saved", async () => {
  const {h, opened, remove} = await withAutoSaved(["one", "two"]);
  await remove(opened[0]);
  h.timers.length = 0;
  for (const group of Object.values(h.firefox.events)) for (const event of Object.values(group)) event.listeners = [];
  const again = {...h, ...loadBackground(h.firefox, {globals: h.globals})};
  await pass(again, 20000);
  assert.deepEqual(urls(h), [...SAVED, "one", "two"]);
  assert.deepEqual(marked(h), ["one", "two"]);
  await remove(opened[1]);
  await pass(again, 700);
  assert.deepEqual(urls(h), [...SAVED, "one"]);
});

test("a failed save does not forget that the user closed a tab", async () => {
  const {h, opened, remove} = await withAutoSaved(["one"]);
  const {storageSet} = h.firefox.fault;
  h.firefox.fault.storageSet = values => Boolean(values["contexts.v1"]);
  await remove(opened[0]);
  await pass(h, 1000);
  assert.deepEqual(urls(h), [...SAVED, "one"]);
  h.firefox.fault.storageSet = storageSet;
  await pass(h, 15000);
  assert.deepEqual(urls(h), SAVED);
});

test("a tab dragged to another context keeps the user's save, and a page in a tab saved empty is auto-saved", async () => {
  const contexts = {
    work: {id: "work", name: "Work", tabs: tree()},
    home: {
      id: "home",
      name: "Home",
      tabs: [tab("h", null, {active: true}), tab("empty", null, {url: "about:newtab", title: "New Tab"})],
    },
  };
  const h = await settled(setup({contexts, live: ["work", "home"]}));
  const {id: tabId, windowId: oldWindowId} = native(h, "b");
  h.firefox.events.tabs.onDetached.fire(tabId, {oldWindowId, oldPosition: 0});
  await h.firefox.browser.tabs.move(tabId, {windowId: windowOf(h, "home"), index: -1});
  await update(h, native(h, "empty").id, {url: page("first"), title: "First"});
  await pass(h, 700);
  assert.deepEqual(urls(h, "home"), ["h", "first", "b"]);
  assert.deepEqual(marked(h, "home"), ["first"]);
  await close(h, "b");
  await close(h, "empty");
  await pass(h, 700);
  assert.deepEqual(urls(h, "home"), ["h", "b"]);
});

test("the first pages of an empty context are auto-saved", async () => {
  const h = await settled(setup({contexts: {work: {id: "work", name: "Work", tabs: []}}, live: []}));
  const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
  const first = await open(h, page("first"), {windowId});
  await open(h, page("second"), {windowId});
  await pass(h, 30000);
  assert.deepEqual(marked(h), ["first", "second"]);
  await h.firefox.browser.tabs.remove(first.id);
  await pass(h, 700);
  assert.deepEqual(urls(h), ["second"]);
});

test("an auto-save saves the blank tab of an empty context once the user pins or folds it, however late (#412)", async () => {
  const actions = {
    "tab.pin": {pinned: true},
    "tab.fold": {folded: true},
  };
  for (const isNew of [true, false]) {
    for (const [method, params] of Object.entries(actions)) {
      for (const wait of [0, 1500, 4000, 60000]) {
        const what = `${isNew ? "new" : "reopened"}, ${method} after ${wait} ms`;
        const h = await settled(setup({contexts: {work: {id: "work", name: "Work", tabs: []}}, live: []}));
        const reply = isNew
          ? await h.request("context.create", {name: "Fresh"})
          : await h.request("context.open", {contextId: "work"});
        const {windowId, id = "work"} = reply.result;
        h.firefox.events.tabs.onCreated.fire(h.firefox.windowTabs(windowId)[0]);
        await pass(h, wait);
        assert.deepEqual(stored(h, id).tabs, [], what);
        const [blank] = (await h.request("tree.get", {windowId})).result;
        await h.request(method, {windowId, tabId: blank.id, ...params});
        await pass(h, 8000);
        assert.deepEqual(ids(h, id), [blank.id], what);
        // Later changes are saved too, also those that leave the tab blank.
        const [other] = Object.keys(actions).filter(name => name !== method);
        await h.request(other, {windowId, tabId: blank.id, ...actions[other]});
        await pass(h, 8000);
        const fields = () => stored(h, id).tabs.map(({note, pinned, folded}) => [note, pinned, folded]);
        assert.deepEqual(fields(), [["", true, true]], what);
        await h.request("tab.note.set", {windowId, tabId: blank.id, note: "Later"});
        await pass(h, 8000);
        assert.deepEqual(fields(), [["Later", true, true]], what);
      }
    }
  }
});

test("an auto-save does not look at a window that returns to its saved tabs (#432)", async () => {
  const h = await settled(setup({reopenedPagesLoad: true}));
  const older = windowOf(h);
  await closeWindow(h, older);
  await pass(h, 20000);
  await h.firefox.browser.sessions.restore(`closed-window-${older}`);
  await h.idle();
  const windowId = windowOf(h);
  // As while its pages load.
  h.run(`waitForWindow(${windowId}, "work", true)`);
  assert.ok(stored(h).tabs.length > 1);
  let reads = 0;
  for (const [area, name] of [
    [h.firefox.browser.storage.local, "get"],
    [h.firefox.browser.tabs, "query"],
    [h.firefox.browser.windows, "getAll"],
  ]) {
    const read = area[name];
    area[name] = (...args) => {
      reads++;
      return read(...args);
    };
  }
  await h.run(`saveOpenContexts([${windowId}])`);
  assert.ok(reads <= 2, `${reads} reads`);
});

test("an empty tab that was opened and closed does not stay saved", async () => {
  const h = await settled(setup());
  const blank = await open(h, "about:newtab");
  await pass(h, 500);
  assert.equal(ids(h).length, 6);
  await h.firefox.browser.tabs.remove(blank.id);
  await open(h, page("new"));
  await pass(h, 500);
  assert.deepEqual(urls(h), ["root", "a", "a1", "b", "other", "new"]);
});

test("a window that is closing is not saved, also when it starts to close while it is read", async () => {
  const h = await settled(setup());
  const before = structuredClone(stored(h));
  await open(h, page("new"));
  const windowId = windowOf(h);
  // Firefox closes the tabs of a window one after another.
  const closing = h.firefox.windowTabs(windowId);
  for (const {id} of closing.slice(0, 4)) {
    h.firefox.tabs.delete(id);
    h.firefox.events.tabs.onRemoved.fire(id, {windowId, isWindowClosing: true});
  }
  await update(h, closing[4].id, {title: "Still here", url: page("still")});
  await pass(h, 20000);
  assert.deepEqual(stored(h), before);
  assert.equal(h.writes.length, 0);

  const other = await settled(setup());
  await open(other, page("new"));
  const {query} = other.firefox.browser.tabs;
  let closed = false;
  other.firefox.browser.tabs.query = async info => {
    const tabs = await query(info);
    if (info.windowId === windowOf(other) && !closed) {
      closed = true;
      await closeWindow(other);
      other.firefox.events.windows.onRemoved.fire(info.windowId);
    }
    return tabs;
  };
  await pass(other, 20000);
  assert.equal(closed, true);
  assert.deepEqual(stored(other).tabs, before.tabs);
});

test("a closed branch that was the whole window stays closed, and its undo works, with a save still waiting (#160)", async () => {
  const tabs = tree().filter(node => node.id !== "other");
  const h = await settled(setup({tabs}));
  await open(h, page("new"), {openerTabId: native(h, "root").id});
  const reply = await h.request("tab.close", {windowId: windowOf(h), tabIds: ["root"], includeDescendants: true});
  assert.equal(reply.result.closed, 5);
  await pass(h, 20000);
  assert.deepEqual(stored(h).tabs, []);
  assert.equal((await h.request("branch.undo")).ok, true);
  await pass(h, 20000);
  assert.deepEqual(urls(h), ["root", "a", "a1", "b", "new"]);
});

test("undo close branch puts a branch back that closed before an auto-save", async () => {
  const h = await settled(setup());
  await h.request("tab.close", {windowId: windowOf(h), tabIds: ["a"], includeDescendants: true});
  await open(h, page("new"));
  await pass(h, 20000);
  const reply = await h.request("branch.undo");
  assert.equal(reply.result.restored, 2, reply.error);
  await pass(h, 20000);
  assert.deepEqual(ids(h).slice(0, 5), ["root", "a", "a1", "b", "other"]);
  assert.equal(new Set(ids(h)).size, 6);
});

test("no save of a window that comes back has less than the context had", async () => {
  const h = await settled(setup({reopenedPagesLoad: true}));
  await h.request("group.create", {windowId: windowOf(h), tabIds: ["other"], title: "Trip", color: "red"});
  await pass(h, 500);
  const before = structuredClone(stored(h));
  const pages = context => shape(context).map(node => ({...node, groupId: Boolean(node.groupId)}));
  assert.equal(pages(before).at(-1).groupId, true);
  const closedId = windowOf(h);
  await closeWindow(h);
  h.firefox.events.windows.onRemoved.fire(closedId);
  h.writes.length = 0;
  delete h.firefox.storage["closedGroups.v1"];
  await h.firefox.browser.sessions.restore(`closed-window-${closedId}`);
  const [root, ...rest] = h.firefox.windowTabs(windowOf(h));
  for (const {id} of rest) h.firefox.tabs.delete(id);
  // Only the selected tab is back, without its page. A tab of another site opens beside it.
  const beside = await open(h, page("beside"));
  h.firefox.tabs.get(beside.id).index = 9;
  await pass(h, 700);
  const known = ({tabs}) => pages({tabs: tabs.filter(node => before.tabs.some(({id}) => id === node.id))});
  assert.equal(root.url, "about:blank");
  assert.deepEqual(known(stored(h)), pages(before));
  // The others follow, their group later.
  for (const item of rest) {
    h.firefox.tabs.set(item.id, item);
    h.firefox.events.tabs.onCreated.fire(structuredClone(item));
  }
  h.firefox.finishLoading();
  await pass(h, 700);
  const group = await h.firefox.browser.tabs.group({tabIds: [native(h, "other").id]});
  await h.firefox.browser.tabGroups.update(group, {title: "Trip", color: "red"});
  await pass(h, 20000);
  assert.ok(h.writes.length);
  for (const write of h.writes) assert.deepEqual(known(write.work), pages(before));
  assert.equal(stored(h).groups[0].id, group);
});

test("two windows of one context are both saved, each tab once", async () => {
  const h = await settled(setup());
  const second = h.firefox.openWindow([{url: page("second"), active: true}], {contextId: "work"});
  await open(h, page("beside"), second);
  await open(h, page("new"));
  await pass(h, 500);
  assert.equal(h.writes.length, 1);
  assert.deepEqual(urls(h).sort(), ["a", "a1", "b", "beside", "new", "other", "root", "second"]);
  assert.equal(stored(h).tabs.filter(node => node.active).length, 1);
  await pass(h, 20000);
  h.writes.length = 0;
  for (const windowId of [windowOf(h), second.windowId]) {
    h.firefox.events.tabs.onMoved.fire(0, {windowId, fromIndex: 0, toIndex: 0});
  }
  await pass(h, 60000);
  assert.ok(h.writes.length <= 1, "they do not overwrite each other again and again");
});

test("a window that Firefox reopens beside its context's open window does not overwrite that one's pages", async () => {
  const h = await settled(setup());
  const closedId = windowOf(h);
  await closeWindow(h);
  await h.request("context.open", {contextId: "work"});
  const opened = windowOf(h);
  await update(h, native(h, "b").id, {url: page("newer"), title: "Newer"});
  await h.firefox.browser.sessions.restore(`closed-window-${closedId}`);
  await pass(h, 700);
  const reopened = [...h.firefox.windows.values()].findLast(win => win.contextId === "work").id;
  assert.notEqual(reopened, opened);
  await open(h, page("beside"), {windowId: reopened});
  await pass(h, 20000);
  assert.deepEqual(urls(h), ["root", "a", "a1", "newer", "other", "beside"]);
});

// Firefox lists a parked window among its closed ones too.
function parkedWindowsReopen(h) {
  h.firefox.browser.windows.remove = async windowId => {
    await closeWindow(h, windowId);
    h.firefox.events.windows.onRemoved.fire(windowId);
  };
}
async function reopenWindow(h, windowId) {
  h.firefox.clock.advance(10);
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await Promise.race([h.idle(), h.control?.stopped].filter(Boolean));
  return Math.max(...h.firefox.windows.keys());
}
const nodeOf = (h, id) => stored(h).tabs.find(node => node.id === id);
async function ask(h, method, params) {
  h.firefox.clock.advance(10);
  const reply = await h.request(method, params);
  assert.equal(reply.ok, true, reply.error);
  return reply.result;
}

for (const closing of ["parked", "closed normally"]) {
  test(`a window that comes back keeps the name, note and address its context got since it was ${closing}`, async () => {
    const h = await settled(setup({reopenedPagesLoad: true}));
    parkedWindowsReopen(h);
    const older = windowOf(h);
    if (closing === "parked") await ask(h, "context.park", {windowId: older});
    else await h.firefox.browser.windows.remove(older);
    await ask(h, "tab.name.set", {contextId: "work", tabId: "b", name: "Bee"});
    await ask(h, "tab.note.set", {contextId: "work", tabId: "root", note: "Honey"});
    await reopenWindow(h, older);
    h.firefox.finishLoading();
    await pass(h, 20000);
    assert.equal(nodeOf(h, "b").label, "Bee");
    assert.equal(nodeOf(h, "b").title, "Bee");
    assert.equal(nodeOf(h, "root").note, "Honey");
    assert.equal(nodeOf(h, "a").note, "Two bikes");

    // What the user changes there counts, also back to what it was.
    const windowId = windowOf(h);
    await ask(h, "tab.note.set", {windowId, tabId: "root", note: "Wax"});
    await pass(h, 700);
    assert.equal(nodeOf(h, "root").note, "Wax");
    await ask(h, "tab.note.set", {windowId, tabId: "root", note: ""});
    await pass(h, 700);
    assert.equal(nodeOf(h, "root").note, "");
    assert.equal(nodeOf(h, "b").label, "Bee");
    // A second return is as old as the first.
    await h.firefox.browser.windows.remove(windowId);
    await reopenWindow(h, windowId);
    await pass(h, 20000);
    assert.equal(nodeOf(h, "b").label, "Bee");
  });
}

test("an older window does not bring back older addresses, also when the newer window closes first", async () => {
  for (const both of [false, true]) {
    const h = await settled(setup({reopenedPagesLoad: true}));
    parkedWindowsReopen(h);
    const older = windowOf(h);
    await ask(h, "context.park", {windowId: older});
    await ask(h, "context.open", {contextId: "work"});
    await pass(h, 700);
    const newer = windowOf(h);
    if (both) await reopenWindow(h, older);
    if (both) await pass(h, 12000);
    for (const id of ["root", "b"]) {
      const {id: tabId} = h.firefox.windowTabs(newer).find(item => item.metadata.id === id);
      await update(h, tabId, {url: page(`new-${id}`), title: `New ${id}`});
    }
    await pass(h, 700);
    if (both) await h.firefox.browser.windows.remove(newer);
    else await ask(h, "context.park", {windowId: newer});
    if (!both) await reopenWindow(h, older);
    h.firefox.finishLoading();
    await open(h, page("later"));
    await pass(h, 20000);
    assert.deepEqual(urls(h), ["new-root", "a", "a1", "new-b", "other", "later"]);
    assert.equal(nodeOf(h, "b").title, "New b");
    const later = stored(h).tabs.at(-1);
    await update(h, native(h, "b").id, {url: page("changed"), title: "Changed"});
    await update(h, native(h, later.id).id, {url: page("latest"), title: "Latest"});
    await pass(h, 6000);
    // Firefox doesn't tell whether the user or the page changed an address. The window's own tabs are followed.
    assert.deepEqual(urls(h), ["new-root", "a", "a1", "new-b", "other", "latest"]);
    // An explicit save takes the window as it is, and from then on it is the context's.
    await ask(h, "context.save", {windowId: windowOf(h)});
    assert.deepEqual(urls(h), ["root", "a", "a1", "changed", "other", "latest"]);
    await update(h, native(h, "a").id, {url: page("a-next"), title: "Next"});
    await pass(h, 6000);
    assert.equal(nodeOf(h, "a").url, page("a-next"));
  }
});

test("an older window that comes back changes nothing of what the context has, in any field", async () => {
  const h = await settled(setup({enforceContainers: true, tabs: tree().map(({cookieStoreId: _, ...node}) => node)}));
  parkedWindowsReopen(h);
  const olderId = windowOf(h);
  const {cookieStoreId} = await h.firefox.browser.contextualIdentities.create({name: "W", color: "red", icon: "x"});
  const run = (method, params) => ask(h, method, {windowId: windowOf(h), ...params});
  await run("group.create", {tabIds: ["other"], title: "Trip", color: "red"});
  await pass(h, 700);
  await run("context.park");
  const before = structuredClone(stored(h));

  // The context goes on in another window, where every field of a tab changes.
  await ask(h, "context.open", {contextId: "work"});
  await pass(h, 700);
  await run("tab.name.set", {tabId: "a1", name: "Bee"});
  await run("tab.note.set", {tabId: "b", note: "Honey"});
  await run("tab.fold", {tabId: "a", folded: false});
  await run("tab.reparent", {tabId: "a1", parentId: "root"});
  await run("tab.reopen-in-container", {tabIds: ["b"], containerId: cookieStoreId});
  await run("tab.place", {tabId: "a", targetId: "b", position: "after"});
  await run("group.update", {groupId: native(h, "other").groupId, title: "Journey", color: "blue"});
  await update(h, native(h, "b").id, {url: page("newer"), title: "Newer"});
  await run("tab.pin", {tabIds: ["root"], pinned: true});
  await h.firefox.browser.tabs.update(native(h, "b").id, {active: true});
  for (const [index, id] of ["root", "a", "a1", "b", "other"].entries()) {
    native(h, id).metadata.openedAt = index + 1;
    native(h, id).metadata.lastUsedAt = index + 100;
  }
  h.run("tabNodeCache.clear()");
  await run("context.park");
  // A field that some later version adds.
  const saved = h.firefox.storage["contexts.v1"].work;
  saved.later = {kept: true};
  for (const node of saved.tabs) node.later = node.id;
  const after = structuredClone(saved);
  const fields = new Set(after.tabs.flatMap(node => Object.keys(node)));
  const older = new Map(before.tabs.map(node => [node.id, node]));
  for (const field of fields) {
    if (field === "id") continue;
    const differs = node => JSON.stringify(node[field] ?? null) !== JSON.stringify(older.get(node.id)[field] ?? null);
    assert.ok(after.tabs.some(differs), `this test must change "${field}", so that it can tell which window won`);
  }

  // In the older window, pages load and change by themselves, the user goes through it and opens a tab.
  const windowId = await reopenWindow(h, olderId);
  await pass(h, 700);
  for (const {id, url} of h.firefox.windowTabs(windowId)) {
    await h.firefox.browser.tabs.update(id, {active: true});
    h.firefox.events.tabs.onActivated.fire({windowId, tabId: id});
    await update(h, id, {status: "loading"});
    await update(h, id, {url: `${url}-login`, title: "Please log in", status: "complete"});
    await pass(h, 700);
  }
  for (const {id, groupId} of h.firefox.windowTabs(windowId)) {
    if (!groupId) await update(h, id, {pinned: true});
    h.firefox.events.tabs.onMoved.fire(id, {windowId, fromIndex: 1, toIndex: 0});
  }
  await open(h, page("new"), {windowId});
  await pass(h, 30000);
  const {tabs, savedAt: _, ...rest} = structuredClone(stored(h));
  const {tabs: savedTabs, savedAt: __, ...savedRest} = after;
  assert.deepEqual(rest, savedRest);
  assert.deepEqual(
    tabs.filter(node => node.id !== tabs.find(item => item.url === page("new")).id),
    savedTabs,
  );
  assert.equal(tabs.length, savedTabs.length + 1);
});

test("a tree that a tool changed while the context was parked stays when its window comes back", async () => {
  const h = await settled(setup());
  parkedWindowsReopen(h);
  const windowId = windowOf(h);
  await ask(h, "context.park", {windowId});
  h.firefox.clock.advance(1000);
  const items = structuredClone(h.firefox.storage["contexts.v1"]);
  items.work.tabs[4].parentId = "b";
  items.work.savedAt = new Date(h.firefox.clock.now()).toISOString();
  await h.firefox.browser.storage.local.set({"contexts.v1": items});
  await reopenWindow(h, windowId);
  await pass(h, 20000);
  assert.deepEqual(stored(h), items.work);
});

test("a parked note stays when another window of the context has an earlier one", async () => {
  const h = await settled(setup());
  parkedWindowsReopen(h);
  const older = windowOf(h);
  await ask(h, "context.park", {windowId: older});
  const {windowId: newer} = await ask(h, "context.open", {contextId: "work"});
  await pass(h, 700);
  await ask(h, "tab.note.set", {windowId: newer, tabId: "a", note: "One"});
  await pass(h, 700);
  const reopened = await reopenWindow(h, older);
  await pass(h, 700);
  await ask(h, "tab.note.set", {windowId: reopened, tabId: "b", note: "Earlier"});
  await pass(h, 700);
  assert.equal(nodeOf(h, "b").note, "", "the current window has this tab open");
  await ask(h, "tab.note.set", {windowId: newer, tabId: "b", note: "Later"});
  await ask(h, "context.park", {windowId: newer});
  await open(h, page("new"), {windowId: reopened});
  await pass(h, 20000);
  assert.equal(nodeOf(h, "b").note, "Later");
  // With the current window gone, a note that the user changes in the older one is saved.
  await ask(h, "tab.note.set", {windowId: reopened, tabId: "a", note: "Two"});
  await pass(h, 700);
  assert.equal(nodeOf(h, "a").note, "Two");
  assert.equal(nodeOf(h, "b").note, "Later");
});

// The window is still the context's current one: a page and an arrangement in its old tabs are saved.
async function isFollowed(h, windowId, message, id = "work") {
  const [first] = h.firefox.windowTabs(windowId).filter(item => item.metadata && item.url !== "about:blank");
  const url = page(`followed-${windowId}`);
  await update(h, first.id, {url, title: "Followed", status: "complete"});
  await pass(h, 6000);
  const node = stored(h, id).tabs.find(item => item.id === first.metadata.id);
  assert.equal(node?.url, url, message);
}

const STOPS = {
  "an auto-save": async (h, windowId) => {
    await open(h, page("new"), {windowId});
    await pass(h, 700);
  },
  "a note and an auto-save": async (h, windowId) => {
    await h.request("tab.note.set", {windowId, tabId: "b", note: "Honey"});
    await pass(h, 700);
  },
  "an explicit save": (h, windowId) => h.request("context.save", {windowId}),
  parking: (h, windowId) => h.request("context.park", {windowId}),
  "parking and opening": async (h, windowId) => {
    await h.request("context.park", {windowId});
    await h.request("context.open", {contextId: "work"});
  },
  switching: (h, windowId) => h.request("context.switch", {windowId, contextId: "home"}),
  "moving a tab to another context": (h, windowId) =>
    h.request("tab.move", {windowId, contextId: "home", tabIds: ["b"]}),
  "Close branch and its undo": async (h, windowId) => {
    await h.request("tab.close", {windowId, tabIds: ["a"], includeDescendants: true});
    await h.request("branch.undo");
  },
  "Close branch on the whole window and its undo": async (h, windowId) => {
    const {result} = await h.request("tree.get", {windowId});
    await h.request("tab.close", {windowId, tabIds: result.map(node => node.id), includeDescendants: true});
    await h.request("branch.undo");
  },
  "reopening a tab in a container": async (h, windowId) => {
    const {cookieStoreId} = await h.firefox.browser.contextualIdentities.create({name: "W", color: "red", icon: "x"});
    await h.request("tab.reopen-in-container", {windowId, tabIds: ["a1"], containerId: cookieStoreId});
  },
};
for (const [name, act] of Object.entries(STOPS)) {
  test(`a background that stops after any write of ${name} keeps the windows current, and loses no tab`, async () => {
    let stops = 0;
    for (let count = 1; ; count++) {
      const tabs = tree().map(node => ({...node, parentId: node.id === "root" ? null : (node.parentId ?? "root")}));
      const contexts = {
        work: {id: "work", name: "Work", tabs},
        home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
      };
      let h = await settled(setup({contexts}));
      parkedWindowsReopen(h);
      h = await restart(h, count);
      await Promise.race([act(h, windowOf(h)), h.control.stopped]);
      if (!h.control.isStopped) await Promise.race([pass(h, 700), h.control.stopped]);
      const {isStopped} = h.control;
      h = await restart(h);
      await pass(h, 30000);
      const saved = [...ids(h), ...ids(h, "home")];
      const emptied = (h.firefox.storage["emptiedContexts.v1"] ?? []).flatMap(item => item.tabs.map(node => node.id));
      for (const {id} of [...tabs, {id: "h"}]) assert.ok([...saved, ...emptied].includes(id), `${id}, stop ${count}`);
      for (const {id: windowId, contextId} of [...h.firefox.windows.values()]) {
        if (contextId) await isFollowed(h, windowId, `window ${windowId} after stop ${count}`, contextId);
      }
      if (!isStopped) break;
      stops++;
    }
    assert.ok(stops >= 2, `${stops} stops`);
  });
}

test("after a crash, a window that Firefox restores some seconds old is still current; a parked context is not changed", async () => {
  const h = await settled(setup());
  const windowId = windowOf(h);
  const file = sessionFile(h);
  await update(h, native(h, "b").id, {url: page("latest"), title: "Latest"});
  await open(h, page("new"));
  await pass(h, 700);
  file();
  const again = await restart(h);
  await pass(again, 700);
  assert.ok(urls(h).includes("new"), "a tab that Firefox lost stays saved");
  await isFollowed(again, windowId);

  // The same with a context that was parked in those seconds: Firefox restores its window.
  const parked = await settled(setup());
  const older = windowOf(parked);
  const [win, tabs] = [parked.firefox.windows.get(older), parked.firefox.windowTabs(older)].map(value =>
    structuredClone(value),
  );
  await update(parked, native(parked, "b").id, {url: page("latest"), title: "Latest"});
  await ask(parked, "context.park", {windowId: older});
  const before = structuredClone(stored(parked));
  parked.firefox.windows.set(older, win);
  for (const item of tabs) parked.firefox.tabs.set(item.id, item);
  await pass(await restart(parked), 20000);
  assert.deepEqual(stored(parked), before);
});

for (const [how, saveIt] of Object.entries({
  "naming its window again": (h, windowId) => ask(h, "context.bind", {windowId, name: "Work"}),
  "a save": (h, windowId) => ask(h, "context.save", {windowId}),
  "Move to…": (h, windowId) => ask(h, "tab.move", {windowId, contextId: "home", tabIds: ["other"]}),
})) {
  test(`what the user saved with ${how} stays after a crash that brings back an older window`, async () => {
    const contexts = {
      work: {id: "work", name: "Work", tabs: tree()},
      home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
    };
    let h = await settled(setup({contexts, live: ["work", "home"]}));
    const windowId = windowOf(h);
    const file = sessionFile(h);
    await ask(h, "tab.note.set", {windowId, tabId: "b", note: "Honey"});
    await ask(h, "tab.name.set", {windowId, tabId: "a", name: "Bee"});
    await ask(h, "tab.reparent", {windowId, tabId: "a1", parentId: "b"});
    await ask(h, "tab.place", {windowId, tabId: "a", targetId: "b", position: "after"});
    await ask(h, "tab.pin", {windowId, tabIds: ["root"], pinned: true});
    await saveIt(h, windowId);
    const before = structuredClone(stored(h));
    file();
    h = await restart(h);
    await open(h, page("new"), {windowId});
    await ask(h, "tab.note.set", {windowId, tabId: "b", note: "Wax"});
    await pass(h, 20000);
    const kept = stored(h).tabs.filter(node => before.tabs.some(({id}) => id === node.id));
    assert.deepEqual(
      kept,
      before.tabs.map(node => (node.id === "b" ? {...node, note: "Wax"} : node)),
    );
    assert.ok(urls(h).includes("new"), "new tabs and notes are still saved");
    // Saving it again makes the window the current one.
    await ask(h, "context.save", {windowId});
    await isFollowed(h, windowId);
  });
}

test("Move to… out of an older window, or into one, changes nothing else in the saved context (#354)", async () => {
  const contexts = {
    work: {id: "work", name: "Work", tabs: tree()},
    home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
  };
  for (const [from, to, id] of [
    ["work", "home", "other"],
    ["home", "work", "h"],
  ]) {
    const h = await settled(setup({contexts, live: ["work", "home"]}));
    parkedWindowsReopen(h);
    const older = windowOf(h);
    await open(h, page("spare"), {windowId: windowOf(h, "home")});
    await ask(h, "context.park", {windowId: older});
    // The context goes on in another window.
    await ask(h, "context.open", {contextId: "work"});
    const newer = windowOf(h);
    const change = (method, params) => ask(h, method, {windowId: newer, ...params});
    await change("tab.note.set", {tabId: "b", note: "Honey"});
    await change("tab.name.set", {tabId: "a", name: "Bee"});
    await change("tab.reparent", {tabId: "a1", parentId: "b"});
    await change("tab.place", {tabId: "a", targetId: "b", position: "after"});
    await change("tab.pin", {tabIds: ["root"], pinned: true});
    await ask(h, "context.park", {windowId: newer});
    const before = structuredClone(stored(h));
    const windowId = await reopenWindow(h, older);
    await pass(h, 700);
    const {url} = native(h, id);
    await ask(h, "tab.move", {windowId: windowOf(h, from), contextId: to, tabIds: [id]});
    for (const wait of [0, 20000]) {
      await pass(h, wait);
      const kept = stored(h).tabs.filter(node => node.id !== id);
      assert.deepEqual(
        kept,
        before.tabs.filter(node => node.id !== id),
        `from ${from}`,
      );
      assert.deepEqual([ids(h, from).includes(id), ids(h, to).includes(id)], [false, true]);
      assert.equal(marked(h, to).includes(url.replace("https://example.com/", "")), false, "the user put it there");
    }
    assert.ok(windowId);
  }
});

test("Move to… keeps the saved tabs that aren't open, and what auto-save had saved can still leave (#354)", async () => {
  const {h, opened, remove} = await withAutoSaved(["one", "two"], {
    contexts: {
      work: {id: "work", name: "Work", tabs: tree()},
      home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true}), tab("h2")]},
    },
    live: ["work", "home"],
  });
  const windowId = windowOf(h);
  await close(h, "b", "h2");
  await ask(h, "tab.move", {windowId, contextId: "home", tabIds: ["other"]});
  assert.deepEqual(urls(h), ["root", "a", "a1", "b", "one", "two"]);
  assert.deepEqual(urls(h, "home").sort(), ["h", "h2", "other"]);
  assert.deepEqual([marked(h), marked(h, "home")], [["one", "two"], []]);
  await remove(opened[0]);
  await pass(h, 700);
  assert.deepEqual(urls(h), ["root", "a", "a1", "b", "two"]);
  // With every open tab gone, those that weren't open stay too.
  const left = (await ask(h, "tree.get", {windowId})).map(node => node.id);
  await ask(h, "tab.move", {windowId, contextId: "home", tabIds: left});
  assert.deepEqual(
    stored(h)
      .tabs.filter(node => node.url !== "about:blank")
      .map(node => node.id),
    ["b"],
  );
});

test("a tab that the user moved from under a closed parent stays where it is, also in a new window", async () => {
  const tabs = [tab("root", null, {active: true}), tab("a", "root"), tab("x", "a"), tab("other")];
  const h = await settled(setup({tabs}));
  parkedWindowsReopen(h);
  await ask(h, "context.park", {windowId: windowOf(h)});
  const {windowId} = await ask(h, "context.open", {contextId: "work"});
  await pass(h, 1000);
  await close(h, "a");
  await ask(h, "tab.reparent", {windowId, tabId: "x", parentId: null});
  await ask(h, "tab.reparent", {windowId, tabId: "root", parentId: "x"});
  await pass(h, 1000);
  await closeWindow(h, windowId);
  const parents = Object.fromEntries(stored(h).tabs.map(node => [node.id, node.parentId]));
  assert.equal(parents.x, null);
  assert.equal(parents.root, "x");
  assert.deepEqual(ids(h).sort(), ["a", "other", "root", "x"]);
  await ask(h, "tab.close", {contextId: "work", tabIds: ["other"]});
  assert.deepEqual(ids(h).sort(), ["a", "root", "x"]);
});

test("withoutLoops moves the first tab of each loop to the top level, and nothing else", () => {
  const h = loadBackground(createFirefox());
  const run = tabs => structuredClone(h.call("withoutLoops", tabs)).map(({id, parentId}) => `${id}<${parentId ?? ""}`);
  const nodes = text => text.split(" ").map(item => tab(item.split("<")[0], item.split("<")[1] || null));
  assert.deepEqual(run(nodes("a< b<a c<b d<gone")), ["a<", "b<a", "c<b", "d<gone"]);
  assert.deepEqual(run(nodes("in<b a<c b<a c<b self<self x<y y<x")), [
    "in<b",
    "a<",
    "b<a",
    "c<b",
    "self<",
    "x<",
    "y<x",
  ]);
  for (let seed = 1; seed <= 500; seed++) {
    const pick = random(seed);
    const count = 1 + pick(12);
    const tabs = Array.from({length: count}, (_, i) => tab(`t${i}`, pick(4) ? `t${pick(count)}` : null));
    const fixed = structuredClone(h.call("withoutLoops", tabs));
    assert.deepEqual(
      fixed.map(node => node.id),
      tabs.map(node => node.id),
    );
    const parents = new Map(fixed.map(node => [node.id, node.parentId]));
    for (const {id} of fixed) {
      let steps = 0;
      for (let parent = parents.get(id); parent; parent = parents.get(parent))
        assert.ok(steps++ < count, `seed ${seed}`);
    }
    for (const name of ["descendantIds", "treeOrder", "pruneTree"]) {
      const args = {descendantIds: [tabs, ["t0"]], treeOrder: [tabs]}[name];
      const result = args ? h.call(name, ...args) : h.run(`pruneTree(${JSON.stringify(tabs)}, id => id !== "t0")`);
      if (name === "treeOrder") assert.equal(result.length, count, "no tab is lost");
      if (name === "pruneTree") assert.equal(result.length, count - 1);
    }
  }
});

test("saved trees that already have a loop stop nothing, lose no tab, and are stored without it", async () => {
  const looped = () => [
    tab("root", "x", {active: true}),
    tab("a", "root"),
    tab("x", "a"),
    tab("self", "self"),
    tab("other"),
  ];
  const all = ["a", "other", "root", "self", "x"];
  const setUp = async (options = {}) => {
    const contexts = {
      work: {id: "work", name: "Work", savedAt: "2026-01-01", tabs: looped()},
      home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
    };
    const h = await settled(setup({contexts, live: ["home"], ...options}));
    parkedWindowsReopen(h);
    return h;
  };
  const isSound = tabs => {
    const parents = new Map(tabs.map(node => [node.id, node.parentId]));
    for (const id of parents.keys()) {
      let steps = 0;
      for (let parent = parents.get(id); parent; parent = parents.get(parent)) assert.ok(steps++ < parents.size, id);
    }
  };
  const acts = {
    "context.list": {},
    "palette.tabs": {windowId: 1, all: true},
    "context.get": {contextId: "work"},
    "tab.note.set": {contextId: "work", tabId: "x", note: "N"},
    "context.rename": {contextId: "work", name: "Other"},
    "context.open": {contextId: "work"},
    "context.switch": {windowId: 1, contextId: "work"},
    "tab.move": {windowId: 1, contextId: "work", tabIds: ["h"]},
    "tab.close": {contextId: "work", tabIds: ["other"], includeDescendants: true},
    "context.archive": {contextId: "work"},
  };
  for (const [method, params] of Object.entries(acts)) {
    const h = await setUp();
    await ask(h, method, params);
    await pass(h, 20000);
    const items = {...h.firefox.storage["contexts.v1"], ...h.firefox.storage["archivedContexts.v1"]};
    const saved = items.work.tabs;
    const wanted = method === "tab.close" ? all.filter(id => id !== "other") : all;
    assert.deepEqual(
      saved
        .map(node => node.id)
        .filter(id => id !== "h")
        .sort(),
      wanted,
      method,
    );
    if (!["context.list", "palette.tabs", "context.get"].includes(method)) isSound(saved);
  }
  const archived = {work: {id: "work", name: "Work", archivedAt: 1, tabs: looped()}};
  const h = await setUp({contexts: {}, live: [], storage: {"archivedContexts.v1": archived}});
  assert.equal((await ask(h, "archive.list")).length, 1);
  await ask(h, "archive.restore", {contextId: "work", open: true});
  await pass(h, 20000);
  assert.deepEqual(ids(h).sort(), all);
  isSound(stored(h).tabs);

  // The records of a closed branch.
  const undo = await settled(
    setup({tabs: looped().map(node => ({...node, parentId: node.id === "root" ? null : "root"}))}),
  );
  const windowId = windowOf(undo);
  await ask(undo, "tab.close", {windowId, tabIds: ["root", "a", "x", "self", "other"], includeDescendants: true});
  const parents = new Map(looped().map(node => [node.id, node.parentId]));
  let changed = 0;
  for (const key of ["emptiedContexts.v1", "branchUndo.v1"]) {
    const value = undo.firefox.storage[key];
    for (const list of [value].flat().flatMap(item => [item?.tabs, item?.order])) {
      for (const node of list ?? []) {
        node.parentId = parents.get(node.id);
        changed++;
      }
    }
  }
  assert.ok(changed >= 10, "both records have a loop now");
  assert.deepEqual(stored(undo).tabs, []);
  await ask(undo, "branch.undo");
  await pass(undo, 20000);
  assert.deepEqual(ids(undo).sort(), all);
  isSound(stored(undo).tabs);
});

// Every call that the background makes, one after the other: the window closes right before that one.
const CLOSINGS = {
  "an auto-save": async h => {
    await update(h, native(h, "b").id, {url: page("latest"), title: "Latest"});
    await pass(h, 700);
  },
  "the first look at a window that came back": async (h, windowId) => {
    h.run(`savedWindows.delete(${windowId})`);
    h.firefox.events.tabs.onMoved.fire(0, {windowId, fromIndex: 0, toIndex: 0});
    await pass(h, 700);
  },
  "a save by the user": (h, windowId) => h.request("context.save", {windowId}),
  parking: (h, windowId) => h.request("context.park", {windowId}),
  "Move to…": (h, windowId) => h.request("tab.move", {windowId, contextId: "home", tabIds: ["other"]}),
  Switch: (h, windowId) => h.request("context.switch", {windowId, contextId: "parked"}),
};
for (const [name, act] of Object.entries(CLOSINGS)) {
  test(`a window that closes at any moment of ${name} is current when it comes back`, async () => {
    let moments = 0;
    for (let count = 1; ; count++) {
      const contexts = {
        work: {id: "work", name: "Work", tabs: tree()},
        home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
        parked: {id: "parked", name: "Parked", tabs: [tab("p1", null, {active: true}), tab("p2")]},
      };
      let h = await settled(setup({contexts, live: ["work", "home"]}));
      parkedWindowsReopen(h);
      const windowId = windowOf(h);
      let left = Infinity;
      h.beforeCall = async () => {
        if (--left) return;
        await h.firefox.browser.windows.remove(windowId);
      };
      h = await restart(h);
      await pass(h, 20000);
      left = count;
      await act(h, windowId);
      const isClosed = left <= 0;
      left = Infinity;
      await pass(h, 1000);
      if (!isClosed) break;
      moments++;
      const before = new Set(ids(h));
      for (const id of ["root", "a", "a1", "b"]) assert.ok(before.has(id), `${id} at call ${count}`);
      const reopened = await reopenWindow(h, windowId);
      await pass(h, 700);
      await isFollowed(h, reopened, `closed at call ${count}`);
    }
    assert.ok(moments >= 3, `${moments} moments`);
  });
}

test("a window that is older than its context says so until it is saved (#356)", async () => {
  const h = await settled(setup());
  parkedWindowsReopen(h);
  const first = windowOf(h);
  const listed = async windowId => {
    const {older, windowId: id} = (await ask(h, "context.list", {windowId})).find(context => context.id === "work");
    return {older, windowId: id};
  };
  assert.deepEqual(await listed(first), {older: false, windowId: first});
  await ask(h, "context.park", {windowId: first});
  assert.deepEqual(await listed(first), {older: false, windowId: null}, "no window");
  const {windowId: current} = await ask(h, "context.open", {contextId: "work"});
  await pass(h, 700);
  await ask(h, "tab.note.set", {windowId: current, tabId: "b", note: "Honey"});
  await pass(h, 700);
  const older = await reopenWindow(h, first);
  // At once, before an auto-save has looked at the window, and later.
  for (const time of [0, 700, 20000]) {
    await pass(h, time);
    assert.deepEqual(await listed(older), {older: true, windowId: older}, `${time} ms`);
    assert.deepEqual(await listed(current), {older: false, windowId: current}, `${time} ms`);
  }
  // The window that is parked is the latest one from then on, and the other one is older.
  await ask(h, "context.park", {windowId: older});
  assert.deepEqual(await listed(current), {older: true, windowId: current});
  const again = await reopenWindow(h, older);
  await pass(h, 700);
  assert.deepEqual(await listed(again), {older: false, windowId: again});
});

test("a window that comes back after an update from a version without window names does not say it is older (#356)", async () => {
  const before = await settled(setup());
  parkedWindowsReopen(before);
  const windowId = windowOf(before);
  await ask(before, "context.park", {windowId});
  // As 0.30.0 leaves it: neither the context nor its window has a name.
  delete stored(before).window;
  const {sessions} = before.firefox.browser;
  const {restore} = sessions;
  sessions.restore = async id => {
    const result = await restore(id);
    delete before.firefox.windows.get(result.window.id).values.contextWindow;
    return result;
  };
  const h = await restart(before);
  await pass(h, 20000);
  const reopened = await reopenWindow(h, windowId);
  const older = async () => (await ask(h, "context.list", {windowId: reopened}))[0].older;
  for (const time of [0, 700, 20000]) {
    await pass(h, time);
    assert.equal(await older(), false, `${time} ms`);
  }
});

// A context whose newest saved tab was opened in a window that is gone, and the older window without it.
async function olderWithout({live = ["work", "home"]} = {}) {
  const contexts = {
    work: {id: "work", name: "Work", note: "Plan", tabs: tree()},
    home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
  };
  const h = await settled(setup({contexts, live}));
  parkedWindowsReopen(h);
  const first = windowOf(h);
  await ask(h, "context.park", {windowId: first});
  const {windowId: newer} = await ask(h, "context.open", {contextId: "work"});
  await pass(h, 700);
  await open(h, page("later"), {windowId: newer, title: "Later"});
  await open(h, "about:blank", {windowId: newer, title: "New Tab"});
  await pass(h, 700);
  await closeWindow(h, newer);
  h.firefox.events.windows.onRemoved.fire(newer);
  const older = await reopenWindow(h, first);
  return {h, older, later: stored(h).tabs.find(node => node.url === page("later")).id};
}
const PARKINGS = {
  "context.park": older => ({windowId: older}),
  "context.switch": older => ({windowId: older, contextId: "home"}),
  "context.archive": () => ({contextId: "work", note: "Done"}),
};
for (const [method, params] of Object.entries(PARKINGS)) {
  test(`${method} of an older window asks before saved tabs that it doesn't have are lost (#423)`, async () => {
    // Before an auto-save has looked at the window, and after one.
    for (const wait of [0, 700]) {
      const {h, older, later} = await olderWithout();
      await pass(h, wait);
      const {drops} = (await ask(h, "context.list", {windowId: older})).find(context => context.id === "work");
      assert.deepEqual(drops, [{id: later, title: "Later"}], "the blank tab is no loss");
      const before = structuredClone(h.firefox.storage["contexts.v1"]);
      const windows = h.firefox.windows.size;
      for (const agreed of [undefined, [], ["b"]]) {
        const reply = await h.request(method, {...params(older), ...(agreed && {drops: agreed})});
        assert.equal(reply.code, "savedTabsNotOpen");
        assert.deepEqual(reply.params, ["1"]);
      }
      assert.deepEqual(h.firefox.storage["contexts.v1"], before, "nothing changed");
      assert.equal(h.firefox.windows.size, windows);
      assert.ok(h.firefox.windows.has(older));
      // And the window is still an older one.
      await update(h, native(h, "b").id, {url: page("old page"), title: "Old page"});
      await pass(h, 20000);
      assert.equal(nodeOf(h, "b").url, page("b"));

      await ask(h, method, {...params(older), drops: [later]});
      assert.equal(h.firefox.windows.has(older), false);
      const saved = method === "context.archive" ? h.firefox.storage["archivedContexts.v1"].work : stored(h);
      assert.deepEqual(
        saved.tabs.map(node => node.id),
        ["root", "a", "a1", "b", "other"],
      );
    }
  });
}

test("parking asks nothing when no saved tab would be lost, or in the context's current window (#423)", async () => {
  const listed = async (h, windowId) => (await ask(h, "context.list", {windowId})).find(({id}) => id === "work").drops;
  // The user closed saved tabs in the current window.
  const h = await settled(setup());
  const windowId = windowOf(h);
  await h.firefox.browser.tabs.remove(native(h, "other").id);
  await pass(h, 700);
  assert.ok(ids(h).includes("other"));
  assert.deepEqual(await listed(h, windowId), []);
  await ask(h, "context.park", {windowId});
  assert.ok(!ids(h).includes("other"));

  // An older window that has every saved tab, and one of its own.
  const both = await settled(setup());
  parkedWindowsReopen(both);
  const first = windowOf(both);
  await ask(both, "context.park", {windowId: first});
  await ask(both, "tab.note.set", {contextId: "work", tabId: "b", note: "Honey"});
  const older = await reopenWindow(both, first);
  await open(both, page("own"), {windowId: older});
  await pass(both, 700);
  assert.deepEqual(await listed(both, older), []);
  await ask(both, "context.park", {windowId: older});
});

test("naming an older window again changes only the name; naming the current one saves its tabs", async () => {
  const {h, older, later} = await olderWithout();
  for (const wait of [0, 700]) {
    await pass(h, wait);
    const before = structuredClone(stored(h).tabs);
    assert.ok(before.some(({id}) => id === later));
    await ask(h, "context.bind", {windowId: older, name: `Trip ${wait}`});
    assert.equal(stored(h).name, `Trip ${wait}`);
    assert.deepEqual(stored(h).tabs, before);
    assert.deepEqual(
      (await ask(h, "context.list", {windowId: older}))[0].drops.length,
      1,
      "it is still an older window",
    );
  }
  assert.equal((await h.request("context.save", {windowId: older})).code, "savedTabsNotOpen");
  assert.ok(ids(h).includes(later));
});

// A named window in which a tab was opened and saved. `lose` says how it goes from the window.
async function currentWithout(lose) {
  const h = await settled(setup());
  parkedWindowsReopen(h);
  const windowId = windowOf(h);
  const file = sessionFile(h);
  const {id: tabId} = await open(h, page("later"), {windowId, title: "Later"});
  await pass(h, 700);
  const {id} = stored(h).tabs.find(node => node.url === page("later"));
  const again = await lose(h, {file, tabId, windowId});
  await pass(again, 700);
  return {h: again, id, windowId: windowOf(again)};
}
const dropsOf = async (h, windowId) =>
  (await ask(h, "context.list", {windowId})).find(({id}) => id === "work").drops.map(({id}) => id);

test("parking asks about a saved tab that Firefox did not bring back after a crash, and can open it (#457)", async () => {
  const crash = async (h, {file}) => {
    file();
    return await restart(h);
  };
  for (const [method, params] of Object.entries(PARKINGS)) {
    const {h, id, windowId} = await currentWithout(crash);
    if (method === "context.switch")
      h.firefox.storage["contexts.v1"].home = {id: "home", name: "Home", tabs: [tab("h")]};
    assert.ok(!h.firefox.windowTabs(windowId).some(({url}) => url === page("later")));
    assert.deepEqual(await dropsOf(h, windowId), [id]);
    const before = structuredClone(stored(h));
    assert.equal((await h.request(method, params(windowId))).code, "savedTabsNotOpen");
    assert.deepEqual(stored(h), before);
    await ask(h, method, {...params(windowId), drops: [id]});
  }

  const {h, id, windowId} = await currentWithout(crash);
  assert.deepEqual(await ask(h, "context.open-missing", {windowId}), {opened: 1});
  await pass(h, 20000);
  assert.equal(native(h, id).url, page("later"));
  assert.equal(native(h, id).windowId, windowId);
  assert.deepEqual(await dropsOf(h, windowId), []);
  await update(h, native(h, id).id, {url: page("goes on"), title: "Goes on"});
  await pass(h, 700);
  assert.equal(nodeOf(h, id).url, page("goes on"));
  await ask(h, "context.park", {windowId});
  assert.ok(ids(h).includes(id));
});

test("parking also asks about a tab that the user had saved, when Firefox did not bring it back (#457)", async () => {
  const h = await settled(setup());
  const windowId = windowOf(h);
  const {id: tabId} = native(h, "other");
  // It goes without the event that the background gets when the user closes it.
  h.firefox.tabs.delete(tabId);
  const again = await restart(h);
  await pass(again, 700);
  assert.deepEqual(await dropsOf(again, windowId), ["other"]);
  assert.deepEqual(await ask(again, "context.open-missing", {windowId}), {opened: 1});
  assert.deepEqual(await dropsOf(again, windowId), []);

  // A window from before there was a list: nobody knows why the tab is missing.
  const old = await settled(setup());
  old.firefox.tabs.delete(native(old, "other").id);
  delete old.firefox.windows.get(windowOf(old)).values.closedTabs;
  const updatedNow = await restart(old);
  for (const wait of [0, 700, 20000]) {
    await pass(updatedNow, wait);
    assert.deepEqual(await dropsOf(updatedNow, windowOf(updatedNow)), [], `${wait} ms`);
  }
});

// 0.31.0 has auto-save, but its windows have no list of closed tabs, and a dragged tab that closes elsewhere stays saved.
const asFrom031 = async h => {
  for (const win of h.firefox.windows.values()) delete win.values?.closedTabs;
  return await restart(h);
};
test("after an update from 0.31.0, parking asks nothing about a tab that the user dragged out and closed (#457)", async () => {
  const h = await settled(setup());
  const windowId = windowOf(h);
  const {id: tabId} = await open(h, page("dragged"), {windowId});
  await pass(h, 700);
  const {id} = stored(h).tabs.find(node => node.url === page("dragged"));
  assert.equal(nodeOf(h, id).autoSaved, true);
  // It leaves without the note that this version makes.
  h.firefox.tabs.delete(tabId);
  const again = await asFrom031(h);
  for (const wait of [0, 700, 20000]) {
    await pass(again, wait);
    assert.ok(ids(again).includes(id), "it is still saved");
    assert.deepEqual(await dropsOf(again, windowId), [], `${wait} ms`);
  }
  const later = await restart(again);
  await pass(later, 20000);
  assert.deepEqual(await dropsOf(later, windowId), [], "also after a restart");

  // From then on, a tab that a crash loses is asked about.
  const {id: lostTab} = await open(later, page("lost"), {windowId});
  await pass(later, 700);
  const lost = stored(later).tabs.find(node => node.url === page("lost")).id;
  later.firefox.tabs.delete(lostTab);
  const crashed = await restart(later);
  await pass(crashed, 700);
  assert.deepEqual(await dropsOf(crashed, windowId), [lost]);
  await ask(crashed, "context.park", {windowId, drops: [lost]});
});

test("parking one of two windows of a context keeps the saved tabs that the other one shows, and asks nothing about them", async () => {
  for (const [method, params] of Object.entries(PARKINGS)) {
    for (const parksOlder of [true, false]) {
      if (method === "context.archive" && !parksOlder) continue;
      const contexts = {
        work: {id: "work", name: "Work", tabs: tree()},
        home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
      };
      const h = await settled(setup({contexts, live: ["work", "home"]}));
      parkedWindowsReopen(h);
      const first = windowOf(h);
      await ask(h, "context.park", {windowId: first});
      const {windowId: newer} = await ask(h, "context.open", {contextId: "work"});
      await pass(h, 700);
      await open(h, page("later"), {windowId: newer, title: "Later"});
      await pass(h, 700);
      const older = await reopenWindow(h, first);
      await pass(h, 700);
      await open(h, page("own"), {windowId: older, title: "Own"});
      await pass(h, 700);
      const windowId = parksOlder ? older : newer;
      const other = parksOlder ? "later" : "own";
      assert.deepEqual(await dropsOf(h, windowId), []);
      const before = stored(h).tabs.find(node => node.url === page(other));
      // The context's first window is the one that archiving takes.
      if (method === "context.archive") {
        await closeWindow(h, newer);
        h.firefox.events.windows.onRemoved.fire(newer);
        assert.deepEqual((await dropsOf(h, older)).length, 1, "nothing shows it any more");
        continue;
      }
      await ask(h, method, params(windowId));
      assert.deepEqual(
        stored(h).tabs.find(node => node.url === page(other)),
        before,
        `${method}, ${parksOlder ? "older" : "newer"}: ${other} stays saved as it was`,
      );
      assert.equal(new Set(ids(h)).size, ids(h).length);
      // The other window closes right after it.
      await closeWindow(h, parksOlder ? newer : older);
      await pass(h, 20000);
      assert.ok(urls(h).includes(other));
    }
  }
});

// Two windows of a context, both open: the newer one has the tab `later`, the older one `own`.
async function twoWindows({tabs = tree(), groups = [], later = {}} = {}) {
  const contexts = {
    work: {id: "work", name: "Work", tabs, ...(groups.length && {groups})},
    home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
  };
  const h = await settled(setup({contexts, live: ["home"]}));
  parkedWindowsReopen(h);
  const {windowId: first} = await ask(h, "context.open", {contextId: "work"});
  await pass(h, 700);
  await closeWindow(h, first);
  h.firefox.events.windows.onRemoved.fire(first);
  await pass(h, 700);
  const {windowId: newer} = await ask(h, "context.open", {contextId: "work"});
  await pass(h, 700);
  await open(h, page("later"), {windowId: newer, title: "Later", ...later});
  await pass(h, 700);
  const older = await reopenWindow(h, first);
  await pass(h, 12000);
  await open(h, page("own"), {windowId: older, title: "Own"});
  await pass(h, 700);
  return {h, older, newer};
}
const TRIP = {id: 5, title: "Trip", color: "red", collapsed: false, note: "Plan"};
test("parking one of two windows of a context saves one group and one selected tab (#465)", async () => {
  for (const which of ["older", "newer"]) {
    const tabs = tree().map(node => (["b", "other"].includes(node.id) ? {...node, parentId: null, groupId: 5} : node));
    const {h, ...windows} = await twoWindows({tabs, groups: [TRIP]});
    const {firefox} = h;
    const grouped = firefox.windowTabs(windows.newer).find(({metadata}) => metadata.id === "b").groupId;
    assert.ok(grouped > 0);
    // Firefox brings the group back with the older window, under an ID of its own.
    const inOlder = firefox.windowTabs(windows.older).filter(({metadata}) => ["b", "other"].includes(metadata.id));
    const older = await firefox.browser.tabs.group({
      tabIds: inOlder.map(({id}) => id),
      createProperties: {windowId: windows.older},
    });
    await firefox.browser.tabGroups.update(older, {title: "Trip", color: "red"});
    assert.notEqual(older, grouped);
    const later = firefox.windowTabs(windows.newer).find(({url}) => url === page("later"));
    await firefox.browser.tabs.group({groupId: grouped, tabIds: [later.id]});
    // The newer window shows the new tab.
    for (const {id} of firefox.windowTabs(windows.newer)) firefox.tabs.get(id).active = id === later.id;
    firefox.events.tabs.onActivated.fire({windowId: windows.newer, tabId: later.id});
    await pass(h, 20000);
    assert.equal(stored(h).tabs.find(({url}) => url === page("later")).active, true);
    await ask(h, "context.park", {windowId: windows[which]});
    const {groups, tabs: saved} = stored(h);
    assert.deepEqual(
      groups.map(({title}) => title),
      ["Trip"],
      which,
    );
    const inTrip = saved.filter(node => node.groupId === groups[0].id).map(({url}) => url);
    assert.deepEqual(inTrip.sort(), [page("b"), page("later"), page("other")]);
    assert.equal(saved.filter(node => node.active).length, 1, `${which}: one selected tab`);
  }
});

const archivedWork = h => h.firefox.storage["archivedContexts.v1"]?.work;
for (const from of ["older", "newer"]) {
  test(`archiving a context with two windows from the ${from} one closes both and keeps the newer pages and every tab (#466)`, async () => {
    const {h, older, newer} = await twoWindows();
    const {firefox} = h;
    const inNewer = firefox.windowTabs(newer).find(({metadata}) => metadata.id === "b");
    await update(h, inNewer.id, {url: page("newest"), title: "Newest"});
    // The last tabs that no auto-save has saved yet.
    await open(h, page("just now"), {windowId: older, title: "Just now"});
    const windowId = from === "older" ? older : newer;
    const listed = (await ask(h, "context.list", {windowId})).find(({id}) => id === "work");
    assert.deepEqual(listed.archive, {windows: 2, windowId: newer, drops: []});
    await ask(h, "context.archive", {windowId, contextId: "work", note: "Done"});
    assert.deepEqual([firefox.windows.has(older), firefox.windows.has(newer)], [false, false]);
    assert.equal(firefox.storage["contexts.v1"].work, undefined);
    const {tabs, note} = archivedWork(h);
    assert.equal(note, "Done");
    assert.deepEqual(
      tabs.map(({url}) => url).sort(),
      ["root", "a", "a1", "newest", "other", "later", "own", "just now"].map(page).sort(),
    );
    assert.equal(tabs.filter(node => node.active).length, 1);
    // Restored, it opens in one window.
    await ask(h, "archive.restore", {contextId: "work"});
    const {windowId: again} = await ask(h, "context.open", {contextId: "work"});
    assert.equal(firefox.windowTabs(again).length, 8);
    assert.equal([...firefox.windows.values()].filter(win => win.contextId === "work").length, 1);
  });
}

test("archiving a context with two windows asks only about tabs that Firefox lost (#466)", async () => {
  const {h, older, newer} = await twoWindows();
  // The user closed a saved tab in the newer window: no question from either.
  const other = h.firefox.windowTabs(newer).find(({metadata}) => metadata.id === "other");
  await h.firefox.browser.tabs.remove(other.id);
  await h.firefox.browser.tabs.remove(h.firefox.windowTabs(older).find(({metadata}) => metadata.id === "other").id);
  await pass(h, 700);
  // A crash lost another one.
  h.firefox.tabs.delete(h.firefox.windowTabs(newer).find(({url}) => url === page("later")).id);
  const again = await restart(h);
  await pass(again, 20000);
  const lost = stored(again).tabs.find(({url}) => url === page("later")).id;
  for (const windowId of [older, newer]) {
    const {archive} = (await ask(again, "context.list", {windowId})).find(({id}) => id === "work");
    assert.deepEqual([archive.windowId, archive.drops.map(({id}) => id)], [newer, [lost]]);
    const before = structuredClone(again.firefox.storage);
    const reply = await again.request("context.archive", {windowId, contextId: "work", note: "Done"});
    assert.equal(reply.code, "savedTabsNotOpen");
    assert.deepEqual(again.firefox.storage, before);
  }
  await ask(again, "context.archive", {windowId: older, contextId: "work", drops: [lost]});
  assert.deepEqual([again.firefox.windows.has(older), again.firefox.windows.has(newer)], [false, false]);
});

for (const [stays, left] of [
  ["older", ["older", "newer"]],
  ["newer", ["newer"]],
]) {
  test(`a page that keeps the ${stays} of two windows open stops the archiving, and everything is saved (#466)`, async () => {
    const {h, ...windows} = await twoWindows();
    const {firefox} = h;
    const {remove} = firefox.browser.windows;
    firefox.browser.windows.remove = id => (id === windows[stays] ? new Promise(() => {}) : remove(id));
    const asking = h.request("context.archive", {windowId: windows.newer, contextId: "work", note: "Done"});
    for (let i = 0; i < 40; i++) {
      await new Promise(resolve => setTimeout(resolve, 2));
      for (const timer of h.timers.splice(0)) timer.run();
    }
    const reply = await asking;
    assert.equal(reply.code, "windowNotArchived");
    const shown = firefox.windowTabs(windows[stays]).find(({active}) => active).title;
    assert.deepEqual(reply.params, [shown]);
    assert.deepEqual(
      Object.keys(windows)
        .filter(name => firefox.windows.has(windows[name]))
        .sort(),
      [...left].sort(),
    );
    assert.equal(archivedWork(h), undefined);
    const saved = stored(h).tabs.map(({url}) => url);
    for (const id of ["root", "a", "a1", "b", "other", "later", "own"]) assert.ok(saved.includes(page(id)), id);
    assert.equal(stored(h).note, "Done");
    assert.deepEqual(await ask(h, "palette.notice", {windowId: windows[stays]}), {name: "Work", isArchive: true});
  });
}

// Random changes in both windows, then the context is archived from one of them, now and then before they were saved.
async function randomArchive(seed) {
  const pick = random(seed);
  const {h, ...windows} = await twoWindows();
  const {firefox} = h;
  let version = 0;
  for (let i = pick(10); i; i--) {
    const windowId = windows[pick(2) ? "older" : "newer"];
    const items = firefox.windowTabs(windowId);
    const item = items[pick(items.length)];
    const choice = pick(5);
    if (choice === 0) await update(h, item.id, {url: page(`v${++version}`), title: `Page ${version}`});
    else if (choice === 1) await open(h, page(`v${++version}`), {windowId, title: `Page ${version}`});
    else if (choice === 2 && items.length > 1) await firefox.browser.tabs.remove(item.id);
    else if (choice === 3) await h.request("tab.note.set", {windowId, tabId: item.metadata.id, note: `v${++version}`});
    else await h.request("tab.pin", {windowId, tabId: item.metadata.id, pinned: !item.pinned});
    if (pick(3)) await pass(h, pick(2) ? 100 : 6000);
  }
  await h.idle();
  const shown = windowId => new Map(firefox.windowTabs(windowId).map(item => [item.metadata.id, item]));
  const [older, newer] = [shown(windows.older), shown(windows.newer)];
  const from = pick(2) ? "older" : "newer";
  await ask(h, "context.archive", {windowId: windows[from], contextId: "work"});
  const {tabs} = archivedWork(h);
  const byId = new Map(tabs.map(node => [node.id, node]));
  assert.equal(byId.size, tabs.length, `seed ${seed}: each tab once`);
  for (const id of new Set([...older.keys(), ...newer.keys()])) assert.ok(byId.has(id), `seed ${seed}: ${id}`);
  for (const [id, {url, metadata}] of newer) {
    assert.deepEqual([byId.get(id).url, byId.get(id).note], [url, metadata.note ?? ""], `seed ${seed}: ${id}`);
  }
  assert.equal(tabs.filter(node => node.active).length, 1, `seed ${seed}: one selected tab`);
  shownTree(tabs, `seed ${seed}`);
  assert.equal([...firefox.windows.values()].filter(win => win.contextId === "work").length, 0);
}
test("random work in two windows of a context, and archiving it, loses no tab and no newer page (#466)", async () => {
  for (let seed = 0; seed < 60; seed++) await randomArchive(seed);
});

test("parking asks about a closed tab that was reopened, and that a crash loses again (#464)", async () => {
  const h = await settled(setup());
  const windowId = windowOf(h);
  await ask(h, "tab.close", {windowId, tabIds: ["a"], includeDescendants: true});
  await pass(h, 20000);
  assert.deepEqual(await dropsOf(h, windowId), [], "the user closed them");
  // What Firefox has stored of the window.
  const file = sessionFile(h);
  await ask(h, "branch.undo");
  await pass(h, 700);
  assert.deepEqual(await dropsOf(h, windowId), []);
  file();
  const again = await restart(h);
  await pass(again, 700);
  assert.deepEqual((await dropsOf(again, windowId)).sort(), ["a", "a1"]);
  assert.deepEqual(await ask(again, "context.open-missing", {windowId}), {opened: 2});
  await pass(again, 700);
  // Closed again by the user, also right before the window closes or the background stops: no question.
  await ask(again, "tab.close", {windowId, tabIds: ["a"], includeDescendants: true});
  await again.idle();
  const last = await restart(again);
  for (const wait of [0, 700, 20000]) {
    await pass(last, wait);
    assert.deepEqual(await dropsOf(last, windowId), [], `${wait} ms`);
  }
});

const CLOSES = {
  "closes a tab": async (h, {tabId}) => {
    await h.firefox.browser.tabs.remove(tabId);
    return h;
  },
  "closes a tab right before the background stops": async (h, {tabId}) => {
    await h.firefox.browser.tabs.remove(tabId);
    await h.idle();
    return await restart(h);
  },
  "closes a tab right before the window, which comes back": async (h, {tabId, windowId}) => {
    await h.firefox.browser.tabs.remove(tabId);
    await h.idle();
    await closeWindow(h, windowId);
    h.firefox.events.windows.onRemoved.fire(windowId);
    await reopenWindow(h, windowId);
    return h;
  },
  "drags a tab to a window of its own": async (h, {tabId, windowId}) => {
    const other = [...h.firefox.windows.values()].find(win => !win.contextId).id;
    h.firefox.events.tabs.onDetached.fire(tabId, {oldWindowId: windowId, oldPosition: 0});
    await h.firefox.browser.tabs.move(tabId, {windowId: other, index: -1});
    return h;
  },
  "closes a tab that was saved when the context was named": async h => {
    await h.firefox.browser.tabs.remove(native(h, "other").id);
    return h;
  },
  "closes a tab that was saved when the context was named, before a restart": async h => {
    await h.firefox.browser.tabs.remove(native(h, "other").id);
    await h.idle();
    return await restart(h);
  },
  "drags a tab to a window of its own, before a restart": async (h, {tabId, windowId}) => {
    const other = [...h.firefox.windows.values()].find(win => !win.contextId).id;
    h.firefox.events.tabs.onDetached.fire(tabId, {oldWindowId: windowId, oldPosition: 0});
    await h.firefox.browser.tabs.move(tabId, {windowId: other, index: -1});
    await h.idle();
    const again = await restart(h);
    await again.firefox.browser.tabs.remove(tabId);
    return again;
  },
};
for (const [name, lose] of Object.entries(CLOSES)) {
  test(`parking asks nothing after the user ${name} (#457)`, async () => {
    const {h, windowId} = await currentWithout(lose);
    for (const wait of [0, 20000]) {
      await pass(h, wait);
      assert.deepEqual(await dropsOf(h, windowId), [], `${wait} ms`);
    }
    await ask(h, "context.park", {windowId});
  });
}

test("a tab stays saved when its copy moves out of an older window (#403)", async () => {
  const contexts = {
    work: {id: "work", name: "Work", tabs: tree()},
    home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
  };
  const h = await settled(setup({contexts, live: ["work", "home"]}));
  parkedWindowsReopen(h);
  const first = windowOf(h);
  await ask(h, "context.park", {windowId: first});
  const {windowId: current} = await ask(h, "context.open", {contextId: "work"});
  await pass(h, 700);
  const older = await reopenWindow(h, first);
  await pass(h, 700);
  await ask(h, "tab.note.set", {windowId: current, tabId: "b", note: "Honey"});
  await pass(h, 700);
  const before = structuredClone(stored(h).tabs);
  await ask(h, "tab.move", {windowId: older, contextId: "home", tabIds: ["b", "other"]});
  assert.deepEqual(stored(h).tabs, before, "the current window still has both");
  assert.deepEqual(ids(h, "home"), ["h", "b", "other"]);
  await closeWindow(h, current);
  await pass(h, 20000);
  assert.deepEqual(stored(h).tabs, before);
  assert.equal(nodeOf(h, "b").note, "Honey");

  // Without a copy elsewhere, a tab that moves leaves the context, also from an older window.
  await ask(h, "tab.move", {windowId: older, contextId: "home", tabIds: ["a1"]});
  await pass(h, 20000);
  assert.deepEqual(ids(h), ["root", "a", "b", "other"]);
});

test("a tab moved out of an older window keeps the name, note and folding that its context has (#354)", async () => {
  const contexts = {
    work: {id: "work", name: "Work", tabs: tree()},
    home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
  };
  const start = async () => {
    const h = await settled(setup({contexts, live: ["work", "home"]}));
    parkedWindowsReopen(h);
    const windowId = windowOf(h);
    await ask(h, "context.park", {windowId});
    await ask(h, "tab.name.set", {contextId: "work", tabId: "b", name: "Bee"});
    await ask(h, "tab.note.set", {contextId: "work", tabId: "b", note: "Honey"});
    const older = await reopenWindow(h, windowId);
    await pass(h, 700);
    return {h, older, move: () => ask(h, "tab.move", {windowId: older, contextId: "home", tabIds: ["b"]})};
  };
  const moved = h => stored(h, "home").tabs.find(node => node.id === "b");
  const {h, move} = await start();
  await move();
  for (const wait of [0, 20000]) {
    await pass(h, wait);
    assert.deepEqual([moved(h).label, moved(h).title, moved(h).note], ["Bee", "Bee", "Honey"]);
  }
  assert.deepEqual([native(h, "b").metadata.label, native(h, "b").metadata.note], ["Bee", "Honey"]);

  // What the user changed in that window counts, saved already or not.
  for (const wait of [0, 700]) {
    const edited = await start();
    await ask(edited.h, "tab.note.set", {windowId: edited.older, tabId: "b", note: "Wax"});
    await pass(edited.h, wait);
    await edited.move();
    assert.deepEqual([moved(edited.h).label, moved(edited.h).note], ["Bee", "Wax"]);
  }

  // After a move that fails, the context still has them.
  const failed = await start();
  const {storageSet} = failed.h.firefox.fault;
  failed.h.firefox.fault.storageSet = values => Boolean(values["contexts.v1"]);
  const params = {windowId: failed.older, contextId: "home", tabIds: ["b"]};
  assert.equal((await failed.h.request("tab.move", params)).ok, false);
  failed.h.firefox.fault.storageSet = storageSet;
  assert.equal(native(failed.h, "b").windowId, failed.older);
  await pass(failed.h, 20000);
  assert.deepEqual([nodeOf(failed.h, "b").label, nodeOf(failed.h, "b").note], ["Bee", "Honey"]);
});

test("saves that fail in an older window do not make it the current one after a stop", async () => {
  for (const failures of [1, 2, 3]) {
    let h = await settled(setup());
    parkedWindowsReopen(h);
    const first = windowOf(h);
    await ask(h, "context.park", {windowId: first});
    const {windowId: current} = await ask(h, "context.open", {contextId: "work"});
    await pass(h, 700);
    await ask(h, "tab.note.set", {windowId: current, tabId: "b", note: "Honey"});
    await pass(h, 700);
    const older = await reopenWindow(h, first);
    await pass(h, 700);
    const {storageSet} = h.firefox.fault;
    h.firefox.fault.storageSet = values => Boolean(values["contexts.v1"]);
    for (let i = 0; i < failures; i++) {
      assert.equal((await h.request("context.save", {windowId: older})).ok, false);
    }
    h.firefox.fault.storageSet = storageSet;
    await h.firefox.browser.windows.remove(current);
    const before = structuredClone(stored(h).tabs);
    h = await restart(h);
    await pass(h, 20000);
    assert.deepEqual(stored(h).tabs, before, `${failures} failures`);
  }
});

test("a window stays current after several saves by the user that failed, and a stop", async () => {
  for (const failures of [1, 2, 3]) {
    let h = await settled(setup());
    const {storageSet} = h.firefox.fault;
    h.firefox.fault.storageSet = values => Boolean(values["contexts.v1"]);
    for (let i = 0; i < failures; i++) {
      assert.equal((await h.request("context.save", {windowId: windowOf(h)})).ok, false);
    }
    h.firefox.fault.storageSet = storageSet;
    h = await restart(h);
    await pass(h, 700);
    await isFollowed(h, windowOf(h), `${failures} failures`);
  }
});

test("a window that closes while its change is being stored is current when it comes back", async () => {
  const h = await settled(setup());
  const windowId = windowOf(h);
  const {set} = h.firefox.browser.storage.local;
  let finish;
  h.firefox.browser.storage.local.set = async values => {
    await new Promise(resolve => {
      finish = resolve;
    });
    await set(values);
  };
  await update(h, native(h, "b").id, {url: page("latest"), title: "Latest"});
  h.firefox.clock.advance(500);
  h.timers.shift().run();
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  h.firefox.browser.storage.local.set = set;
  await closeWindow(h);
  h.firefox.events.windows.onRemoved.fire(windowId);
  finish();
  await h.idle();
  assert.equal(nodeOf(h, "b").url, page("latest"));
  await reopenWindow(h, windowId);
  await pass(h, 700);
  await isFollowed(h, windowOf(h));
});

test("a window that Firefox restores twice is current once, also after the background restarts", async () => {
  let h = await settled(setup());
  const first = windowOf(h);
  const copy = h.firefox.openWindow(
    h.firefox.windowTabs(first).map(({url, title, active, metadata}) => ({url, title, active, metadata})),
    {contextId: "work"},
  );
  h.firefox.windows.get(copy.windowId).values = structuredClone(h.firefox.windows.get(first).values);
  h.firefox.events.tabs.onMoved.fire(0, {windowId: copy.windowId, fromIndex: 0, toIndex: 0});
  await pass(h, 700);
  await isFollowed(h, first);
  await update(h, copy.tabIds[3], {url: page("copy"), title: "Copy"});
  for (let i = 0; i < 2; i++) {
    h = await restart(h);
    await pass(h, 20000);
    assert.ok(!urls(h).includes("copy"));
  }
  await h.firefox.browser.tabs.remove(h.firefox.windowTabs(first).map(item => item.id));
  h = await restart(h);
  await pass(h, 20000);
  assert.ok(!urls(h).includes("copy"), "the copy stays the older one");
});

test("a context saved before windows had names takes the window that is open at the start", async () => {
  for (let count = 1; count < 6; count++) {
    let h = await settled(setup());
    const windowId = windowOf(h);
    delete stored(h).window;
    h.firefox.windows.get(windowId).values = {};
    h = await restart(h, count);
    await Promise.race([pass(h, 700), h.control.stopped]);
    h = await restart(h);
    await pass(h, 700);
    assert.ok(stored(h).window.name);
    await isFollowed(h, windowId, `stop ${count}`);
  }
});

// Contexts and windows as 0.30.0 leaves them, which saved a context only when the user parked or named it (#425). The
// background does the work, but no timer runs, so that nothing is saved by itself. `loadOld` loads the background. With
// CT_OLD_HELPERS, it is that of the release: the path of tests/helpers/firefox.js next to its extension folder.
const {loadBackground: loadOld} = require(process.env.CT_OLD_HELPERS ?? "./helpers/firefox");
function oldVersion({tabs = tree(), ...options} = {}) {
  const firefox = createFirefox({
    contexts: {work: {id: "work", name: "Work", savedAt: new Date(Date.UTC(2026, 1, 1)).toISOString(), tabs}},
    live: ["work"],
    clock: createClock(Date.UTC(2026, 2, 1)),
    ...options,
  });
  firefox.openWindow([{url: page("elsewhere"), active: true}]);
  const h = {firefox, timers: [], globals: {setTimeout: () => 0, clearTimeout() {}}};
  Object.assign(h, loadOld(firefox, {globals: h.globals}));
  parkedWindowsReopen(h);
  return h;
}
// The user looks at the tab, or at the one that the window shows.
async function view(h, windowId, item) {
  h.firefox.clock.advance(1000);
  const tabs = h.firefox.windowTabs(windowId);
  const {id: previousTabId} = tabs.find(({active}) => active) ?? {};
  item ??= tabs.find(({active}) => active) ?? tabs[0];
  for (const win of h.firefox.windows.values()) win.focused = win.id === windowId;
  for (const {id} of h.firefox.windowTabs(windowId)) h.firefox.tabs.get(id).active = id === item.id;
  h.firefox.events.windows.onFocusChanged.fire(windowId);
  if (previousTabId !== item.id) h.firefox.events.tabs.onActivated.fire({windowId, tabId: item.id, previousTabId});
  await h.idle();
}
async function openOld(h) {
  const {windowId} = await ask(h, "context.open", {contextId: "work"});
  await view(h, windowId);
  return windowId;
}
async function reopenOld(h, closedId) {
  const windowId = await reopenWindow(h, closedId);
  await view(h, windowId);
  return windowId;
}
// The new version starts, with the windows that are open.
async function updated(old) {
  const items = old.firefox.storage["contexts.v1"];
  for (const context of Object.values(items)) {
    delete context.window;
    for (const node of context.tabs) delete node.autoSaved;
  }
  const {restore} = old.firefox.browser.sessions;
  const forget = () => {
    for (const win of old.firefox.windows.values()) if (win.values && !win.isNew) delete win.values.contextWindow;
  };
  forget();
  const known = new Set([...old.firefox.recentlyClosed].flatMap(({window}) => (window ? [window.sessionId] : [])));
  old.firefox.browser.sessions.restore = async id => {
    const result = await restore(id);
    if (known.has(id)) delete old.firefox.windows.get(result.window.id).values?.contextWindow;
    return result;
  };
  const timers = [];
  const {clock} = old.firefox;
  const setTimeout = (run, ms) => {
    const timer = {run, at: clock.now() + (ms ?? 0)};
    timers.push(timer);
    return timer;
  };
  const clearTimeout = timer => {
    if (timers.includes(timer)) timers.splice(timers.indexOf(timer), 1);
  };
  return await restart({firefox: old.firefox, timers, globals: {setTimeout, clearTimeout}});
}

// 0.30.0 starts in place of this version, which `forward` then starts again. The windows that 0.30.0 opened have no name,
// and the context keeps the one it had.
async function goBack(h) {
  const {firefox} = h;
  if (h.control) h.control.isStopped = true;
  h.timers.length = 0;
  const {window} = stored(h);
  const names = new Map([...firefox.windows].map(([id, win]) => [id, structuredClone(win.values?.contextWindow)]));
  const closed = new Set(firefox.recentlyClosed.flatMap(entry => (entry.window ? [entry.window.sessionId] : [])));
  for (const group of Object.values(firefox.events)) for (const event of Object.values(group)) event.listeners = [];
  const {sessions} = firefox.browser;
  const {restore} = sessions;
  const setNames = (id, value) => {
    const {values} = firefox.windows.get(id);
    if (value) values.contextWindow = value;
    else delete values?.contextWindow;
  };
  sessions.restore = async sessionId => {
    const result = await restore(sessionId);
    const {id} = result.window;
    if (closed.has(sessionId)) names.set(id, structuredClone(firefox.windows.get(id).values?.contextWindow));
    return result;
  };
  const old = {firefox, timers: [], globals: {setTimeout: () => 0, clearTimeout() {}}};
  Object.assign(old, loadOld(firefox, {globals: old.globals}));
  await old.idle();
  const forward = async () => {
    for (const id of firefox.windows.keys()) setNames(id, names.get(id));
    const before = new Set(firefox.recentlyClosed.flatMap(entry => (entry.window ? [entry.window.sessionId] : [])));
    sessions.restore = async sessionId => {
      const result = await restore(sessionId);
      const from = Number(sessionId.replace("closed-window-", ""));
      if (before.has(sessionId) && !closed.has(sessionId)) setNames(result.window.id, names.get(from));
      return result;
    };
    const context = stored(old);
    if (window) context.window = window;
    else delete context.window;
    const {timers, globals} = h;
    return await restart({firefox, timers, globals});
  };
  return {old, forward};
}

for (const [name, start] of Object.entries({
  "stays open during the update": async (old, windowId) => {
    const h = await updated(old);
    return {h, windowId};
  },
  "comes back later": async (old, closedId) => {
    await closeWindow(old, closedId);
    old.firefox.events.windows.onRemoved.fire(closedId);
    const h = await updated(old);
    await pass(h, 20000);
    return {h, windowId: await reopenOld(h, closedId)};
  },
})) {
  test(`after an update from 0.30.0, a window that ${name} is saved like any other (#425)`, async () => {
    const old = oldVersion();
    const windowId = windowOf(old);
    await view(old, windowId, native(old, "b"));
    await update(old, native(old, "b").id, {url: page("visited"), title: "Visited"});
    await open(old, page("new"), {windowId, title: "New"});
    await ask(old, "tab.note.set", {windowId, tabId: "other", note: "Honey"});
    // Saved when the context was named, and closed since.
    await old.firefox.browser.tabs.remove(native(old, "a1").id);
    const {h, windowId: now} = await start(old, windowId);
    const before = structuredClone(stored(h));
    await pass(h, 20000);
    assert.equal(nodeOf(h, "b").url, page("visited"));
    assert.equal(nodeOf(h, "b").cookieStoreId, "firefox-container-1");
    assert.equal(nodeOf(h, "other").note, "Honey");
    assert.deepEqual([nodeOf(h, "a").note, nodeOf(h, "a").folded], ["Two bikes", true]);
    assert.deepEqual([nodeOf(h, "a1").label, nodeOf(h, "a1").parentId], ["First", "a"], "it stays saved");
    assert.deepEqual(urls(h).sort(), ["a", "a1", "new", "other", "root", "visited"]);
    assert.notEqual(stored(h).savedAt, before.savedAt);
    await isFollowed(h, now);
    // The normal rules from now on.
    const again = await restart(h);
    await pass(again, 700);
    await isFollowed(again, now, "after a restart");
  });
}

test("after an update from 0.30.0, a window that is older than what is saved only adds its new tabs (#425)", async () => {
  // It closed, the context was opened again, used and parked, and then the older window comes back.
  const old = oldVersion();
  const first = windowOf(old);
  await view(old, first);
  await update(old, native(old, "b").id, {url: page("older"), title: "Older"});
  await open(old, page("own"), {windowId: first, title: "Own"});
  await closeWindow(old, first);
  old.firefox.events.windows.onRemoved.fire(first);
  const second = await openOld(old);
  await update(old, native(old, "b").id, {url: page("latest"), title: "Latest"});
  await ask(old, "context.park", {windowId: second});
  const h = await updated(old);
  await pass(h, 700);
  const before = stored(h).tabs.map(comparable);
  const back = await reopenOld(h, first);
  await update(h, native(h, "other").id, {url: page("later"), title: "Later"});
  await pass(h, 20000);
  assert.deepEqual(
    stored(h)
      .tabs.map(comparable)
      .filter(node => node.url !== page("own")),
    before,
  );
  assert.ok(urls(h).includes("own"));
  // The user saves it.
  await ask(h, "context.save", {windowId: back});
  await isFollowed(h, back);
});

test("after an update from 0.30.0, neither of two open windows of a context replaces what is saved (#425)", async () => {
  for (const isOpen of [true, false]) {
    const old = oldVersion({tabs: tree().map(node => ({...node, label: null}))});
    const first = windowOf(old);
    await view(old, first);
    await closeWindow(old, first);
    old.firefox.events.windows.onRemoved.fire(first);
    await openOld(old);
    const both = [windowOf(old), await reopenOld(old, first)];
    let h = old;
    if (isOpen) h = await updated(old);
    else {
      for (const id of both) await closeWindow(old, id);
      h = await updated(old);
      for (const id of both) await reopenWindow(h, id);
    }
    const before = stored(h).tabs.map(comparable);
    for (const win of [...h.firefox.windows.values()].filter(item => item.contextId)) {
      const item = h.firefox.windowTabs(win.id).find(({metadata}) => metadata.id === "b");
      await update(h, item.id, {url: page(`from-${win.id}`), title: "Other"});
      await open(h, page(`new-${win.id}`), {windowId: win.id});
    }
    await pass(h, 20000);
    assert.deepEqual(stored(h).tabs.map(comparable).slice(0, before.length), before);
    assert.equal(ids(h).length, before.length + 2);
  }
});

test("after an update from 0.30.0, a note or name that a saved tab got while its window was closed stays (#425)", async () => {
  for (const [field, method, value] of [
    ["note", "tab.note.set", "Honey"],
    ["label", "tab.name.set", "Bee"],
  ]) {
    const old = oldVersion();
    const first = windowOf(old);
    await view(old, first);
    await ask(old, "context.park", {windowId: first});
    await ask(old, method, {contextId: "work", tabId: "b", note: value, name: value});
    let h = await updated(old);
    await pass(h, 700);
    await reopenOld(h, first);
    await pass(h, 20000);
    assert.equal(nodeOf(h, "b")[field], value);
    h = await restart(h);
    await pass(h, 20000);
    assert.equal(nodeOf(h, "b")[field], value, "after a restart");
  }
});

test("after an update from 0.30.0, a window that comes back does not change its archived context (#425)", async () => {
  const old = oldVersion();
  const first = windowOf(old);
  await view(old, first);
  await ask(old, "context.archive", {contextId: "work", note: "Done"});
  const h = await updated(old);
  const before = structuredClone(h.firefox.storage["archivedContexts.v1"]);
  assert.equal(before.work.tabs.length, 5);
  const back = await reopenOld(h, first);
  await update(h, native(h, "b").id, {url: page("later"), title: "Later"});
  await pass(h, 20000);
  assert.deepEqual(h.firefox.storage["archivedContexts.v1"], before);
  assert.equal(h.firefox.storage["contexts.v1"].work, undefined);
  assert.ok(h.firefox.windows.has(back));
});

test("a window that 0.30.0 opened, after going back to it, is saved like any other in the new version (#425)", async () => {
  // This version, then 0.30.0, which keeps the window's name in the context although it is outdated.
  const h = await settled(setup());
  parkedWindowsReopen(h);
  const {window} = stored(h);
  await ask(h, "context.park", {windowId: windowOf(h)});
  const old = {firefox: h.firefox, timers: [], globals: {setTimeout: () => 0, clearTimeout() {}}};
  for (const group of Object.values(h.firefox.events)) for (const event of Object.values(group)) event.listeners = [];
  Object.assign(old, loadOld(h.firefox, {globals: old.globals}));
  const windowId = await openOld(old);
  await update(old, native(old, "b").id, {url: page("visited"), title: "Visited"});
  const again = await updated(old);
  stored(again).window = window;
  for (const time of [0, 20000]) {
    await pass(again, time);
    const [{older}] = await ask(again, "context.list", {windowId});
    assert.equal(older, false, `it is not called older, ${time} ms after the start`);
  }
  assert.equal(nodeOf(again, "b").url, page("visited"));
  await isFollowed(again, windowId);
});

test("a window that 0.30.0 opened and did not save, after going back to it, is saved like any other (#442)", async () => {
  for (const isRestored of [false, true]) {
    const h = await settled(setup());
    parkedWindowsReopen(h);
    await ask(h, "context.park", {windowId: windowOf(h)});
    const {old, forward} = await goBack(h);
    let windowId = await openOld(old);
    await update(old, native(old, "b").id, {url: page("visited"), title: "Visited"});
    await open(old, page("new"), {windowId});
    if (isRestored) await closeWindow(old, windowId);
    const again = await forward();
    assert.equal(stored(again).window.savedAt, stored(again).savedAt, "0.30.0 did not save it");
    await pass(again, 700);
    if (isRestored) windowId = await reopenOld(again, windowId);
    await pass(again, 20000);
    assert.equal(nodeOf(again, "b").url, page("visited"), `restored later: ${isRestored}`);
    assert.ok(urls(again).includes("new"));
    await isFollowed(again, windowId);
    const last = await restart(again);
    await pass(last, 700);
    await isFollowed(last, windowId, "after a restart");
  }
});

test("a window from before the first update does not replace what a named window saved later (#442)", async () => {
  // It closed in 0.30.0. This version then opened the context, saved it and parked it.
  const old = oldVersion();
  const first = windowOf(old);
  await view(old, first);
  await update(old, native(old, "b").id, {url: page("older"), title: "Older"});
  await closeWindow(old, first);
  old.firefox.events.windows.onRemoved.fire(first);
  const h = await updated(old);
  await pass(h, 700);
  const current = await openOld(h);
  await pass(h, 700);
  await update(h, native(h, "b").id, {url: page("latest"), title: "Latest"});
  await pass(h, 700);
  await ask(h, "context.park", {windowId: current});
  const before = stored(h).tabs.map(comparable);
  await reopenOld(h, first);
  await pass(h, 20000);
  assert.deepEqual(stored(h).tabs.map(comparable), before);
});

test("a window that 0.30.0 opened and did not save, after going back to it, is not called older (#356)", async () => {
  for (const isRestored of [false, true]) {
    const h = await settled(setup());
    parkedWindowsReopen(h);
    await ask(h, "context.park", {windowId: windowOf(h)});
    // Still the name of the window that was parked.
    const {window, savedAt} = stored(h);
    assert.equal(window.savedAt, savedAt);
    const old = {firefox: h.firefox, timers: [], globals: {setTimeout: () => 0, clearTimeout() {}}};
    for (const group of Object.values(h.firefox.events)) for (const event of Object.values(group)) event.listeners = [];
    Object.assign(old, loadOld(h.firefox, {globals: old.globals}));
    let windowId = await openOld(old);
    if (isRestored) await closeWindow(old, windowId);
    const again = await updated(old);
    Object.assign(stored(again), {window, savedAt});
    if (isRestored) {
      await pass(again, 700);
      windowId = await reopenOld(again, windowId);
    }
    for (const time of [0, 700, 20000]) {
      await pass(again, time);
      const [{older}] = await ask(again, "context.list", {windowId});
      assert.equal(older, false, `restored later: ${isRestored}, ${time} ms`);
    }
  }
});

// Random work in 0.30.0, the update, and random work after it. Each address, note and name has a number that counts up, so
// no save may replace one by an older one, whichever window it comes from, and no saved tab may go.
async function randomUpdate(seed, count = {}) {
  const pick = random(seed);
  pick.of = list => list[pick(list.length)];
  const log = [];
  let version = 0;
  const next = () => `v${++version}`;
  const numberOf = text => Number(/v(\d+)$/.exec(text ?? "")?.[1] ?? 0);
  let h = oldVersion();
  const {firefox} = h;
  const own = () => [...firefox.windows.values()].filter(win => win.contextId === "work").map(win => win.id);
  const closed = [];
  const reopen = async back => {
    const windowId = await reopenOld(h, back);
    if (stale.has(back) || (!isUpdated && savesAtClose.get(back) < saves)) stale.add(windowId);
    log.push(`${back} comes back as ${windowId}`);
  };
  let isUpdated = false;
  let isBack = false;
  const close = async windowId => {
    closed.push(windowId);
    savesAtClose.set(windowId, saves);
    await closeWindow(h, windowId);
    firefox.events.windows.onRemoved.fire(windowId);
    await h.idle();
  };
  // Windows that were open when the new version started. Their names and notes count, also if the user changed those of
  // the closed context before one of them came back in 0.30.0.
  let atStart = new Set();
  // Closed windows, with how often the context was saved until then. One that came back in 0.30.0 after a later save, or
  // was open during it, and was used there since, counts as the latest: nothing tells that its other pages are older.
  const savesAtClose = new Map();
  let saves = 0;
  const stale = new Set();
  // Names and notes that 0.30.0 changed in a closed context after going back to it. It leaves no trace of that, so the
  // context's own window has the last word when it comes back.
  const untraced = new Set();
  let found;
  const check = (before, after) => {
    const now = new Map(after.map(node => [node.id, node]));
    for (const node of before) {
      const saved = now.get(node.id);
      if (!saved) found ??= `${node.id} is gone`;
      for (const field of ["url", "note", "label"]) {
        if (!saved || numberOf(saved[field]) >= numberOf(node[field])) continue;
        if (untraced.has(`${node.id} ${field}`)) continue;
        if (own().some(id => stale.has(id) || (field !== "url" && atStart.has(id)))) continue;
        found ??= `${field} of ${node.id} went from ${node[field]} to ${saved[field]}`;
      }
    }
  };
  const step = async isNew => {
    const windows = own();
    const windowId = windows[pick(windows.length)];
    const items = windowId ? firefox.windowTabs(windowId).filter(item => item.metadata) : [];
    const item = items[pick(items.length)];
    const id = item?.metadata.id;
    const choice = pick(12);
    // The user works in the window that is in front, which counts as a use of its tab.
    if (windowId && choice < 10 && !firefox.windows.get(windowId).focused) await view(h, windowId);
    if (choice < 2 && item) {
      log.push(`${windowId}: view ${id}`);
      await view(h, windowId, item);
    } else if (choice < 4 && item) {
      log.push(`${windowId}: address of ${id}`);
      const url = page(next());
      await update(h, item.id, {url, title: url});
    } else if (choice === 4 || choice === 5) {
      const tabId = id ?? pick.of(stored(h).tabs).id;
      const [method, field] = [
        ["tab.note.set", "note"],
        ["tab.name.set", "name"],
      ][pick(2)];
      log.push(`${windowId ?? "closed"}: ${field} of ${tabId}`);
      if (!windowId && isBack) untraced.add(`${tabId} ${field === "name" ? "label" : field}`);
      await ask(h, method, {...(windowId ? {windowId} : {contextId: "work"}), tabId, [field]: next()});
    } else if (choice === 6 && items.length && items.length < 9) {
      log.push(`${windowId}: new tab`);
      await open(h, page(next()), {windowId});
    } else if (choice === 7 && items.length > 1 && !isNew) {
      log.push(`${windowId}: ${id} closes`);
      await firefox.browser.tabs.remove(item.id);
      // Firefox shows another tab then, which counts as a use of that one.
      if (item.active)
        await view(
          h,
          windowId,
          items.find(other => other !== item),
        );
    } else if (choice === 8 && windowId) {
      log.push(`${windowId} closes`);
      await close(windowId);
    } else if (choice === 9 && windowId && !isNew) {
      log.push(`${windowId} parks`);
      closed.push(windowId);
      savesAtClose.set(windowId, ++saves);
      for (const other of own()) if (other !== windowId) stale.add(other);
      await ask(h, "context.park", {windowId, drops: ids(h)});
    } else if (choice === 10 && !windowId) {
      log.push(`opens as ${await openOld(h)}`);
    } else if (choice === 11 && closed.length) {
      const [back] = closed.splice(pick(closed.length), 1);
      await reopen(back);
    }
  };
  await view(h, windowOf(h));
  for (let i = 3 + pick(15); i; i--) await step(false);
  const left = pick(3) ? own() : [];
  for (const windowId of left) await close(windowId);
  log.push("update");
  h = await updated(h);
  isUpdated = true;
  atStart = new Set(own());
  let last = structuredClone(stored(h).tabs);
  firefox.fault.storageSet = values => {
    const tabs = values["contexts.v1"]?.work.tabs;
    if (tabs) {
      check(last, tabs);
      last = structuredClone(tabs);
    }
    return false;
  };
  // Nobody brings a window back before the first save, half a second after the start.
  await pass(h, pick.of([700, 20000]));
  for (const back of left) {
    closed.splice(closed.indexOf(back), 1);
    await reopen(back);
  }
  await pass(h, pick.of([0, 700, 20000]));
  const isLatest = windowId =>
    firefox.windowTabs(windowId).every(({url, metadata}) => {
      const saved = stored(h).tabs.find(node => node.id === metadata?.id);
      return (
        ["note", "label"].every(field => numberOf(metadata?.[field]) >= numberOf(saved?.[field])) &&
        numberOf(url) >= numberOf(saved?.url)
      );
    });
  const [only, ...others] = own();
  if (only && !others.length && isLatest(only)) {
    await pass(h, 700);
    count.latest = (count.latest ?? 0) + 1;
    if (h.run(`savedWindows.get(${only})?.isCurrent`)) count.current = (count.current ?? 0) + 1;
    else count.not?.push(`${seed}: ${log.join(", ")}`);
  }
  const work = async () => {
    for (let i = 3 + pick(10); i; i--) {
      await step(true);
      await pass(h, pick.of([0, 700, 20000]));
      if (!pick(8)) {
        log.push("restart");
        h = await restart(h);
        await pass(h, 700);
      }
    }
    await pass(h, 20000);
  };
  await work();
  if (pick(2)) {
    log.push("back to 0.30.0");
    const {storageSet} = firefox.fault;
    firefox.fault.storageSet = () => false;
    isUpdated = false;
    // This version saved too, and an older window that is open now can be used in 0.30.0.
    saves++;
    for (const id of own()) if (!h.run(`savedWindows.get(${id})?.isCurrent`)) stale.add(id);
    const {old, forward} = await goBack(h);
    h = old;
    isBack = true;
    for (let i = pick(10); i; i--) await step(false);
    log.push("forward again");
    h = await forward();
    isBack = false;
    isUpdated = true;
    atStart = new Set(own());
    last = structuredClone(stored(h).tabs);
    firefox.fault.storageSet = storageSet;
    await pass(h, 700);
    await work();
  }
  assert.equal(found, undefined, `seed ${seed}: ${found} after ${log.join(", ")}`);
  shownTree(stored(h).tabs, `seed ${seed}`);
}

test("random work in 0.30.0 and after the update from it never replaces newer data, and loses no saved tab (#425)", async () => {
  const count = {};
  for (let seed = 0; seed < 150; seed++) await randomUpdate(seed, count);
  assert.ok(count.current > 0.8 * count.latest, `${count.current} of ${count.latest} latest windows are saved`);
});

test("a stored context from another browser or an import names no window here", async () => {
  const contexts = {work: {id: "work", name: "Work", savedAt: "2026-01-01", tabs: tree()}};
  contexts.work.window = {name: "from another computer", savedAt: "2026-01-01"};
  const h = await settled(setup({contexts, live: []}));
  const {windowId} = await ask(h, "context.open", {contextId: "work"});
  await pass(h, 700);
  assert.notEqual(stored(h).window.name, "from another computer");
  await isFollowed(h, windowId);
});

test("a window that comes back right after it was parked is still the context's", async () => {
  const h = await settled(setup());
  parkedWindowsReopen(h);
  const first = windowOf(h);
  await open(h, page("new"), {title: "New"});
  await ask(h, "context.park", {windowId: first});
  await reopenWindow(h, first);
  await pass(h, 700);
  await update(h, native(h, "b").id, {url: page("next"), title: "Next"});
  await pass(h, 700);
  assert.equal(nodeOf(h, "b").url, page("next"));
});

test("a window that comes back unchanged is the context's: a change made right before it closed is saved", async () => {
  const h = await settled(setup());
  const {id} = native(h, "a");
  await open(h, page("new"));
  await pass(h, 700);
  await update(h, id, {url: page("last"), title: "Last"});
  const closedId = windowOf(h);
  await closeWindow(h);
  await pass(h, 1000);
  assert.equal(nodeOf(h, "a").url, page("a"));
  await reopenWindow(h, closedId);
  await pass(h, 1000);
  assert.equal(nodeOf(h, "a").url, page("last"));
});

test("a tab the user saved stays when the original of a copy in another context closes", async () => {
  const contexts = {
    work: {id: "work", name: "Work", tabs: tree()},
    home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
  };
  const h = await settled(setup({contexts, live: ["work", "home"]}));
  // Firefox gives the copy the session value of the original.
  const copy = await h.firefox.browser.tabs.create({windowId: windowOf(h, "home"), url: page("b"), title: "b"});
  h.firefox.tabs.get(copy.id).metadata = structuredClone(native(h, "b").metadata);
  h.firefox.events.tabs.onCreated.fire(copy);
  await pass(h, 700);
  assert.deepEqual(ids(h, "home"), ["h", "b"]);
  await update(h, copy.id, {url: page("copy"), title: "Copy"});
  const original = h.firefox.windowTabs(windowOf(h)).find(item => item.metadata?.id === "b");
  await h.firefox.browser.tabs.remove(original.id);
  await open(h, page("new"));
  await pass(h, 20000);
  assert.deepEqual(urls(h), [...SAVED, "new"]);
  assert.deepEqual(urls(h, "home"), ["h", "copy"]);
});

test("a page that still waited for its site when the window was named stays when it is closed", async () => {
  const h = await settled(setup({live: []}));
  const [{id: windowId}] = h.firefox.windows.values();
  const waiting = await open(h, "about:blank", {windowId, title: "example.com/slow"});
  await ask(h, "context.bind", {windowId, name: "Slow"});
  const id = [...h.firefox.windows.values()][0].contextId;
  await update(h, waiting.id, {url: page("slow"), title: "Slow page", status: "complete"});
  await pass(h, 700);
  assert.deepEqual(marked(h, id), []);
  await h.firefox.browser.tabs.remove(waiting.id);
  await open(h, page("new"), {windowId});
  await pass(h, 20000);
  assert.deepEqual(urls(h, id), ["elsewhere", "slow", "new"]);
});

test("a crashed page keeps its title in the context, and gets its next one when it loads again", async () => {
  const h = await settled(setup());
  const {id} = native(h, "b");
  const icon = "https://example.com/icon.png";
  await update(h, id, {title: "Bees", favIconUrl: icon, status: "complete"});
  await update(h, id, {title: "example.com/b", favIconUrl: undefined}, {title: "example.com/b"});
  await update(h, id, {title: "Tab crash reporter"});
  await pass(h, 20000);
  assert.equal(nodeOf(h, "b").title, "Bees");
  await update(h, id, {status: "loading", title: "example.com/b"});
  await update(h, id, {title: "Bees and wasps"});
  await update(h, id, {status: "complete"});
  await pass(h, 20000);
  assert.equal(nodeOf(h, "b").title, "Bees and wasps");
  // A page without an icon that clears its title and sets others.
  await update(h, id, {title: "example.com/b"});
  await update(h, id, {title: "One"});
  await update(h, id, {title: "Two"});
  await pass(h, 20000);
  assert.equal(nodeOf(h, "b").title, "Two");
});

test("Move to… takes back a tab that was dragged out before its context's window closed", async () => {
  const {h, opened} = await withAutoSaved(["out"]);
  const unnamed = [...h.firefox.windows.values()].find(win => !win.contextId).id;
  const oldWindowId = windowOf(h);
  h.firefox.events.tabs.onDetached.fire(opened[0], {oldWindowId, oldPosition: 5});
  await h.firefox.browser.tabs.move(opened[0], {windowId: unnamed, index: -1});
  await pass(h, 700);
  await closeWindow(h);
  assert.deepEqual(urls(h), [...SAVED, "out"]);
  await update(h, opened[0], {url: page("further"), title: "Further"});
  const {id} = h.firefox.tabs.get(opened[0]).metadata;
  await ask(h, "tab.move", {windowId: unnamed, contextId: "work", tabIds: [id]});
  assert.deepEqual(urls(h), [...SAVED, "further"]);
  assert.equal(new Set(ids(h)).size, 6);
});

test("a page that keeps changing its own address causes few writes, and its last address is saved", async () => {
  const h = await settled(setup());
  const {id} = native(h, "b");
  for (let i = 0; i < 45; i++) {
    await update(h, id, {url: page(`map-${i}`), title: `Map ${i}`, status: "complete"}, {url: page(`map-${i}`)});
    await update(h, id, {}, {title: `Map ${i}`});
    await pass(h, 1000);
  }
  assert.ok(h.writes.length <= 10, `${h.writes.length} writes in 45 seconds`);
  await pass(h, 5000);
  assert.equal(nodeOf(h, "b").url, page("map-44"));
  assert.equal(nodeOf(h, "b").title, "Map 44");
  // After a pause, and in another tab, an address is saved at once.
  h.writes.length = 0;
  await update(h, id, {url: page("map-end")});
  await pass(h, 600);
  assert.equal(h.writes.length, 1);
  await update(h, native(h, "a").id, {url: page("a-next")});
  await pass(h, 600);
  assert.equal(h.writes.length, 2);
});

// Everything that the background changes in Firefox or its storage, one call at a time.
const WRITES =
  /^(storage\.local\.(set|remove)|sessions\.(set|remove|forget)\w+|(tabs|windows|tabGroups)\.(create|update|move|remove|group|ungroup|discard|duplicate))$/;

// Starts the background again, as after an extension update or a crash. With `stopAfter`, it stops for good right after
// that many writes: no later call of it does anything or returns. `stopped` resolves then.
async function restart(h, stopAfter = Infinity) {
  // What the background before this one was still doing ends here.
  if (h.control) h.control.isStopped = true;
  h.timers.length = 0;
  for (const group of Object.values(h.firefox.events)) for (const event of Object.values(group)) event.listeners = [];
  const control = {left: stopAfter, isStopped: false};
  control.stopped = new Promise(resolve => {
    control.stop = resolve;
  });
  const guard = (object, path) =>
    new Proxy(object, {
      get(target, key) {
        const value = target[key];
        const name = path ? `${path}.${String(key)}` : String(key);
        if (typeof value === "object" && value) return guard(value, name);
        if (typeof value !== "function") return value;
        return (...args) => {
          if (control.isStopped) return new Promise(() => {});
          const isCall = !/(^|\.)(addListener|removeListener|getURL|getManifest|sendMessage|getMessage)$/.test(name);
          if (h.beforeCall && isCall) {
            return h.beforeCall(name).then(() => value.apply(target, args));
          }
          const result = value.apply(target, args);
          if (!WRITES.test(name)) return result;
          return Promise.resolve(result).then(done => {
            if (control.isStopped) return new Promise(() => {});
            if (--control.left > 0) return done;
            control.isStopped = true;
            h.timers.length = 0;
            for (const group of Object.values(h.firefox.events)) {
              for (const event of Object.values(group)) event.listeners = [];
            }
            control.stop();
            return new Promise(() => {});
          });
        };
      },
    });
  const again = loadBackground({...h.firefox, browser: guard(h.firefox.browser, "")}, {globals: h.globals});
  const next = {...h, ...again, control};
  await Promise.race([next.idle(), control.stopped]);
  return next;
}

// What Firefox has of its windows on disk can be some seconds old. Returns a function that puts it back, as a start
// after a crash does.
function sessionFile({firefox}) {
  const {windows, tabs} = structuredClone({windows: firefox.windows, tabs: firefox.tabs});
  return () => {
    // After a crash, no tab is still closing.
    firefox.finishClosing();
    for (const [id, win] of windows) if (firefox.windows.has(id)) firefox.windows.set(id, structuredClone(win));
    const isOld = item => windows.has(item.windowId) && firefox.windows.has(item.windowId);
    for (const [id, item] of [...firefox.tabs]) if (isOld(item)) firefox.tabs.delete(id);
    for (const [id, item] of tabs) if (isOld(item)) firefox.tabs.set(id, structuredClone(item));
  };
}

// What must never change without a reason, whatever the fields are. Times change with use, and the mark is checked above.
const comparable = ({openedAt: _, lastUsedAt: __, autoSaved: ___, active: ____, groupId: _____, ...node}) => node;
const recordOf = h => stored(h).tabs.map(comparable);

// A tree that an earlier version could save: pinned tabs under unpinned ones, and now and then a loop of parents.
function oldTree(pick) {
  const tabs = randomTree(pick, "t", 5 + pick(4)).map((node, i) => ({
    ...node,
    ...(!pick(3) && {note: `Note ${i}`}),
    ...(!pick(3) && {label: `Name ${i}`}),
  }));
  const first = tabs.find(node => node.pinned && !node.parentId);
  if (first && pick(3)) first.parentId = tabs.at(-1).id;
  tabs[pick(tabs.length)].active = true;
  return tabs;
}

// "id<parent" for each tab, in order, and a failed assertion when a pinned tab is under an unpinned one.
function shownTree(tabs, message) {
  const pinned = new Set(tabs.filter(node => node.pinned).map(node => node.id));
  for (const {id, parentId} of tabs) {
    assert.ok(!pinned.has(id) || !parentId || pinned.has(parentId), `${message}: ${id} is pinned under ${parentId}`);
  }
  return tabs.map(({id, parentId, pinned}) => `${id}${pinned ? "*" : ""}<${parentId ?? ""}`).join(" ");
}

const noted = tabs => tabs.map(({id, note, label}) => [id, note ?? "", label]).sort();

// Random work in the windows of one context: the user's changes, parking, closing, older windows that come back, and
// restarts of the background. The test itself knows which window is the current one. Every write of the context is then
// compared with the one before, field by field: a saved tab may only change to what the current window has, or in a name,
// note or fold that the user just changed, and saved tabs keep their order while no current window is open.
async function randomWork(seed, steps = 25) {
  const pick = random(seed);
  const tabs = pick(2) ? oldTree(pick) : tree();
  let h = await settled(setup({reopenedPagesLoad: Boolean(pick(2)), contexts: undefined, tabs}));
  assert.deepEqual(
    recordOf(h)
      .map(node => [node.id, node.note ?? "", node.label])
      .sort(),
    noted(tabs),
    `seed ${seed}`,
  );
  parkedWindowsReopen(h);
  const log = [];
  const closed = [];
  // The current window, and the windows that can have added each tab.
  let current = windowOf(h);
  let explicit = false;
  const edited = new Set();
  let userClosed = false;
  // Tabs that the user closed in the current window. Parking it never asks about them.
  const closedByHand = new Set();
  let version = 0;
  // Before a step, sometimes: the background stops after some write in it.
  let isStopping = false;
  let isWritten = false;
  let file = sessionFile(h);
  const namesOf = windowId => JSON.stringify(h.firefox.windows.get(windowId)?.values.contextWindow);
  let names = namesOf(current);
  // Until its first change, the record can still have the tree of an earlier version. Every reader sees the settled one.
  let last = structuredClone(h.call("settlePinned", recordOf(h)));
  // Counts the changes of the record. A window that closed as the current one, and comes back while the record is as it
  // was, is the same as the record. The extension looks at it a little later, so another window can have closed by then.
  let revision = 0;
  let state = "";
  const noteRevision = tabs => {
    const next = JSON.stringify(tabs.map(({openedAt: _, lastUsedAt: __, autoSaved: ___, ...node}) => node));
    if (next !== state) revision++;
    state = next;
  };
  const same = new Map();
  let isSure = true;
  let maybe = [];
  noteRevision(stored(h).tabs);
  const isOpen = () => h.firefox.windows.has(current);
  const ownWindows = () => [...h.firefox.windows.values()].filter(win => win.contextId === "work").map(win => win.id);
  const added = new Map();
  const nativeIn = (windowId, id) => h.firefox.windowTabs(windowId).find(item => item.metadata?.id === id);
  // The extension catches what a write throws, so a problem found there is thrown after the step.
  let found = null;
  const sourcesOf = id =>
    [isOpen() ? current : null, ...(isSure ? [] : maybe), ...(added.get(id) ?? [])].flatMap(
      from => nativeIn(from, id) ?? [],
    );
  const problem = text => {
    found ??= new assert.AssertionError({message: `seed ${seed}: ${text} after ${log.join(", ")}`});
  };
  const shown = item => ({
    url: item.url,
    title: item.title,
    pageTitle: item.title,
    pinned: item.pinned,
    cookieStoreId: item.cookieStoreId,
    label: item.metadata.label,
    note: item.metadata.note,
    folded: item.metadata.folded,
  });
  const compare = next => {
    const back = isOpen() ? [] : ownWindows().filter(id => same.get(id) === revision);
    if (!back.length) return compareFrom(next).forEach(problem);
    // One of them became the current one: one that explains the write.
    isSure = false;
    const possible = back.filter(id => {
      current = id;
      return !compareFrom(next).length;
    });
    if (!possible.length) return problem("no window explains a write");
    current = possible[0];
    // Which one it was can stay unknown for a while, when the write is only the user's change.
    for (const id of possible) same.set(id, revision + 1);
    maybe = possible;
  };
  const compareFrom = next => {
    const problems = [];
    const problem = text => problems.push(text);
    const before = new Map(last.map(node => [node.id, node]));
    const after = new Map(next.map(node => [node.id, node]));
    for (const [id, node] of before) {
      const now = after.get(id);
      if (!now) {
        if (!userClosed) problem(`${id} is gone`);
        continue;
      }
      const sources = sourcesOf(id);
      for (const field of new Set([...Object.keys(node), ...Object.keys(now)])) {
        if (JSON.stringify(node[field] ?? null) === JSON.stringify(now[field] ?? null)) continue;
        if (edited.has(`${id} ${field}`) || (field === "title" && edited.has(`${id} label`))) continue;
        if (field === "parentId" && (sources.length || !after.has(node.parentId))) continue;
        // Its parent was unpinned.
        if (field === "parentId" && now.pinned && !after.get(node.parentId).pinned) continue;
        if (field === "title" && sources.length) continue;
        if (sources.some(source => shown(source)[field] === now[field])) continue;
        problem(`${field} of ${id} went from ${node[field]} to ${now[field]}`);
      }
    }
    // After a crash, one of the open windows can be the current one without the test knowing which.
    if (!isOpen() && (isSure || !maybe.some(id => h.firefox.windows.has(id)))) {
      const order = list =>
        list.map(node => node.id).filter(id => before.has(id) && after.has(id) && !sourcesOf(id).length);
      if (order(last).join() !== order(next).join()) problem("the order changed");
    }
    return problems;
  };
  h.firefox.fault.storageSet = values => {
    const context = values["contexts.v1"]?.work;
    if (!context) return false;
    const next = context.tabs.map(comparable);
    if (!explicit) compare(next);
    else isWritten = true;
    noteRevision(context.tabs);
    // Another window's new tabs are its own.
    const known = new Set(last.map(node => node.id));
    for (const {id} of next) {
      if (known.has(id)) continue;
      added.set(
        id,
        ownWindows().filter(windowId => nativeIn(windowId, id)),
      );
    }
    last = next;
    return false;
  };
  for (let i = 0; i < steps; i++) {
    const windows = ownWindows();
    const windowId = windows[pick(windows.length)];
    const tabs = windowId
      ? h.firefox.windowTabs(windowId).filter(item => item.metadata && item.url !== "about:blank")
      : [];
    const item = tabs[pick(tabs.length)];
    const id = item?.metadata.id;
    const choice = pick(22);
    const note = text => log.push(windowId ? `${windowId}: ${text}` : text);
    if (!pick(6)) {
      h = await restart(h, 1 + pick(12));
      isStopping = true;
      log.push("(stops)");
    }
    const {control} = h;
    const before = current;
    const work = async () => {
      if (choice === 0 && item) {
        note(`address of ${id}`);
        await update(h, item.id, {url: page(`v${++version}`)});
      } else if (choice === 1 && item) {
        note(`title of ${id}`);
        await update(h, item.id, {title: `Title ${++version}`});
      } else if (choice < 5 && item) {
        const [field, method, value] = [
          ["note", "tab.note.set", {note: `v${++version}`}],
          ["label", "tab.name.set", {name: `Name ${version}`}],
          ["folded", "tab.fold", {folded: !item.metadata.folded}],
        ][choice - 2];
        note(`${field} of ${id}`);
        edited.add(`${id} ${field}`);
        await h.request(method, {windowId, tabId: id, ...value});
      } else if (choice === 5 && item) {
        const {id: parentId} = tabs[pick(tabs.length)].metadata;
        note(`${id} under ${parentId}`);
        await h.request("tab.reparent", {windowId, tabId: id, parentId: pick(3) ? parentId : null});
      } else if (choice === 6 && item) {
        note(`${id} moves`);
        const index = item.pinned ? 0 : h.firefox.windowTabs(windowId).length - 1;
        await h.firefox.browser.tabs.move(item.id, {windowId, index});
      } else if (choice === 7 && item) {
        note(`pin of ${id}`);
        const pinned = !item.pinned;
        if (pick(3)) {
          note(pinned ? "(pins)" : "(unpins)");
          if (pick(2)) await h.request("tab.pin", {windowId, tabId: id, pinned});
          else await h.firefox.browser.tabs.update(item.id, {pinned});
          return;
        }
        const pins = h.firefox.windowTabs(windowId).filter(other => other.pinned && other.id !== item.id).length;
        await h.firefox.browser.tabs.move(item.id, {windowId, index: pins});
        await update(h, item.id, {pinned});
      } else if (choice === 8 && item && !item.pinned) {
        note(`container of ${id}`);
        const {cookieStoreId} = await h.firefox.browser.contextualIdentities.create({
          name: "W",
          color: "red",
          icon: "x",
        });
        await h.request("tab.reopen-in-container", {windowId, tabIds: [id], containerId: cookieStoreId});
      } else if (choice === 9 && windowId && tabs.length < 12) {
        note("new tab");
        await open(h, page(`v${++version}`), {windowId, title: `Page ${version}`});
      } else if (choice === 10 && tabs.length > 1) {
        note(`${id} closes`);
        userClosed = true;
        if (windowId === current) closedByHand.add(id);
        await h.firefox.browser.tabs.remove(item.id);
      } else if (choice === 11 && !windowId) {
        const {id: tabId} = last[pick(last.length)];
        note(`note of ${tabId} while closed`);
        edited.add(`${tabId} note`);
        await ask(h, "tab.note.set", {contextId: "work", tabId, note: `v${++version}`});
      } else if (choice < 14 && windowId) {
        note("closes");
        closed.push({windowId, revision: windowId === current ? revision : (same.get(windowId) ?? null)});
        await h.firefox.browser.windows.remove(windowId);
      } else if (choice === 14 && windowId) {
        note("parks");
        h.firefox.finishLoading();
        explicit = true;
        isWritten = false;
        const wasSure = isSure;
        const previous = current;
        const parked = new Set(h.firefox.windowTabs(windowId).map(({metadata}) => metadata?.id));
        [current, isSure] = [windowId, true];
        const parking = h.request("context.park", {windowId, drops: last.map(node => node.id)});
        await Promise.race([parking, control?.stopped ?? parking]);
        explicit = false;
        last = recordOf(h);
        // A tab that stays saved because another window shows it belongs to that one from now on.
        for (const {id} of last)
          if (!parked.has(id))
            added.set(
              id,
              ownWindows().filter(other => nativeIn(other, id)),
            );
        // Stopped before the save, it is what it was. Stopped after it, it can still be open.
        if (!isWritten) [current, isSure] = [previous, wasSure];
        else revision++;
        if (!h.firefox.windows.has(windowId)) closed.push({windowId, revision});
      } else if (choice === 15 && !windowId) {
        note("opens");
        const opening = ask(h, "context.open", {contextId: "work"});
        await Promise.race([opening, control?.stopped ?? opening]);
        const [opened] = ownWindows();
        if (opened) [current, isSure] = [opened, true];
        // Until a change is saved, a stop can leave the window before it as good as this one.
        if (!control?.isStopped) revision++;
      } else if (choice < 18 && closed.length) {
        const [back] = closed.splice(pick(closed.length), 1);
        const isCurrent = back.revision === revision && !ownWindows().length;
        const reopened = await reopenWindow(h, back.windowId);
        note(`${back.windowId} comes back as ${reopened}${isCurrent ? ", current" : ""}`);
        if (maybe.includes(back.windowId)) maybe = [...maybe, reopened];
        if (isCurrent) [current, isSure] = [reopened, true];
        else if (back.revision !== null) same.set(reopened, back.revision);
      } else if (choice === 18) {
        note("restart");
        await pass(h, pick(2) * 700);
        h = await restart(h);
      } else if (choice === 19) {
        note("crash");
        // Until Firefox has stored a window's new name, a crash makes it an older one.
        const wasOpen = ownWindows().length > 0;
        if (wasOpen && namesOf(current) !== names) isSure = false;
        file();
        // Nobody knows any more of a tab that opened and closed since Firefox last stored the window.
        const noted = new Set(ownWindows().flatMap(id => h.firefox.windows.get(id).values.closedTabs ?? []));
        for (const id of closedByHand) if (!noted.has(id)) closedByHand.delete(id);
        h = await restart(h);
        // One that closed before the crash can still be the current one, and come back.
        if (wasOpen && !isSure) [current, maybe] = [undefined, [...new Set([...maybe, ...ownWindows()])]];
      } else {
        note("pages load");
        h.firefox.finishLoading();
      }
    };
    if (control && isStopping) {
      await Promise.race([work(), control.stopped]);
      // What the step itself was still doing in Firefox ends before the next one.
      if (control.isStopped) await new Promise(resolve => setTimeout(resolve, 2));
    } else await work();
    await Promise.race([pass(h, [10, 300, 700, 12000][pick(4)]), control?.stopped].filter(Boolean));
    if (isStopping) {
      isStopping = false;
      explicit = false;
      h = await restart(h);
      await pass(h, 700);
    }
    for (const {metadata} of h.firefox.tabs.values()) closedByHand.delete(metadata?.id);
    // The background stopped in the moment of the close, before it could note it.
    if (choice === 10 && control?.isStopped) closedByHand.delete(id);
    if (isOpen() && isSure && !control?.isStopped) {
      const [{drops}] = await ask(h, "context.list", {windowId: current});
      const isCurrent = h.run(`savedWindows.get(${current})?.isCurrent`);
      const asked = isCurrent ? drops.filter(({id}) => closedByHand.has(id)) : [];
      if (asked.length) problem(`parking asks about ${asked.map(({id}) => id)}, which the user closed,`);
    }
    if (current !== before || !pick(4)) {
      file = sessionFile(h);
      names = namesOf(current);
    }
    if (found) throw found;
    if (!pick(3)) {
      await pass(h, 6000);
      edited.clear();
      userClosed = false;
    }
  }
  h.firefox.finishLoading();
  await pass(h, 30000);
  const ids = last.map(node => node.id);
  assert.equal(new Set(ids).size, ids.length, `seed ${seed}`);
  for (const node of last) {
    if (node.parentId && !ids.includes(node.parentId)) problem(`the parent of ${node.id} is missing`);
    const seen = new Set();
    for (let id = node.id; id; id = last.find(other => other.id === id).parentId) {
      if (seen.has(id)) assert.fail(`seed ${seed}: ${node.id} is under itself after ${log.join(", ")}`);
      seen.add(id);
    }
  }
  if (found) throw found;
  shownTree(last, `seed ${seed}: saved, after ${log.join(", ")}`);
  // The current window is followed.
  if (!isOpen() || !isSure) return;
  const saved = new Map(last.map(node => [node.id, node]));
  for (const item of h.firefox.windowTabs(current)) {
    const node = saved.get(item.metadata?.id);
    if (!node && item.url !== "about:blank") problem(`${item.url} is not saved`);
    for (const field of ["url", "note", "label", "folded", "pinned", "cookieStoreId"]) {
      if (item.url === "about:blank" || !node) continue;
      const [wanted, kept] = [shown(item)[field], node[field]];
      if (wanted !== kept) problem(`${field} of ${node.id} is ${kept}, not ${wanted},`);
    }
  }
  if (found) throw found;
  // The saved tabs that are open have the tree of the window.
  const shownTabs = (await h.request("tree.get", {windowId: current})).result.filter(node => saved.has(node.id));
  const shownIds = new Set(shownTabs.map(node => node.id));
  const pruned = [...h.sandbox.pruneTree(last, id => shownIds.has(id))];
  const message = `seed ${seed}: the saved tree after ${log.join(", ")}`;
  const parentsOf = nodes => Object.fromEntries(nodes.map(node => [node.id, node.parentId ?? null]));
  assert.deepEqual(parentsOf(pruned), parentsOf(shownTabs), message);
  // A tab whose saved parent is a closed pinned tab is saved in that one's branch, where it shows again when the parent is
  // back. Among the other pinned tabs, the window can have it elsewhere until then. The rest keeps the window's order.
  const closedPins = new Set(last.filter(node => node.pinned && !shownIds.has(node.id)).map(node => node.id));
  const apart = new Set(last.filter(node => closedPins.has(node.parentId)).map(node => node.id));
  for (const id of h.sandbox.descendantIds(last, [...apart])) apart.add(id);
  const inOrder = nodes =>
    shownTree(
      structuredClone([...h.sandbox.stripOrder(nodes)]).filter(node => !apart.has(node.id)),
      message,
    );
  assert.equal(inOrder(pruned), inOrder(shownTabs), message);
  // While the user has the tabs in another order than the tree, for example a child away from its parent, putting closed
  // tabs back into the list can also put these in the tree's order. The sidebar shows the same tree for both.
  const isInTreeOrder = shownTree(h.sandbox.stripOrder(shownTabs), message) === shownTree(shownTabs, message);
  if (!closedPins.size && (isInTreeOrder || last.every(node => shownIds.has(node.id)))) {
    assert.equal(shownTree(pruned, message), shownTree(shownTabs, message), message);
  }
}

// Pages load in two windows of a context, one that came back and one that had opened blank, while the background's work
// takes a random time. Half a second after the last one, all are saved, or ten times as long after a write as it took.
async function randomTiming(seed) {
  const pick = random(seed);
  const tabs = [tab("t1", null, {active: true}), tab("t2", "t1"), tab("t3", "t1")];
  const h = await settled(setup({contexts: {work: {id: "work", name: "Work", tabs}}}));
  parkedWindowsReopen(h);
  const {clock, events, fault} = h.firefox;
  const first = windowOf(h);
  await ask(h, "tab.close", {windowId: first, tabIds: ["t1"], includeDescendants: true});
  await pass(h, 500);
  const {windowId: blankWindow} = await ask(h, "context.open", {contextId: "work"});
  const [blank] = h.firefox.windowTabs(blankWindow);
  events.tabs.onCreated.fire(structuredClone(blank));
  await pass(h, 100);
  await reopenWindow(h, first);
  await pass(h, pick(2) ? 500 : 12000);
  let busy = 0;
  let isWritten = false;
  let restsUntil = 0;
  slowDown(h, () => {
    const ms = pick(3) ? pick(300) : 0;
    busy += ms;
    return ms;
  });
  const {storageSet} = fault;
  fault.storageSet = values => {
    isWritten ||= Boolean(values["contexts.v1"]);
    return storageSet(values);
  };
  const passTo = async end => {
    for (;;) {
      const next = h.timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      h.timers.splice(h.timers.indexOf(next), 1);
      clock.set(Math.max(next.at, clock.now()));
      busy = 0;
      isWritten = false;
      next.run();
      await h.idle();
      if (isWritten) restsUntil = Math.max(restsUntil, clock.now() + 10 * busy);
    }
    clock.set(Math.max(end, clock.now()));
  };
  const items = [blank.id, native(h, "t2").id, native(h, "t3").id];
  const wanted = new Map();
  for (let i = 1; i <= 12; i++) {
    if (!pick(3)) {
      // Opened and closed at once, which leaves nothing to save.
      const {id} = await open(h, "about:blank", {windowId: h.firefox.tabs.get(items[pick(items.length)]).windowId});
      await h.firefox.browser.tabs.remove(id);
      await passTo(clock.now() + 500 + pick(500));
    }
    const tabId = items[pick(items.length)];
    const url = page(`v${i}`);
    await update(h, tabId, {url});
    await update(h, tabId, {title: `Page ${i}`});
    wanted.set(tabId, url);
    const now = clock.now();
    if (pick(2)) {
      await passTo(now + pick(900));
      continue;
    }
    // One save can be under way, another one can follow it, and the end of a window's return counts as a change.
    await passTo(Math.max(now + 500, restsUntil) + 2000);
    for (const [id, address] of wanted) {
      const {metadata} = h.firefox.tabs.get(id);
      const waited = clock.now() - now;
      assert.equal(nodeOf(h, metadata.id)?.url, address, `seed ${seed}: page ${i}, ${waited} ms later`);
    }
  }
}

test("random timing: a page is saved soon after it loads, however slow the background is", async () => {
  for (let seed = 0; seed < 150; seed++) await randomTiming(seed);
});

test("random work in several windows: only the current window, and the user's changes, replace saved data", async () => {
  // Four of the last numbers once ended with older data, one with a loop of parents, and two with a tab that jumped to the
  // top level when an older window brought back its closed parent. One kept a closed tab as a parent. In the last one, the
  // test took the current window for an older one, after it closed between two crashes (#405). The last three
  // are saved in another order that shows the same tree.
  const known = [3780, 4112, 8234, 12068, 221413, 43862, 901481, 8004657, 11009389, 2894695, 3383358, 27006595];
  for (const seed of [...Array(120).keys(), ...known]) await randomWork(seed);
});

test("a tab dragged to another context's window moves there in one write; one dragged to an unnamed window stays saved", async () => {
  const contexts = {
    work: {id: "work", name: "Work", tabs: tree()},
    home: {id: "home", name: "Home", tabs: [tab("h", null, {active: true})]},
  };
  const h = await settled(setup({contexts, live: ["work", "home"]}));
  const drag = async (id, windowId) => {
    const {id: tabId, windowId: oldWindowId} = native(h, id);
    h.firefox.events.tabs.onDetached.fire(tabId, {oldWindowId, oldPosition: 0});
    await h.firefox.browser.tabs.move(tabId, {windowId, index: -1});
  };
  await drag("b", windowOf(h, "home"));
  await pass(h, 700);
  assert.equal(h.writes.length, 1);
  assert.deepEqual(ids(h), ["root", "a", "a1", "other"]);
  assert.deepEqual(ids(h, "home"), ["h", "b"]);
  const unnamed = [...h.firefox.windows.values()].find(win => !win.contextId).id;
  await drag("other", unnamed);
  await pass(h, 20000);
  assert.deepEqual(ids(h), ["root", "a", "a1", "other"]);
});

test("a tab dragged to an unnamed window and closed there is dropped only if nothing but an auto-save saved it (#255)", async () => {
  for (const isReopened of [false, true]) {
    const h = await settled(setup());
    await open(h, page("new"));
    await pass(h, 700);
    assert.deepEqual(marked(h), ["new"]);
    if (isReopened) {
      const closedId = windowOf(h);
      await closeWindow(h, closedId);
      await pass(h, 700);
      await h.firefox.browser.sessions.restore(`closed-window-${closedId}`);
      await pass(h, 30000);
    }
    const unnamed = [...h.firefox.windows.values()].find(win => !win.contextId).id;
    const find = url => [...h.firefox.tabs.values()].find(item => item.url === page(url));
    for (const url of ["new", "b", "other"]) {
      const {id: tabId, windowId: oldWindowId} = find(url);
      h.firefox.events.tabs.onDetached.fire(tabId, {oldWindowId, oldPosition: 0});
      await h.firefox.browser.tabs.move(tabId, {windowId: unnamed, index: -1});
    }
    await pass(h, 700);
    assert.deepEqual(urls(h), ["root", "a", "a1", "b", "other", "new"], "a tab in another window is not closed");
    await h.firefox.browser.tabs.remove(["new", "b"].map(url => find(url).id));
    await pass(h, 20000);
    assert.deepEqual(urls(h), ["root", "a", "a1", "b", "other"], "the user saved b");
  }
});

test("a window that closes with a tab from a context leaves the tab saved (#255)", async () => {
  const h = await settled(setup());
  const {id: tabId} = await open(h, page("new"));
  await pass(h, 700);
  const {windowId: other} = h.firefox.openWindow([{url: page("x"), active: true}]);
  h.firefox.events.tabs.onDetached.fire(tabId, {oldWindowId: windowOf(h), oldPosition: 0});
  await h.firefox.browser.tabs.move(tabId, {windowId: other, index: -1});
  await pass(h, 700);
  await closeWindow(h, other);
  await pass(h, 20000);
  assert.deepEqual(urls(h), ["root", "a", "a1", "b", "other", "new"]);
});

test("a tab that shows under another parent without moving is saved there", async () => {
  const tabs = [tab("a", null, {active: true}), tab("p", "a"), tab("c", "p"), tab("z")];
  const h = await settled(setup({contexts: {work: {id: "work", name: "Work", tabs}}}));
  await h.firefox.browser.tabs.update(native(h, "p").id, {pinned: true});
  await h.idle();
  // In Firefox's tab strip the user drags c, which followed its pinned parent, behind a.
  await h.firefox.browser.tabs.move(native(h, "c").id, {windowId: windowOf(h), index: 2});
  await pass(h, 20000);
  assert.deepEqual(ids(h), ["p", "a", "c", "z"]);
  await close(h, "p");
  await pass(h, 20000);
  assert.deepEqual(
    stored(h)
      .tabs.filter(({id}) => id !== "p")
      .map(({id, parentId}) => [id, parentId]),
    [
      ["a", null],
      ["c", "a"],
      ["z", null],
    ],
  );
});

test("unnamed, private and archived windows save nothing", async () => {
  const h = await settled(setup({live: []}));
  const before = structuredClone(h.firefox.storage["contexts.v1"]);
  const [unnamed] = [...h.firefox.windows.values()];
  const secret = h.firefox.openWindow([{url: page("secret"), active: true}], {contextId: "work", incognito: true});
  const archived = h.firefox.openWindow([{url: page("old"), active: true}], {contextId: "gone"});
  h.firefox.storage["archivedContexts.v1"] = {gone: {id: "gone", name: "Gone", tabs: [tab("g")], archivedAt: 1}};
  const archive = structuredClone(h.firefox.storage["archivedContexts.v1"]);
  for (const windowId of [unnamed.id, secret.windowId, archived.windowId]) {
    const created = await h.firefox.browser.tabs.create({
      windowId,
      url: page("x"),
      incognito: windowId === secret.windowId,
    });
    h.firefox.events.tabs.onCreated.fire(created);
    h.firefox.events.tabs.onActivated.fire({windowId, tabId: created.id});
    h.firefox.events.tabs.onMoved.fire(created.id, {windowId, fromIndex: 0, toIndex: 1});
  }
  await pass(h, 20000);
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.firefox.storage["contexts.v1"], before);
  assert.deepEqual(h.firefox.storage["archivedContexts.v1"], archive);
});

test("changes that a stopped background did not save are saved when it starts again", async () => {
  const h = await settled(setup());
  await open(h, page("new"));
  assert.equal(h.writes.length, 0);
  h.timers.length = 0;
  for (const group of Object.values(h.firefox.events)) for (const event of Object.values(group)) event.listeners = [];
  const again = {...h, ...loadBackground(h.firefox, {globals: h.globals})};
  await pass(again, 1000);
  assert.deepEqual(urls(h), ["root", "a", "a1", "b", "other", "new"]);
  await pass(again, 20000);
  assert.equal(h.writes.length, 1);
});

test("a save that fails is tried again", async () => {
  const h = await settled(setup());
  const {storageSet} = h.firefox.fault;
  h.firefox.fault.storageSet = values => Boolean(values["contexts.v1"]);
  await open(h, page("new"));
  await pass(h, 1000);
  h.firefox.fault.storageSet = storageSet;
  assert.equal(ids(h).length, 5);
  await pass(h, 15000);
  assert.equal(ids(h).length, 6);
});

test("parking right after a change saves the window as it is, and no later save changes it", async () => {
  const h = await settled(setup());
  await close(h, "other");
  await open(h, page("new"));
  const reply = await h.request("context.park", {windowId: windowOf(h)});
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(urls(h), ["root", "a", "a1", "b", "new"]);
  const before = structuredClone(stored(h));
  await pass(h, 20000);
  assert.deepEqual(stored(h), before);
});

test("a page that failed to load keeps its own title", async () => {
  const h = await settled(setup());
  const {id} = native(h, "b");
  await update(h, id, {title: "example.com/b", status: "loading"});
  await update(h, id, {title: "Problem loading page"});
  await update(h, id, {favIconUrl: "chrome://global/skin/icons/info.svg", status: "complete"});
  await pass(h, 20000);
  assert.equal(stored(h).tabs.find(node => node.id === "b").title, "b");
});

test("pinning, unpinning and a tree from before the rule for pinned tabs are saved as the window shows them", async () => {
  // Saved by an earlier version: pin is pinned under an unpinned tab.
  const old = [
    tab("pin", "mid", {pinned: true, note: "Keep", label: "Mine", folded: true}),
    tab("root", null, {active: true}),
    tab("mid", "root", {note: "Middle"}),
    tab("kid", "pin", {label: "Kid"}),
    tab("last", "root"),
  ];
  const h = await settled(setup({tabs: old}));
  const windowId = windowOf(h);
  const check = async expected => {
    await pass(h, 30000);
    const open = (await h.request("tree.get", {windowId: windowOf(h)})).result;
    assert.equal(shownTree(stored(h).tabs, "saved"), expected);
    assert.equal(shownTree(open, "open"), expected);
    const {pin, mid, kid} = Object.fromEntries(stored(h).tabs.map(node => [node.id, node]));
    assert.deepEqual([pin.note, pin.label, pin.folded, mid.note, kid.label], ["Keep", "Mine", true, "Middle", "Kid"]);
  };
  await check("pin*< kid<pin root< mid<root last<root");
  await h.request("tab.pin", {windowId, tabId: "mid", pinned: true});
  await check("mid*< pin*<mid kid<pin root< last<root");
  await h.firefox.browser.tabs.update(native(h, "pin").id, {pinned: false});
  await check("mid*< pin<mid kid<pin root< last<root");
  await h.request("tab.pin", {windowId, tabId: "mid", pinned: false});
  await check("root< mid<root pin<mid kid<pin last<root");
  // A pin is saved right away, so closing the window keeps it, and Firefox brings the same tree back.
  await h.request("tab.pin", {windowId, tabId: "pin", pinned: true});
  await pass(h, 700);
  await closeWindow(h, windowId);
  await pass(h, 20000);
  assert.equal(shownTree(stored(h).tabs, "closed"), "pin*< kid<pin root< mid<root last<root");
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await check("pin*< kid<pin root< mid<root last<root");
  // Its branch is remembered by Firefox, not by the saved context.
  await h.request("tab.pin", {windowId: windowOf(h), tabId: "pin", pinned: false});
  await check("root< mid<root pin<mid kid<pin last<root");
  await h.request("tab.pin", {windowId: windowOf(h), tabId: "pin", pinned: true});
  await h.request("context.park", {windowId: windowOf(h)});
  await h.request("context.open", {contextId: "work"});
  await check("pin*< kid<pin root< mid<root last<root");
});

test("a closed pinned tab that stays saved does not take an open child along when its parent is unpinned", async () => {
  const pin = {pinned: true};
  const tabs = [
    tab("a", null, pin),
    tab("b", "a", pin),
    tab("c", "b", pin),
    tab("kid", "c"),
    tab("z", null, {active: true}),
  ];
  const h = await settled(setup({tabs}));
  await close(h, "c");
  await h.request("tab.pin", {windowId: windowOf(h), tabId: "b", pinned: false});
  await pass(h, 30000);
  const open = (await h.request("tree.get", {windowId: windowOf(h)})).result;
  assert.equal(shownTree(open, "open"), "a*< b<a kid<b z<");
  const saved = stored(h).tabs;
  assert.deepEqual(saved.map(node => node.id).sort(), ["a", "b", "c", "kid", "z"], "the closed tab stays saved");
  assert.equal(
    shownTree(
      saved.filter(node => node.id !== "c"),
      "saved",
    ),
    "a*< b<a kid<b z<",
  );
});

test("settlePinned ends for a loop of unpinned tabs above a pinned one, and changes nothing the second time", () => {
  const h = loadBackground(createFirefox());
  const run = tabs => structuredClone([...h.call("settlePinned", tabs)]);
  assert.equal(
    shownTree(run([tab("p", "x", {pinned: true}), tab("x", "y"), tab("y", "x"), tab("k", "p")]), "loop"),
    "p*< k<p x< y<x",
  );
  for (let seed = 1; seed <= 1000; seed++) {
    const pick = random(seed);
    const tabs = randomTree(pick, "t", 1 + pick(12)).map((node, _, all) => {
      return pick(4) ? node : {...node, parentId: all[pick(all.length)].id};
    });
    const once = run(tabs);
    shownTree(once, `seed ${seed}`);
    assert.deepEqual(run(once), once, `seed ${seed}`);
    assert.deepEqual(once.map(node => node.id).sort(), tabs.map(node => node.id).sort(), `seed ${seed}`);
    assert.equal(h.call("withoutLoops", once).length, once.length);
  }
});

// Trees of up to 14 tabs with parents, pins and holes, from a seeded generator.
function random(seed) {
  let state = seed;
  return n => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
}
function randomTree(pick, prefix, count) {
  const pinned = pick(3);
  return Array.from({length: count}, (_, i) => ({
    ...tab(`${prefix}${i}`, i && pick(3) ? `${prefix}${pick(i)}` : null),
    pinned: i < pinned,
  }));
}

test("restoredTree puts tabs where a search for each one would", () => {
  const h = loadBackground(createFirefox());
  h.run(`function searchedTree(undo, current) {
    const tabs = [...current];
    const known = new Map(current.map(tab => [tab.id, tab.pinned]));
    const nodes = new Map(undo.tabs.map(tab => [tab.id, tab]));
    for (let index = undo.order.length - 1; index >= 0; index--) {
      const {id, pinned} = undo.order[index];
      if (!nodes.has(id) || known.has(id)) continue;
      tabs.splice(recordedPosition(undo.order, index, tabs, known), 0, nodes.get(id));
      known.set(id, pinned);
    }
    return tabs.map(tab => tab.id);
  }`);
  const settle = h.sandbox.settlePinned;
  for (let seed = 1; seed <= 3000; seed++) {
    const pick = random(seed);
    const order = randomTree(pick, "t", 1 + pick(14));
    const kept = order.filter(() => pick(2));
    const current = [
      ...randomTree(pick, "n", pick(4)),
      ...kept.map(node => ({...node, pinned: pick(8) ? node.pinned : !node.pinned})),
    ]
      .sort(() => pick(3) - 1)
      .sort((a, b) => b.pinned - a.pinned);
    const undo = {order, tabs: order.filter(() => pick(5)), links: []};
    const wanted = [...h.call("searchedTree", undo, current)];
    h.sandbox.settlePinned = tabs => tabs;
    const unsettled = structuredClone([...h.call("restoredTree", undo, current)]);
    h.sandbox.settlePinned = settle;
    assert.deepEqual(
      unsettled.map(node => node.id),
      wanted,
      `seed ${seed}`,
    );
    // The recorded parents and the pins of now can put a pinned tab under an unpinned one. Such a tab moves out with its
    // branch, as when the user pins it, and every other tab stays at the place it was searched for.
    const found = structuredClone([...h.call("restoredTree", undo, current)]);
    const byId = new Map(unsettled.map(node => [node.id, node]));
    const leaves = id => byId.get(id)?.pinned && byId.get(byId.get(id).parentId)?.pinned === false;
    const moves = id => Boolean(id) && (leaves(id) || moves(byId.get(id).parentId));
    const staying = ids => ids.filter(id => !moves(id));
    const placed = found.map(node => node.id);
    assert.deepEqual(staying(placed), staying(wanted), `seed ${seed}`);
    assert.deepEqual([...placed].sort(), [...wanted].sort(), `seed ${seed}`);
    shownTree(found, `seed ${seed}`);
  }
});

test("random open and saved trees: every tab once, no cycles, and a second save changes nothing", async () => {
  for (let seed = 1; seed <= 150; seed++) {
    const pick = random(seed);
    const tabs = randomTree(pick, "t", 2 + pick(12));
    tabs[pick(tabs.length)].active = true;
    const h = await settled(setup({tabs}));
    const closing = tabs.filter(() => !pick(3)).slice(1);
    for (const {id} of closing) await h.firefox.browser.tabs.remove(native(h, id).id);
    await open(h, page("new"), {index: pick(4) + 3});
    const left = h.firefox.windowTabs(windowOf(h));
    const moved = left[pick(left.length)];
    await h.firefox.browser.tabs.move(moved.id, {windowId: windowOf(h), index: moved.pinned ? 0 : -1});
    await pass(h, 700);
    const saved = stored(h).tabs;
    const wanted = [
      ...tabs.map(node => node.id),
      native(h, saved.find(node => node.url === page("new")).id).metadata.id,
    ];
    assert.deepEqual(saved.map(node => node.id).sort(), wanted.sort(), `seed ${seed}`);
    const parents = new Map(saved.map(node => [node.id, node.parentId]));
    for (const {id} of saved) {
      let steps = 0;
      for (let parent = parents.get(id); parent; parent = parents.get(parent)) {
        assert.ok(parents.has(parent) && steps++ < saved.length, `seed ${seed}: the parents of ${id}`);
      }
    }
    const writes = h.writes.length;
    await update(h, moved.id, {status: "complete"});
    await pass(h, 20000);
    assert.equal(h.writes.length, writes, `seed ${seed}`);
  }
});

// Chrome reopens a tab without its node, and one whose window is gone in the window it is told (chrome/compat.js).
function reopensLikeChrome(h, windowId, closed) {
  h.firefox.recentlyClosed.unshift({
    lastModified: h.firefox.clock.now(),
    tab: {sessionId: "9", windowId, nodeIsLost: true, ...closed},
  });
  const asked = [];
  h.firefox.browser.sessions.restore = async (...args) => {
    asked.push(args);
    h.firefox.recentlyClosed.shift();
    const {url, title} = closed;
    const options = {windowId: args[1] ?? windowId, url, title, active: true, index: 0};
    const reopened = await h.firefox.browser.tabs.create(options);
    h.firefox.events.tabs.onCreated.fire(structuredClone(reopened));
    return {tab: reopened};
  };
  return asked;
}

function workAndHome() {
  const home = [tab("h1", null, {active: true}), tab("h2")];
  const contexts = {
    work: {id: "work", name: "Work", tabs: tree()},
    home: {id: "home", name: "Home", tabs: home},
  };
  return setup({contexts, live: ["work", "home"]});
}

test("a tab whose window is gone is reopened in the window that asked, and saved there", async () => {
  const h = workAndHome();
  await pass(h, 20000);
  const work = windowOf(h);
  const asked = reopensLikeChrome(h, 0, {url: page("lost"), title: "Lost", windowIsGone: true});
  const reply = await h.request("tab.closed.restore", {windowId: work, latest: true});
  assert.deepEqual(reply.result, {windowId: work});
  assert.deepEqual(asked, [["9", work]]);
  await pass(h, 20000);
  assert.deepEqual(urls(h, "home"), ["h1", "h2"]);
  assert.ok(urls(h).includes("lost"));
});

test("Reopen closed tab leaves a tab of another open window to that one", async () => {
  const h = workAndHome();
  await pass(h, 20000);
  const [work, home] = [windowOf(h), windowOf(h, "home")];
  const asked = reopensLikeChrome(h, home, {url: page("theirs"), title: "Theirs"});
  assert.equal((await h.request("tab.closed.restore", {windowId: work, latest: true})).code, "noClosedTab");
  assert.deepEqual(asked, []);
  assert.deepEqual((await h.request("tab.closed.restore", {windowId: home, latest: true})).result, {windowId: home});
  assert.deepEqual(asked, [["9"]], "its own window is there, so the browser finds it");
});

test("Reopen closed tab brings back the window's own tabs before those of a closed window", async () => {
  const h = workAndHome();
  await pass(h, 20000);
  const work = windowOf(h);
  reopensLikeChrome(h, work, {url: page("own"), title: "Own"});
  await pass(h, 5000);
  const asked = reopensLikeChrome(h, 0, {sessionId: "10", url: page("lost"), title: "Lost", windowIsGone: true});
  await h.request("tab.closed.restore", {windowId: work, latest: true});
  assert.deepEqual(asked, [["9"]]);
});

test("a tab that Chrome reopens takes the place of its saved tab, found by address and title", async () => {
  const h = workAndHome();
  await pass(h, 20000);
  const work = windowOf(h);
  const before = shape(stored(h));
  const [a] = h.firefox.windowTabs(work).filter(item => item.url === page("a"));
  await h.request("tab.close", {windowId: work, tabIds: ["a"]});
  await pass(h, 20000);
  reopensLikeChrome(h, work, {url: page("a"), title: a.title});
  assert.equal((await h.request("tab.closed.restore", {windowId: work, latest: true})).ok, true);
  await pass(h, 20000);
  const inactive = tabs => tabs.map(node => ({...node, active: false}));
  assert.deepEqual(inactive(shape(stored(h))), inactive(before));

  // Another title at the same address can be another page, so that one is saved on its own.
  await h.request("tab.close", {windowId: work, tabIds: ["a"]});
  await pass(h, 20000);
  reopensLikeChrome(h, work, {url: page("a"), title: "Another page"});
  await h.request("tab.closed.restore", {windowId: work, latest: true});
  await pass(h, 20000);
  assert.equal(urls(h).filter(url => url === "a").length, 2);
});
