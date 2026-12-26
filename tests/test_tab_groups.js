"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

// A window bound to the context "home" with the given tabs, and helpers that read it as a user sees it.
function setup(tabs, options = {}) {
  const contexts = {
    home: {id: "home", name: "Home", tabs},
    ...options.contexts,
  };
  const firefox = createFirefox({contexts, live: ["home"], ...options.firefox});
  const background = loadBackground(firefox);
  const windowId = [...firefox.windows.keys()][0];
  const request = async (method, params = {}) => {
    const reply = await background.request(method, {windowId, ...params});
    assert.equal(reply.ok, true, `${method}: ${reply.error}`);
    return reply.result;
  };
  const names = new Map();
  const nativeStrip = (id = windowId) =>
    firefox
      .windowTabs(id)
      .map(item => `${item.metadata?.id ?? "?"}${item.groupId ? `:${names.get(item.groupId) ?? "new"}` : ""}`)
      .join(" ");
  const group = async (name, tabIds, extra = {}) => {
    const created = await request("group.create", {tabIds, title: name, ...extra});
    names.set(created.id, name);
    return created.id;
  };
  const parents = async (id = windowId) =>
    Object.fromEntries((await request("tree.get", {windowId: id})).map(node => [node.id, node.parentId]));
  const native = id => firefox.windowTabs(windowId).find(item => item.metadata?.id === id).id;
  const contextWindow = contextId => [...firefox.windows.values()].find(win => win.contextId === contextId)?.id;
  return {firefox, background, windowId, request, nativeStrip, group, parents, native, contextWindow};
}

const row = (...ids) => ids.map(id => tab(id));

test("grouping a tab takes its branch and creates Firefox's own group", async () => {
  const {request, group, nativeStrip, parents} = setup([...row("a", "b"), tab("b1", "b"), ...row("c")]);
  const id = await group("Trip", ["b"], {color: "green"});

  assert.equal(nativeStrip(), "a b:Trip b1:Trip c");
  assert.deepEqual(await request("group.list"), [{id, title: "Trip", color: "green", collapsed: false, note: ""}]);
  assert.deepEqual(await parents(), {a: null, b: null, b1: "b", c: null});
});

test("grouping tabs that are apart brings them together at the first one", async () => {
  const {group, nativeStrip} = setup(row("a", "b", "c", "d"));
  await group("G", ["d", "b"]);
  assert.equal(nativeStrip(), "a b:G d:G c");
});

test("a group made from inside a branch goes after the branch, and its tabs return when ungrouped", async () => {
  const {request, group, nativeStrip, parents} = setup([
    tab("p"),
    tab("p1", "p"),
    tab("p2", "p"),
    tab("p3", "p"),
    tab("z"),
  ]);
  const groupId = await group("G", ["p2"]);
  assert.equal(nativeStrip(), "p p1 p3 p2:G z");
  assert.equal((await parents()).p2, null);

  await request("group.ungroup", {groupId});
  assert.equal((await parents()).p2, "p");
  assert.deepEqual(await request("group.list"), []);
});

test("a tab whose parent is outside its group shows under its nearest ancestor inside it", async () => {
  const {firefox, parents} = setup([tab("a"), tab("b", "a"), tab("c", "b")]);
  const [a, b, c] = firefox.windowTabs([...firefox.windows.keys()][0]).map(item => item.id);
  await firefox.browser.tabs.group({tabIds: [a, c]});
  assert.deepEqual(await parents(), {a: null, b: null, c: "a"});
  await firefox.browser.tabs.group({tabIds: [b]});
  assert.equal((await parents()).c, "a");
});

test("pinned tabs cannot be grouped", async () => {
  const {background, windowId, nativeStrip} = setup([tab("a", null, {pinned: true}), tab("b")]);
  const reply = await background.request("group.create", {windowId, tabIds: ["a"]});
  assert.equal(reply.code, "groupPinned");
  assert.equal(nativeStrip(), "a b");
});

test("dropping a tab beside a grouped tab joins the group; dropping it outside leaves", async () => {
  const {request, group, nativeStrip, parents} = setup([...row("a", "b", "c", "d"), tab("d1", "d")]);
  await group("G", ["b", "c"]);

  await request("tab.place", {tabId: "d", targetId: "c", position: "after"});
  assert.equal(nativeStrip(), "a b:G c:G d:G d1:G");
  assert.equal((await parents()).d1, "d");

  await request("tab.place", {tabId: "d", targetId: "a", position: "before"});
  assert.equal(nativeStrip(), "d d1 a b:G c:G");

  await request("tab.place", {tabId: "a", targetId: "b", position: "inside"});
  assert.equal(nativeStrip(), "d d1 b:G a:G c:G");
  assert.equal((await parents()).a, "b");

  await request("tab.place", {tabId: "b", targetId: "d", position: "after"});
  assert.equal(nativeStrip(), "d d1 b a c:G");
});

test("moving a tab across a group never pulls the group's tabs apart", async () => {
  const {request, group, nativeStrip} = setup(row("a", "b", "c", "d", "e"));
  const id = await group("G", ["b", "c", "d"]);
  await request("tab.place", {tabId: "a", targetId: "e", position: "before"});
  assert.equal(nativeStrip(), "b:G c:G d:G a e");
  await request("tab.place", {tabId: "e", targetId: "b", position: "before"});
  assert.equal(nativeStrip(), "e:G b:G c:G d:G a");
  assert.equal((await request("group.list"))[0].id, id);
});

test("a new tab below a grouped tab joins its group, and one below the tab before it does not", async () => {
  const {request, group, firefox, windowId} = setup(row("a", "b", "c"));
  const id = await group("G", ["b"]);
  const joined = await request("tab.open", {url: "about:newtab", afterId: "b"});
  const outside = await request("tab.open", {url: "about:newtab", afterId: "a"});
  const byId = new Map(firefox.windowTabs(windowId).map(item => [item.id, item]));
  assert.equal(byId.get(joined.tabId).groupId, id);
  assert.equal(byId.get(outside.tabId).groupId, undefined);
});

test("a group's name, color, folding and note can change", async () => {
  const {background, windowId, request, group} = setup(row("a", "b"));
  const groupId = await group("G", ["b"]);
  await request("group.update", {groupId, title: " Trip ", color: "red", collapsed: true});
  await request("group.note.set", {groupId, note: "Book by Friday"});
  assert.deepEqual(await request("group.list"), [
    {id: groupId, title: "Trip", color: "red", collapsed: true, note: "Book by Friday"},
  ]);
  const bad = params => background.request("group.update", {windowId, groupId, ...params});
  assert.equal((await bad({color: "teal"})).code, "groupColor");
  assert.equal((await bad({title: "x".repeat(201)})).code, "groupTitleLength");
  assert.equal((await background.request("group.note.set", {windowId, groupId: 1, note: ""})).code, "groupMissing");
});

test("parking and reopening a context brings its groups and their notes back", async () => {
  const {firefox, request, group, nativeStrip, contextWindow} = setup([tab("a"), tab("b"), tab("b1", "b"), tab("c")]);
  const groupId = await group("Trip", ["b"], {color: "pink"});
  await request("group.update", {groupId, collapsed: true});
  await request("group.note.set", {groupId, note: "Remember"});
  await request("context.park");

  const saved = firefox.storage["contexts.v1"].home;
  assert.deepEqual(saved.groups, [{id: groupId, title: "Trip", color: "pink", collapsed: true, note: "Remember"}]);
  assert.deepEqual(
    saved.tabs.map(item => item.groupId),
    [undefined, groupId, groupId, undefined],
  );

  await request("context.open", {contextId: "home"});
  const windowId = contextWindow("home");
  assert.equal(nativeStrip(windowId), "a b:new b1:new c");
  const [group2] = await request("group.list", {windowId});
  assert.notEqual(group2.id, groupId);
  assert.deepEqual({...group2, id: 0}, {id: 0, title: "Trip", color: "pink", collapsed: true, note: "Remember"});
});

test("saving a context whose groups are gone drops them from the saved context", async () => {
  const {firefox, request, group} = setup(row("a", "b"));
  const groupId = await group("G", ["a"]);
  await request("context.save");
  assert.equal(firefox.storage["contexts.v1"].home.groups.length, 1);
  await request("group.ungroup", {groupId});
  await request("context.save");
  assert.equal("groups" in firefox.storage["contexts.v1"].home, false);
});

test("a whole group moves to another context with its note; part of one moves as plain tabs", async () => {
  const {request, group, nativeStrip, contextWindow} = setup(row("a", "b", "c", "d"), {
    contexts: {away: {id: "away", name: "Away", tabs: [tab("x", null, {active: true})]}},
  });
  const groupId = await group("G", ["b", "c"]);
  await request("group.note.set", {groupId, note: "Kept"});
  await request("group.move", {groupId, contextId: "away"});
  assert.equal(nativeStrip(), "a d");
  const away = contextWindow("away");
  assert.equal(nativeStrip(away), "x b:new c:new");
  const [moved] = await request("group.list", {windowId: away});
  assert.equal(moved.title, "G");
  assert.equal(moved.note, "Kept");

  await request("tab.move", {windowId: away, contextId: "home", tabIds: ["b"]});
  assert.equal(nativeStrip(), "a d b");
  assert.equal(nativeStrip(away), "x c:new");
});

test("a failed move puts the group back", async () => {
  const {firefox, background, windowId, request, group, nativeStrip} = setup(row("a", "b", "c", "d"), {
    contexts: {away: {id: "away", name: "Away", tabs: [tab("x", null, {active: true})]}},
  });
  const groupId = await group("G", ["b", "c"]);
  await request("group.note.set", {groupId, note: "Kept"});
  firefox.fault.storageSet = values => "contexts.v1" in values;
  const reply = await background.request("group.move", {windowId, groupId, contextId: "away"});
  assert.equal(reply.ok, false);
  firefox.fault.storageSet = null;
  assert.equal(nativeStrip(), "a b:new c:new d");
  const [restored] = await request("group.list");
  assert.equal(restored.title, "G");
  assert.equal(restored.note, "Kept");
});

test("closing a group closes its tabs, and Undo brings the group back in place", async () => {
  const {request, group, nativeStrip} = setup(row("a", "b", "c", "d"));
  const groupId = await group("G", ["b", "c"], {color: "cyan"});
  await request("group.note.set", {groupId, note: "Kept"});
  assert.deepEqual(await request("group.close", {groupId}), {closed: 2});
  assert.equal(nativeStrip(), "a d");

  await request("branch.undo");
  assert.equal(nativeStrip(), "a b:new c:new d");
  const [restored] = await request("group.list");
  assert.deepEqual({...restored, id: 0}, {id: 0, title: "G", color: "cyan", collapsed: false, note: "Kept"});
});

test("Undo close branch puts tabs back in the group that stayed open", async () => {
  const {request, group, nativeStrip} = setup([tab("a"), tab("b"), tab("b1", "b"), tab("c"), tab("d")]);
  await group("G", ["a", "b", "c"]);
  await request("tab.close", {tabIds: ["b"], includeDescendants: true});
  assert.equal(nativeStrip(), "a:G c:G d");
  await request("branch.undo");
  assert.equal(nativeStrip(), "a:G b:G b1:G c:G d");
});

test("a group can move past tabs, branches and other groups, but never into one", async () => {
  const {request, group, nativeStrip} = setup([tab("a"), tab("a1", "a"), ...row("b", "c", "d")]);
  const g = await group("G", ["b"]);
  const h = await group("H", ["c", "d"]);
  await request("group.place", {groupId: g, targetGroupId: h, position: "after"});
  assert.equal(nativeStrip(), "a a1 c:H d:H b:G");
  await request("group.place", {groupId: g, targetId: "a", position: "before"});
  assert.equal(nativeStrip(), "b:G a a1 c:H d:H");
  await request("group.place", {groupId: h, targetId: "b", position: "before"});
  assert.equal(nativeStrip(), "c:H d:H b:G a a1");
  await request("group.place", {groupId: h, targetId: "a", position: "after"});
  assert.equal(nativeStrip(), "b:G a a1 c:H d:H");
});

test("closing tabs of a parked context drops a group without tabs", async () => {
  const {firefox, request, group} = setup(row("a", "b", "c"));
  await group("G", ["b"]);
  await request("context.park");
  await request("tab.close", {contextId: "home", tabIds: ["b"]});
  assert.equal("groups" in firefox.storage["contexts.v1"].home, false);
});

test("approved changes from a client keep whole groups and refuse a parent in another group", async () => {
  const {firefox, background, request, group} = setup(row("a", "b", "c", "d"), {
    contexts: {away: {id: "away", name: "Away", tabs: [tab("x", null, {active: true})]}},
  });
  await group("G", ["b", "c"]);
  await request("context.park");
  const state = await background.call("actionSteps", [
    {type: "move", contextId: "home", destinationId: "away", tabIds: ["b", "c"]},
  ]);
  await background.call("applyActionStep", JSON.parse(JSON.stringify(state.steps[0])));
  const {home, away} = firefox.storage["contexts.v1"];
  assert.equal("groups" in home, false);
  assert.deepEqual(
    away.groups.map(item => item.title),
    ["G"],
  );
  await assert.rejects(
    background.call("actionSteps", [{type: "reparent", contextId: "away", tabId: "x", parentId: "b"}]),
    /same Firefox tab group/,
  );
});

test("a window that Firefox does not close keeps its groups", async () => {
  const {firefox, background, windowId, request, group, nativeStrip} = setup(row("a", "b", "c"));
  const groupId = await group("G", ["b"]);
  await request("group.note.set", {groupId, note: "Kept"});
  firefox.browser.windows.remove = async () => {
    throw new Error("Simulated close failure");
  };
  assert.equal((await background.request("context.park", {windowId})).ok, false);
  assert.equal(nativeStrip(), "a b:new c");
  const [kept] = await request("group.list");
  assert.equal(kept.note, "Kept");

  await request("group.ungroup", {groupId: kept.id});
  firefox.events.sessions.onChanged.fire();
  await request("tree.get");
  await request("tree.get");
  assert.deepEqual(await request("group.list"), [], "the user's Ungroup is not undone later");
});

test("a tab can go before, after, or into a group, also when it is the group's only tab", async () => {
  const {request, group, nativeStrip} = setup([...row("a", "b"), tab("p"), tab("p1", "p"), tab("z")]);
  const groupId = await group("G", ["b"]);
  await request("tab.place", {tabId: "p1", targetGroupId: groupId, position: "inside"});
  assert.equal(nativeStrip(), "a b:G p1:G p z");
  await request("tab.place", {tabId: "p1", targetGroupId: groupId, position: "before"});
  assert.equal(nativeStrip(), "a p1 b:G p z");
  await request("tab.place", {tabId: "a", targetGroupId: groupId, position: "after"});
  assert.equal(nativeStrip(), "p1 b:G a p z");
  await request("tab.place", {tabId: "b", targetGroupId: groupId, position: "after"});
  assert.equal(nativeStrip(), "p1 b a p z");
  assert.deepEqual(await request("group.list"), []);
});

// The strip in the order of the tree, so that a mismatch shows both.
async function assertStripFollowsTree({request, firefox, windowId}) {
  const tree = await request("tree.get");
  const walk = parentId => tree.filter(node => node.parentId === parentId).flatMap(({id}) => [id, ...walk(id)]);
  assert.deepEqual(
    firefox.windowTabs(windowId).map(item => item.metadata.id),
    walk(null),
  );
}

test("a parent that joins the group of its child takes it back, in the tab strip too (#276)", async () => {
  for (const place of [
    groupId => ["tab.place", {tabId: "p", targetGroupId: groupId, position: "inside"}],
    () => ["tab.place", {tabId: "p", targetId: "x", position: "after"}],
    () => ["tab.place", {tabId: "p", targetId: "c", position: "inside"}],
    groupId => ["group.add", {tabIds: ["p"], groupId}],
  ]) {
    const page = setup([tab("p"), tab("c", "p"), tab("c1", "c"), ...row("x", "z")]);
    const groupId = await page.group("G", ["c", "x"]);
    assert.equal(page.nativeStrip(), "p c:G c1:G x:G z");
    const [method, params] = place(groupId);
    await page.request(method, params);
    const {p, c} = await page.parents();
    if (params.targetId === "c") assert.deepEqual([p, c], ["c", null]);
    else assert.deepEqual([p, c], [null, "p"]);
    assert.equal((await page.request("tree.get")).find(({id}) => id === "p").groupId, groupId);
    await assertStripFollowsTree(page);
  }
});

test("a parent that leaves the group finds its children outside, in the tab strip too (#276)", async () => {
  const page = setup([tab("p"), tab("c", "p"), ...row("x", "z")]);
  await page.group("G", ["p", "x"], {includeDescendants: false});
  assert.equal((await page.parents()).c, null);
  await page.request("tab.place", {tabId: "p", targetId: "z", position: "after"});
  assert.equal((await page.parents()).c, "p");
  await assertStripFollowsTree(page);
});

test("a parent that comes back from another window into the group of its child takes it back (#276)", async () => {
  const page = setup([tab("p"), tab("c", "p"), ...row("x")], {
    contexts: {away: {id: "away", name: "Away", tabs: row("y")}},
    firefox: {live: ["home", "away"]},
  });
  await page.group("G", ["c", "x"]);
  const away = page.contextWindow("away");
  await page.request("tab.move", {tabIds: ["p"], targetWindowId: away});
  const back = {windowId: away, targetWindowId: page.windowId, tabIds: ["p"], targetId: "x", position: "after"};
  await page.request("tab.move", back);
  assert.equal((await page.parents()).c, "p");
  assert.equal(page.nativeStrip(), "x:G p:G c:G");
});

test("Add to group puts the chosen tabs at the group's top level, with their branches (#276)", async () => {
  const page = setup([tab("p"), tab("c", "p"), tab("c1", "c"), tab("q"), tab("q1", "q"), tab("z")]);
  const groupId = await page.group("G", ["p"], {includeDescendants: false});
  assert.equal(page.nativeStrip(), "p:G c c1 q q1 z");
  await page.request("group.add", {groupId, tabIds: ["c", "q1"]});
  const {p, c, c1, q1} = await page.parents();
  assert.deepEqual({p, c, c1, q1}, {p: null, c: null, c1: "c", q1: null});
  assert.equal(page.nativeStrip(), "p:G c:G c1:G q1:G q z");

  await page.request("group.remove", {tabIds: ["q1"]});
  assert.equal((await page.parents()).q1, "q", "a parent outside the group takes its tab back");
});

test("Remove from group puts a tab back beside its parent, in the tab strip too (#337)", async () => {
  const page = setup([tab("p"), tab("k", "p"), tab("k1", "k"), ...row("m"), tab("q"), tab("l", "q"), ...row("z")]);
  const groupId = await page.group("G", ["k", "l"]);
  await page.request("group.place", {groupId, targetId: "z", position: "after"});
  assert.equal(page.nativeStrip(), "p m q z k:G k1:G l:G");
  await page.request("group.remove", {tabIds: ["k"]});
  assert.equal(page.nativeStrip(), "p k k1 m q z l:G");
  await page.request("group.ungroup", {groupId});
  assert.equal(page.nativeStrip(), "p k k1 m q l z");
  assert.deepEqual(await page.parents(), {p: null, k: "p", k1: "k", m: null, q: null, l: "q", z: null});
});

test("Add to group keeps a parent and its child from another group together (#337)", async () => {
  const page = setup([tab("p"), tab("c", "p"), ...row("x", "z")]);
  const one = await page.group("One", ["c"]);
  const groupId = await page.group("Two", ["x"]);
  await page.request("group.place", {groupId: one, targetId: "z", position: "after"});
  assert.equal(page.nativeStrip(), "p x:Two z c:One");
  await page.request("group.add", {groupId, tabIds: ["p", "c"]});
  assert.equal((await page.parents()).c, "p");
  await assertStripFollowsTree(page);
});

test("a new group of a parent and its child from two groups keeps them in tree order (#337)", async () => {
  const page = setup([tab("p"), tab("c", "p"), ...row("x", "y")]);
  const one = await page.group("One", ["c", "x"]);
  await page.request("group.place", {groupId: one, targetId: "p", position: "before"});
  assert.equal(page.nativeStrip(), "c:One x:One p y");
  await page.group("Two", ["p", "c"]);
  assert.equal(page.nativeStrip(), "p:Two c:Two x:One y");
  await assertStripFollowsTree(page);
});

test("a new group between the children of pinned parents stays the group it was made as (#337)", async () => {
  for (const ids of [["letter"], ["letter", "note"]]) {
    const page = setup([
      tab("mail", null, {pinned: true}),
      tab("board", null, {pinned: true}),
      tab("letter", "mail"),
      tab("note", "mail"),
      tab("ticket", "board"),
    ]);
    const made = new Set();
    const {group} = page.firefox.browser.tabs;
    page.firefox.browser.tabs.group = async options => {
      const id = await group(options);
      made.add(id);
      return id;
    };
    const id = await page.group("Trip", ids, {color: "green"});
    assert.deepEqual([...made], [id], "Firefox's group is never emptied and made again");
    assert.deepEqual(await page.request("group.list"), [
      {id, title: "Trip", color: "green", collapsed: false, note: ""},
    ]);
    const strip = page.nativeStrip();
    assert.equal(strip.split(" ").slice(-ids.length).join(" "), ids.map(name => `${name}:Trip`).join(" "), strip);
  }
});

// root > mid > leaf, last, where only mid is in a group, so that leaf shows under root.
async function betweenTabs(options) {
  const page = setup([tab("root"), tab("mid", "root"), tab("leaf", "mid"), tab("last", "root"), tab("z")], options);
  const groupId = await page.group("G", ["mid"], {includeDescendants: false});
  assert.equal((await page.parents()).leaf, "root");
  return {...page, groupId};
}

test("a tab keeps its place when the tab between it and its ancestor moves away", async () => {
  for (const place of [
    ({groupId}) => ["tab.place", {tabId: "mid", targetGroupId: groupId, position: "inside"}],
    ({other}) => ["tab.place", {tabId: "mid", targetGroupId: other, position: "inside"}],
    () => ["tab.place", {tabId: "mid", targetId: "z", position: "after"}],
    () => ["tab.move", {tabIds: ["mid"], targetWindowId: "away"}],
  ]) {
    const page = await betweenTabs({
      contexts: {away: {id: "away", name: "Away", tabs: row("y")}},
      firefox: {live: ["home", "away"]},
    });
    const other = await page.group("Z", ["z"]);
    const [method, params] = place({...page, other});
    if (params.targetWindowId) params.targetWindowId = page.contextWindow("away");
    await page.request(method, params);
    assert.equal((await page.parents()).leaf, "root", JSON.stringify(params));
    await assertStripFollowsTree(page);
  }

  const page = await betweenTabs();
  await page.request("tab.place", {tabId: "mid", targetId: "z", position: "after"});
  assert.equal((await page.parents()).leaf, "mid", "out of its group, it takes its child back");

  const added = setup([tab("root"), tab("top", "root"), tab("mid", "top"), tab("leaf", "mid")]);
  const groupId = await added.group("G", ["top"], {includeDescendants: false});
  await added.group("H", ["mid"], {includeDescendants: false});
  await added.request("group.add", {groupId, tabIds: ["mid"]});
  assert.deepEqual(await added.parents(), {root: null, top: null, mid: null, leaf: "root"});
});

test("a tab keeps its place when the tab it is stored under goes below one of its own group", async () => {
  const page = setup([tab("a"), tab("b"), tab("mid"), tab("leaf", "mid"), tab("c", "a")]);
  await page.group("G", ["a", "leaf"], {includeDescendants: false});
  assert.deepEqual(await page.parents(), {a: null, b: null, mid: null, leaf: null, c: null});
  await page.request("tab.place", {tabId: "mid", targetId: "c", position: "inside"});
  assert.deepEqual(await page.parents(), {a: null, b: null, mid: "c", leaf: null, c: null});
  await assertStripFollowsTree(page);
});

test("a parent that comes back from another window, without a group, takes its child back in the strip too", async () => {
  const page = setup([tab("p"), tab("c", "p"), ...row("x")], {
    contexts: {away: {id: "away", name: "Away", tabs: row("y")}},
    firefox: {live: ["home", "away"]},
  });
  const groupId = await page.group("G", ["c"]);
  const away = page.contextWindow("away");
  await page.request("tab.move", {tabIds: ["p"], targetWindowId: away});
  await page.request("group.ungroup", {groupId});
  await page.request("tab.move", {
    windowId: away,
    targetWindowId: page.windowId,
    tabIds: ["p"],
    targetId: "x",
    position: "after",
  });
  assert.equal((await page.parents()).c, "p");
  await assertStripFollowsTree(page);
});

test("a tab dragged from another window leaves its group, also as the group's only tab (#338)", async () => {
  for (const [position, parentId] of [
    ["inside", "y"],
    ["before", null],
    ["after", null],
    [undefined, null],
  ]) {
    const page = setup([...row("a"), tab("s", null, {note: "Read", label: "Mine"})], {
      contexts: {away: {id: "away", name: "Away", tabs: row("y")}},
      firefox: {live: ["home", "away"]},
    });
    const groupId = await page.group("G", ["s"]);
    await page.request("group.note.set", {groupId, note: "Keep"});
    const away = page.contextWindow("away");
    const target = position ? {targetId: "y", position} : {};
    await page.request("tab.move", {tabIds: ["s"], includeDescendants: true, targetWindowId: away, ...target});
    const moved = (await page.request("tree.get", {windowId: away})).find(({id}) => id === "s");
    assert.deepEqual([moved.parentId, moved.groupId, moved.note, moved.title], [parentId, undefined, "Read", "Mine"]);
    assert.deepEqual(await page.request("group.list", {windowId: away}), []);
    assert.deepEqual(await page.request("group.list"), []);
    const {"contexts.v1": saved} = await page.firefox.browser.storage.local.get("contexts.v1");
    assert.equal(saved.away.groups, undefined);
    assert.equal(saved.away.tabs.find(({id}) => id === "s").parentId, parentId);
  }
});

// Presses Firefox's Reopen Closed Tab until every tab is back. Tabs closed in the same millisecond come back starting
// with the one that closed first.
async function reopenAll({firefox, request}) {
  while (firefox.recentlyClosed.some(entry => entry.tab)) {
    await firefox.browser.sessions.restore(firefox.recentlyClosed.find(entry => entry.tab).tab.sessionId);
    for (let i = 0; i < 3; i++) await request("tree.get");
  }
}

// x s y z p q e, where s, the only tab of its group, closed together with p and q, and x and y became a group since.
async function placeInsideAnotherGroup() {
  const page = setup(row("x", "s", "y", "z", "p", "q", "e"));
  await page.group("Solo", ["s"]);
  await page.request("tab.close", {tabIds: ["s", "p", "q"]});
  assert.equal(new Set(page.firefox.recentlyClosed.map(entry => entry.lastModified)).size, 1);
  await page.group("New", ["x", "y"]);
  return page;
}

test("tabs closed together come back in order when one's place is now inside another group", async () => {
  const page = await placeInsideAnotherGroup();
  await reopenAll(page);
  assert.equal(page.nativeStrip(), "x:New y:New s:new z p q e");
});

test("a reopened tab that Firefox does not move leaves the others in order", async () => {
  const page = await placeInsideAnotherGroup();
  const {move} = page.firefox.browser.tabs;
  const {move: moveGroup} = page.firefox.browser.tabGroups;
  const id = name => page.firefox.windowTabs(page.windowId).find(item => item.metadata?.id === name)?.id;
  page.firefox.browser.tabs.move = async (tabId, options) => {
    if (tabId === id("s")) throw new Error("refused");
    return move(tabId, options);
  };
  page.firefox.browser.tabGroups.move = async (groupId, options) => {
    if (page.firefox.windowTabs(page.windowId).some(item => item.id === id("s") && item.groupId === groupId)) {
      throw new Error("refused");
    }
    return moveGroup(groupId, options);
  };
  await reopenAll(page);
  assert.match(page.nativeStrip().replace(/ ?s:new/, ""), /z p q e$/);
});

test("a new group goes after every pinned tab, also when the pinned tabs are in another order in the tree", async () => {
  const page = setup([
    tab("one", "two", {pinned: true}),
    tab("two", null, {pinned: true}),
    tab("kid", "one"),
    ...row("z"),
  ]);
  const id = await page.group("Trip", ["kid"]);
  assert.equal((await page.request("group.list"))[0].id, id);
  assert.equal(page.nativeStrip(), "one two kid:Trip z");
});

test("a tab keeps its place when a drop makes a loop of the tabs it is stored under", async () => {
  const page = setup([tab("top"), tab("a", "top"), tab("b", "a"), tab("leaf", "b"), tab("z")]);
  await page.group("One", ["b", "z"], {includeDescendants: false});
  await page.group("Two", ["a"]);
  assert.deepEqual(await page.parents(), {top: null, a: null, leaf: "a", b: null, z: null});
  await page.request("tab.place", {tabId: "top", targetId: "b", position: "inside"});
  await page.request("tree.get");
  assert.deepEqual(await page.parents(), {top: "b", a: null, leaf: "a", b: null, z: null});
});

test("a tab keeps its place when its closed parent comes back in an older window (#386)", async () => {
  const page = setup([tab("root"), tab("a", "root"), tab("a1", "a"), ...row("z")]);
  await page.parents();
  await page.firefox.browser.tabs.remove(page.firefox.windowTabs(page.windowId)[1].id);
  assert.deepEqual(await page.parents(), {root: null, a1: "root", z: null});
  const older = page.firefox.openWindow(
    [tab("root"), tab("a", "root"), tab("a1", "a")].map(({id, parentId}) => ({
      url: `https://example.com/${id}`,
      metadata: {id, parentId, folded: false},
    })),
  );
  page.firefox.events.sessions.onChanged.fire();
  for (let i = 0; i < 4; i++) await page.request("tree.get");
  assert.deepEqual(await page.parents(), {root: null, a1: "root", z: null});
  assert.deepEqual(await page.parents(older.windowId), {root: null, a: "root", a1: "a"});
  // In the older window the user moves the tab that came back. Later checks leave it there.
  const {tabIds, windowId} = older;
  await page.firefox.browser.tabs.move(tabIds[1], {windowId, index: 2});
  page.firefox.events.sessions.onChanged.fire();
  for (let i = 0; i < 4; i++) await page.request("tree.get");
  assert.deepEqual(
    page.firefox.windowTabs(windowId).map(item => item.metadata.id),
    ["root", "a1", "a"],
  );
  // So do those of a background that starts again.
  const restarted = loadBackground(page.firefox);
  await restarted.request("tree.get", {windowId});
  page.firefox.events.sessions.onChanged.fire();
  for (let i = 0; i < 4; i++) await restarted.request("tree.get", {windowId});
  assert.deepEqual(
    page.firefox.windowTabs(windowId).map(item => item.metadata.id),
    ["root", "a1", "a"],
  );
  // When the parent also comes back here, it takes its child back.
  await reopenAll(page);
  assert.deepEqual(await page.parents(), {root: null, a: "root", a1: "a", z: null});
});

test("giving one tab its place back does not take another one's", async () => {
  // leaf is stored under mid, mid under top, and top under gone. mid is in a group with other, which it shows under.
  const page = setup(
    [tab("other"), tab("gone", "other"), tab("top", "gone"), tab("mid", "top"), tab("leaf", "mid"), tab("z")],
    {contexts: {away: {id: "away", name: "Away", tabs: row("y")}}, firefox: {live: ["home", "away"]}},
  );
  await page.group("G", ["other", "mid"], {includeDescendants: false});
  const {leaf, mid} = await page.parents();
  assert.deepEqual([leaf, mid], ["top", "other"]);
  await page.request("tab.move", {tabIds: ["gone"], targetWindowId: page.contextWindow("away")});
  assert.deepEqual(await page.parents(), {other: null, top: null, mid: "other", leaf: "top", z: null});
});

test("a reopened tab takes back a child that kept its place while the tab was closed", async () => {
  const page = setup([tab("root"), tab("mid", "root"), tab("mid2", "mid"), tab("leaf", "mid2"), tab("last", "root")]);
  await page.request("tab.close", {tabIds: ["mid2"]});
  const groupId = await page.group("G", ["mid"], {includeDescendants: false});
  assert.equal((await page.parents()).leaf, "root");
  await page.request("tab.place", {tabId: "mid", targetGroupId: groupId, position: "inside"});
  assert.equal((await page.parents()).leaf, "root");
  await reopenAll(page);
  assert.equal((await page.parents()).leaf, "mid2");
  await assertStripFollowsTree(page);
});

test("a reopened tab takes its child back also while an older window needs it (#386)", async () => {
  const branch = [tab("root"), tab("mid", "root"), tab("mid2", "mid"), tab("leaf", "mid2")];
  const page = setup([...branch, tab("last", "root")]);
  const older = page.firefox.openWindow(
    branch.map(({id, parentId}) => ({url: `https://example.com/${id}`, metadata: {id, parentId, folded: false}})),
  );
  await page.parents(older.windowId);
  await page.firefox.browser.tabs.remove(older.tabIds[2]);
  await page.request("tab.close", {tabIds: ["mid2"]});
  const groupId = await page.group("G", ["mid"], {includeDescendants: false});
  await page.request("tab.place", {tabId: "mid", targetGroupId: groupId, position: "inside"});
  assert.equal((await page.parents()).leaf, "root");
  await page.request("tab.closed.restore", {latest: true});
  for (let i = 0; i < 4; i++) await page.request("tree.get");
  const {mid2, leaf} = await page.parents();
  assert.deepEqual([mid2, leaf], ["root", "mid2"]);
});

test("new groups take colors that the window does not use yet", async () => {
  const {request, group} = setup(row("a", "b", "c"));
  await group("One", ["a"]);
  await group("Two", ["b"]);
  assert.deepEqual(
    (await request("group.list")).map(item => item.color),
    ["blue", "purple"],
  );
});

test("tabs of a closed group come back into one group, one by one, with either Reopen closed tab", async () => {
  const {firefox, request, group, nativeStrip} = setup(row("a", "b", "c"));
  const groupId = await group("G", ["b", "c"]);
  await request("group.note.set", {groupId, note: "Kept"});
  await request("tab.close", {tabIds: ["b", "c"]});
  assert.equal((await request("tab.closed.list")).length, 2, "Context Tree's list of closed tabs has them");
  const settled = () => request("tree.get").then(() => request("tree.get"));
  await request("tab.closed.restore", {latest: true});
  await settled();
  await firefox.browser.sessions.restore(firefox.recentlyClosed[0].tab.sessionId);
  await settled();
  assert.equal(nativeStrip(), "a b:new c:new");
  assert.deepEqual(
    (await request("group.list")).map(item => [item.title, item.note]),
    [["G", "Kept"]],
  );
  assert.deepEqual(firefox.storage["closedGroups.v1"], [], "no record is left behind");
});

test("a tab reopened between its group's other tabs goes back between them (#238)", async () => {
  const {firefox, request, group, nativeStrip} = setup(row("a", "b", "c", "d", "e"));
  await group("G", ["b", "c", "d"]);
  await request("tab.close", {tabIds: ["b", "c", "d"]});
  const settled = () => request("tree.get").then(() => request("tree.get"));
  await request("tab.closed.restore", {latest: true});
  await settled();
  // Firefox lists the tab that closed first before the others.
  await firefox.browser.sessions.restore(firefox.recentlyClosed[0].tab.sessionId);
  await settled();
  assert.equal(nativeStrip(), "a b:new d:new e");
  await request("tab.closed.restore", {latest: true});
  await settled();
  assert.equal(nativeStrip(), "a b:new c:new d:new e");
});

test("two groups closed one after the other both come back", async () => {
  const {firefox, request, group} = setup(row("a", "b", "c"));
  await request("group.close", {groupId: await group("First", ["b"])});
  await request("group.close", {groupId: await group("Second", ["c"])});
  await request("branch.undo");
  await firefox.browser.sessions.restore(firefox.recentlyClosed.find(entry => entry.tab.title === "b").tab.sessionId);
  await request("tree.get");
  await request("tree.get");
  assert.deepEqual((await request("group.list")).map(item => item.title).sort(), ["First", "Second"]);
});

test("a tab that a client moved out of a parked group does not get the group back", async () => {
  const {firefox, background, request, group, contextWindow} = setup(row("a", "b", "c"), {
    contexts: {away: {id: "away", name: "Away", tabs: [tab("x", null, {active: true})]}},
  });
  await group("G", ["b", "c"]);
  await request("context.park");
  const {steps} = await background.call("actionSteps", [
    {type: "move", contextId: "home", destinationId: "away", tabIds: ["b"]},
  ]);
  await background.call("applyActionStep", JSON.parse(JSON.stringify(steps[0])));
  await request("context.open", {contextId: "away"});
  const windowId = contextWindow("away");
  firefox.events.sessions.onChanged.fire();
  await request("tree.get", {windowId});
  await request("tree.get", {windowId});
  assert.equal((await request("tree.get", {windowId})).length, 2);
  assert.deepEqual(await request("group.list", {windowId}), []);
});

test("an undo after parking and reopening joins the group that is open now", async () => {
  const {request, group, contextWindow} = setup([tab("a"), tab("b"), tab("c"), tab("c1", "c")]);
  const groupId = await group("G", ["b", "c"]);
  await request("group.note.set", {groupId, note: "Kept"});
  await request("tab.close", {tabIds: ["c"], includeDescendants: true});
  await request("context.park");
  await request("context.open", {contextId: "home"});
  await request("branch.undo");
  const windowId = contextWindow("home");
  const groups = await request("group.list", {windowId});
  assert.deepEqual(
    groups.map(item => [item.title, item.note]),
    [["G", "Kept"]],
  );
  const tree = await request("tree.get", {windowId});
  assert.deepEqual(
    tree.filter(node => node.groupId === groups[0].id).map(node => node.id),
    ["b", "c", "c1"],
  );
});

test("a client's later step keeps the groups of a context that an earlier step opened and parked", async () => {
  const {firefox, background, request, group} = setup(row("a", "b", "c"), {
    contexts: {away: {id: "away", name: "Away", tabs: [tab("x", null, {active: true}), tab("y")]}},
  });
  const groupId = await group("G", ["a", "b"]);
  await request("group.note.set", {groupId, note: "Kept"});
  await request("context.park");
  await request("context.open", {contextId: "away"});
  const {steps} = await background.call("actionSteps", [
    {type: "move", contextId: "away", destinationId: "home", tabIds: ["y"]},
    {type: "note", contextId: "home", tabId: "c", note: "hi"},
  ]);
  for (const step of steps) await background.call("applyActionStep", JSON.parse(JSON.stringify(step)));
  const {home} = firefox.storage["contexts.v1"];
  assert.equal(home.tabs.find(node => node.id === "c").note, "hi");
  assert.deepEqual(
    home.groups.map(item => [item.title, item.note]),
    [["G", "Kept"]],
  );
  assert.deepEqual(
    home.tabs.filter(node => node.groupId === home.groups[0].id).map(node => node.id),
    ["a", "b"],
  );
});

test("removing a selection from its group leaves out pinned tabs", async () => {
  const {request, group, nativeStrip} = setup([tab("p", null, {pinned: true}), tab("p1", "p"), ...row("a", "b")]);
  await group("G", ["p1", "a"]);
  assert.deepEqual(await request("group.remove", {tabIds: ["p", "a"]}), {removed: 1});
  assert.equal(nativeStrip(), "p p1:G a b");
  assert.deepEqual(await request("group.remove", {tabIds: ["p"]}), {removed: 0});
});

test("a group's only tab gets its group back when Firefox reopens it", async () => {
  const {firefox, request, group, nativeStrip} = setup(row("a", "b"));
  const groupId = await group("G", ["b"], {color: "pink"});
  await request("group.note.set", {groupId, note: "Kept"});
  await request("tab.close", {tabIds: ["b"]});
  assert.deepEqual(await request("group.list"), []);
  await firefox.browser.sessions.restore(firefox.recentlyClosed[0].tab.sessionId);
  await request("tree.get");
  await request("tree.get");
  assert.equal(nativeStrip(), "a b:new");
  const [{title, color, note}] = await request("group.list");
  assert.deepEqual([title, color, note], ["G", "pink", "Kept"]);

  await request("group.ungroup", {groupId: (await request("group.list"))[0].id});
  await firefox.browser.tabs.create({windowId: [...firefox.windows.keys()][0]});
  firefox.events.sessions.onChanged.fire();
  await request("tree.get");
  await request("tree.get");
  assert.deepEqual(await request("group.list"), [], "the user's Ungroup is not undone later");
});

// Reopens closed tabs with Firefox's own command, in the given order, and waits for Context Tree's checks.
async function reopen({firefox, request}, ...titles) {
  for (const title of titles) {
    const {tab: closed} = firefox.recentlyClosed.find(entry => entry.tab?.title === title);
    await firefox.browser.sessions.restore(closed.sessionId);
    for (let i = 0; i < 3; i++) await request("tree.get");
  }
}
const details = async request => (await request("group.list")).map(({title, note}) => `${title}/${note}`);

test("a tab that Firefox reopens inside another group goes back to its own", async () => {
  const h = setup(row("a", "b", "c", "d", "e"));
  const mine = await h.group("Mine", ["b", "c"]);
  await h.request("group.note.set", {groupId: mine, note: "Kept"});
  await h.request("group.close", {groupId: mine});
  await h.group("Later", ["a", "d"]);
  await reopen(h, "c", "b");
  const groups = new Map((await h.request("group.list")).map(({id, title}) => [id, title]));
  const members = (await h.request("tree.get")).map(({id, groupId}) => `${id}:${groups.get(groupId) ?? ""}`).sort();
  assert.deepEqual(members, ["a:Later", "b:Mine", "c:Mine", "d:Later", "e:"]);
  assert.deepEqual((await details(h.request)).sort(), ["Later/", "Mine/Kept"]);
});

test("a group that the user ungroups between two reopened tabs does not come back", async () => {
  for (const end of ["group.ungroup", "group.remove"]) {
    const h = setup(row("a", "b", "c"));
    await h.group("G", ["b", "c"]);
    await h.request("tab.close", {tabIds: ["b", "c"]});
    await reopen(h, "c");
    const [{id}] = await h.request("group.list");
    await h.request(end, {groupId: id, tabIds: ["c"]});
    await reopen(h, "b");
    assert.deepEqual(await h.request("group.list"), [], end);
    assert.deepEqual(h.firefox.storage["closedGroups.v1"], [], end);
  }
});

test("a group that changed between two closes comes back as it was last", async () => {
  const h = setup(row("a", "b", "c"));
  const groupId = await h.group("G", ["b", "c"]);
  await h.request("group.note.set", {groupId, note: "Old"});
  await h.request("tab.close", {tabIds: ["b", "c"]});
  await reopen(h, "c");
  const [{id}] = await h.request("group.list");
  await h.request("group.note.set", {groupId: id, note: "New"});
  await h.request("group.update", {groupId: id, title: "Renamed"});
  await h.request("tab.close", {tabIds: ["c"]});
  await reopen(h, "b", "c");
  assert.deepEqual(await details(h.request), ["Renamed/New"]);
  assert.equal(h.nativeStrip(), "a b:new c:new");
});

test("a tab closed before the rest of its group comes back into it, whoever closed it", async () => {
  for (const byFirefox of [true, false]) {
    const h = setup(row("a", "b", "c", "d"));
    const groupId = await h.group("G", ["b", "c", "d"]);
    const [, b] = h.firefox.windowTabs(h.windowId);
    if (byFirefox) await h.firefox.browser.tabs.remove(b.id);
    else await h.request("tab.close", {tabIds: ["b"]});
    await h.request("tree.get");
    await h.request("group.close", {groupId});
    h.firefox.finishClosing();
    await reopen(h, "d", "c", "b");
    assert.equal(h.nativeStrip(), "a b:new c:new d:new", String(byFirefox));
    assert.equal((await h.request("group.list")).length, 1);
  }
});

test("an undo uses the details that the group had when its last tabs closed", async () => {
  const h = setup([tab("a"), tab("b"), tab("b1", "b"), tab("c")]);
  const groupId = await h.group("G", ["b", "c"]);
  await h.request("tab.close", {tabIds: ["b"], includeDescendants: true});
  await h.request("group.note.set", {groupId, note: "New"});
  await h.request("tab.close", {tabIds: ["c"]});
  await h.request("branch.undo");
  assert.deepEqual(await details(h.request), ["G/New"]);
  await reopen(h, "c");
  assert.equal(h.nativeStrip(), "a c:new b:new b1:new");
  assert.equal((await h.request("group.list")).length, 1);
});

test("a tab that left its group for another window does not go back into it", async () => {
  const h = setup(row("a", "b", "c"), {
    contexts: {away: {id: "away", name: "Away", tabs: [tab("x", null, {active: true})]}},
    firefox: {live: ["home", "away"]},
  });
  const mine = await h.group("Mine", ["b", "c"]);
  await h.request("group.note.set", {groupId: mine, note: "Kept"});
  const away = h.contextWindow("away");
  await h.request("tab.move", {tabIds: ["b"], contextId: "away"});
  await h.request("tab.close", {windowId: away, tabIds: ["b"]});
  await h.request("tree.get");
  await h.request("group.close", {groupId: mine});
  await reopen(h, "b", "c");
  assert.deepEqual(await h.request("group.list", {windowId: away}), []);
  assert.deepEqual(await details(h.request), ["Mine/Kept"]);
});

test("a reopened tab that was in no group stays out of the group it comes back into (#262)", async () => {
  for (const together of [true, false]) {
    const page = setup(row("a", "b", "c", "d", "z"));
    await page.group("G", ["b", "d"]);
    // c was between b and d before they became a group, and closes when Firefox has it right behind the group.
    assert.equal(page.nativeStrip(), "a b:G d:G c z");
    const close = ids => page.firefox.browser.tabs.remove(ids.map(page.native));
    if (together) await close(["d", "c"]);
    else for (const id of ["c", "d"]) await close([id]);
    await page.request("tree.get");
    // Firefox puts a tab between two tabs of a group into the group.
    const closed = page.firefox.recentlyClosed.find(entry => entry.tab.title === "c").tab;
    closed.index = 2;
    const other = page.firefox.recentlyClosed.find(entry => entry.tab.title === "d").tab;
    await page.firefox.browser.sessions.restore(other.sessionId);
    for (let i = 0; i < 3; i++) await page.request("tree.get");
    await page.request("tab.closed.restore", {latest: true});
    for (let i = 0; i < 3; i++) await page.request("tree.get");
    assert.equal(page.nativeStrip(), "a b:G d:G c z");
  }
});

// A parent with 250 children, and a tab in a group after them.
async function largeBranch() {
  const children = Array.from({length: 250}, (_, index) => tab(`c${index}`, "p"));
  const page = setup([tab("a"), tab("p"), ...children, tab("g"), tab("z")]);
  const groupId = await page.group("G", ["g"]);
  const calls = [];
  const {move} = page.firefox.browser.tabs;
  page.firefox.browser.tabs.move = async (ids, options) => {
    calls.push([ids].flat().length);
    return move(ids, options);
  };
  const names = children.map(({id}) => id);
  return {...page, groupId, calls, names};
}

test("a large branch moves into and out of a group, and behind its pinned parent, in few calls (#351, #363)", async () => {
  const page = await largeBranch();
  const grouped = [...page.names, "p"].map(id => `${id}:G`);
  await page.request("tab.place", {tabId: "p", targetGroupId: page.groupId, position: "inside"});
  assert.equal(page.nativeStrip(), ["a", "g:G", "p:G", ...grouped.slice(0, -1), "z"].join(" "));
  await page.request("tab.place", {tabId: "p", targetId: "a", position: "before"});
  assert.equal(page.nativeStrip(), ["p", ...page.names, "a", "g:G", "z"].join(" "));
  await page.request("tab.place", {tabId: "p", targetId: "z", position: "after"});
  await page.request("tab.pin", {tabId: "p", pinned: true});
  assert.equal(page.nativeStrip(), ["p", ...page.names, "a", "g:G", "z"].join(" "));
  const parents = await page.parents();
  assert.ok(page.names.every(id => parents[id] === "p"));
  assert.ok(page.calls.length <= 24, `${page.calls.length} calls`);
  assert.ok(Math.max(...page.calls) <= 50, "Firefox's window waits for each call");
});

test("a large branch follows its pinned parent in few calls in a window without groups (#363)", async () => {
  for (const isBefore of [true, false]) {
    const page = await largeBranch();
    await page.request("group.ungroup", {groupId: page.groupId});
    const singles = Array.from({length: 60}, (_, index) => `s${index}`);
    for (const id of singles) {
      const {id: tabId} = await page.firefox.browser.tabs.create({windowId: page.windowId, index: isBefore ? 0 : 999});
      await page.firefox.browser.sessions.setTabValue(tabId, "node", {id, parentId: null});
    }
    const others = page
      .nativeStrip()
      .split(" ")
      .filter(id => id !== "p" && !page.names.includes(id));
    page.calls.length = 0;
    await page.request("tab.pin", {tabId: "p", pinned: true});
    assert.equal(page.nativeStrip(), ["p", ...page.names, ...others].join(" "));
    assert.ok(page.calls.length <= 6, `${page.calls.length} calls`);
    const parents = await page.parents();
    assert.ok(page.names.every(id => parents[id] === "p"));
  }
});

// What the user sees: each tab with its shown parent and its group's title, in the strip's order.
async function shownTree(page) {
  for (let i = 0; i < 3; i++) await page.request("tree.get");
  const titles = new Map((await page.request("group.list")).map(group => [group.id, group.title]));
  return (await page.request("tree.get"))
    .map(
      ({id, parentId, pinned, groupId}) =>
        `${id}<${parentId ?? ""}${pinned ? "*" : ""}${groupId ? `:${titles.get(groupId)}` : ""}`,
    )
    .join(" ");
}

for (const [how, method, params, start] of [
  ["into a group", "tab.place", {tabId: "p", targetGroupId: "G", position: "inside"}],
  ["out of a group", "tab.place", {tabId: "p", targetId: "a", position: "before"}, "inside"],
  ["within the window", "tab.place", {tabId: "p", targetId: "z", position: "after"}],
  ["behind its pinned parent", "tab.pin", {tabId: "p", pinned: true}],
]) {
  test(`a large branch that moves ${how} arrives when one tab closes meanwhile (#429)`, async () => {
    // The tab closes right before one of the calls: a child that has moved, is moving or waits, or another tab.
    for (const victim of ["c0", "c60", "c120", "c249", "p", "a", "g", "z"]) {
      if (victim === params.targetId) continue;
      for (const at of [0, 1, 3]) {
        const results = [];
        for (const isMeanwhile of [true, false]) {
          const page = await largeBranch();
          const groups = {G: page.groupId};
          if (start) await page.request("tab.place", {tabId: "p", targetGroupId: page.groupId, position: start});
          const native = page.firefox.windowTabs(page.windowId).find(item => item.metadata.id === victim).id;
          const close = () => page.firefox.browser.tabs.remove(native);
          const {move} = page.firefox.browser.tabs;
          let calls = 0;
          page.firefox.browser.tabs.move = async (...args) => {
            if (isMeanwhile && calls++ === at) await close();
            return move(...args);
          };
          await page.request(method, {...params, ...(params.targetGroupId && {targetGroupId: groups.G})});
          if (!isMeanwhile) await close();
          results.push(await shownTree(page));
        }
        assert.equal(results[0], results[1], `${victim} closes before call ${at}`);
      }
    }
  });
}

test("a tab that closed while its branch moved comes back into the branch (#429)", async () => {
  for (const isOut of [false, true]) {
    for (const victim of ["c0", "c60", "c120", "c249"]) {
      for (const at of [0, 1, 3]) {
        const page = await largeBranch();
        const inside = {tabId: "p", targetGroupId: page.groupId, position: "inside"};
        if (isOut) await page.request("tab.place", inside);
        const {id: native} = page.firefox.windowTabs(page.windowId).find(item => item.metadata.id === victim);
        const {move} = page.firefox.browser.tabs;
        let calls = 0;
        page.firefox.browser.tabs.move = async (...args) => {
          if (calls++ === at) await page.firefox.browser.tabs.remove(native);
          return move(...args);
        };
        await page.request("tab.place", isOut ? {tabId: "p", targetId: "a", position: "before"} : inside);
        await shownTree(page);
        page.firefox.browser.tabs.move = move;
        await page.request("tab.closed.restore", {latest: true});
        const branch = ["p<", ...page.names.map(id => `${id}<p`)];
        const wanted = isOut
          ? [...branch, "a<", "g<:G", "z<"]
          : ["a<", "g<:G", ...branch.map(text => `${text}:G`), "z<"];
        assert.equal(await shownTree(page), wanted.join(" "), `${isOut ? "out" : "in"}: ${victim}, call ${at}`);
      }
    }
  }
});

test("group commands go on when one of their tabs has just closed (#429)", async () => {
  for (const [method, params, call, start] of [
    ["group.create", {tabIds: ["p"], title: "New"}, "group"],
    ["group.create", {tabIds: ["p"], title: "New"}, "group", "below a"],
    ["group.add", {tabIds: ["p"], groupId: "G"}, "group"],
    ["group.remove", {tabIds: ["p"]}, "ungroup", "inside"],
  ]) {
    for (const victim of ["p", "c0", "c249", ...(start === "below a" ? ["a"] : [])]) {
      const results = [];
      for (const isMeanwhile of [true, false]) {
        const page = await largeBranch();
        if (start === "below a") await page.request("tab.place", {tabId: "p", targetId: "a", position: "inside"});
        else if (start) await page.request("tab.place", {tabId: "p", targetGroupId: page.groupId, position: start});
        const close = () =>
          page.firefox.browser.tabs.remove(
            page.firefox.windowTabs(page.windowId).find(item => item.metadata.id === victim).id,
          );
        const original = page.firefox.browser.tabs[call];
        let isClosed = !isMeanwhile;
        page.firefox.browser.tabs[call] = async (...args) => {
          if (!isClosed) {
            isClosed = true;
            await close();
          }
          return original(...args);
        };
        await page.request(method, {...params, ...(params.groupId && {groupId: page.groupId})});
        if (!isMeanwhile) await close();
        results.push(await shownTree(page));
      }
      assert.equal(results[0], results[1], `${method}: ${victim}`);
    }
  }
});

// Firefox keeps a tab in the strip until its closing animation has ended, long after it has reported the close.
test("a tab moves to the right place while another one is still closing (#431)", async () => {
  const names = Array.from({length: 12}, (_, index) => `t${index}`);
  const parentOf = id => (["t5", "t6"].includes(id) ? "t4" : null);
  for (const closed of [["t1"], ["t1", "t3"], ["t8"], ["t11"], ["t1", "t10"]]) {
    for (const [method, params, moving, behind] of [
      ["tab.place", {tabId: "t2", targetId: "t9", position: "after"}, ["t2"], "t9"],
      ["tab.place", {tabId: "t4", targetId: "t9", position: "after"}, ["t4", "t5", "t6"], "t9"],
      ["tab.place", {tabId: "t9", targetId: "t2", position: "after"}, ["t9"], "t2"],
      ["tab.place", {tabId: "t2", targetId: "t7", position: "after"}, ["t2"], "t7", ["t7"]],
      ["group.place", {groupId: "G", targetId: "t2", position: "after"}, ["t7"], "t2", ["t7"]],
      ["tab.move", {tabIds: ["u"], targetId: "t9", position: "after"}, ["u"], "t9"],
    ]) {
      const away = {id: "away", name: "Away", tabs: [tab("u"), tab("v")]};
      const page = setup(
        names.map(id => tab(id, parentOf(id))),
        {contexts: {away}, firefox: {live: ["home", "away"]}},
      );
      const groupId = params.groupId || params.targetId === "t7" ? await page.group("G", ["t7"]) : undefined;
      const natives = closed.map(id => page.firefox.windowTabs(page.windowId).find(item => item.metadata.id === id).id);
      await page.firefox.closeAnimated(natives);
      await page.request(method, {
        ...params,
        ...(params.groupId && {groupId}),
        ...(method === "tab.move" && {windowId: page.contextWindow("away"), targetWindowId: page.windowId}),
      });
      page.firefox.finishClosing();
      const wanted = names.filter(id => !closed.includes(id) && !moving.includes(id));
      wanted.splice(wanted.indexOf(behind) + 1, 0, ...moving);
      const shown = page.firefox.windowTabs(page.windowId).map(item => item.metadata.id);
      assert.deepEqual(shown, wanted, `${method} ${JSON.stringify(params)}, ${closed} closing`);
    }
  }
});

test("a group goes to the chosen place in another window, never inside a branch, a group or the pinned tabs (#273)", async () => {
  const wanted = {
    'targetId:"a" before': "p g1:G g2:G g3:G a a1 b:One c:One d:Two z",
    'targetId:"a" after': "p a a1 g1:G g2:G g3:G b:One c:One d:Two z",
    'targetId:"p" before': "p g1:G g2:G g3:G a a1 b:One c:One d:Two z",
    'targetId:"z" after': "p a a1 b:One c:One d:Two z g1:G g2:G g3:G",
    'targetId:"c" before': "p a a1 g1:G g2:G g3:G b:One c:One d:Two z",
    'targetGroupId:"One" before': "p a a1 g1:G g2:G g3:G b:One c:One d:Two z",
    'targetGroupId:"One" after': "p a a1 b:One c:One g1:G g2:G g3:G d:Two z",
    'targetGroupId:"Two" before': "p a a1 b:One c:One g1:G g2:G g3:G d:Two z",
    'targetGroupId:"Two" after': "p a a1 b:One c:One d:Two g1:G g2:G g3:G z",
  };
  for (const [place, expected] of Object.entries(wanted)) {
    for (const discarded of [false, true]) {
      const away = [tab("p", null, {pinned: true}), tab("a"), tab("a1", "a"), ...row("b", "c", "d", "z")];
      const page = setup(
        [tab("x"), tab("g1", null, {discarded}), tab("g2", "g1", {discarded}), tab("g3", null, {discarded})],
        {
          contexts: {away: {id: "away", name: "Away", tabs: away}},
          firefox: {live: ["home", "away"]},
        },
      );
      const target = page.contextWindow("away");
      const groupId = await page.group("G", ["g1", "g3"], {color: "red"});
      await page.request("group.note.set", {groupId, note: "Kept"});
      const groups = {};
      for (const [name, tabIds] of [
        ["One", ["b", "c"]],
        ["Two", ["d"]],
      ]) {
        groups[name] = (await page.request("group.create", {windowId: target, tabIds, title: name})).id;
      }
      const [, key, name, position] = /(\w+):"(\w+)" (\w+)/.exec(place);
      const params = {groupId, targetWindowId: target, [key]: groups[name] ?? name, position};
      assert.deepEqual((await page.request("group.move", params)).moved, 3);
      const list = await page.request("group.list", {windowId: target});
      const titles = new Map(list.map(({id, title}) => [id, title]));
      const strip = page.firefox
        .windowTabs(target)
        .map(item => `${item.metadata.id}${item.groupId ? `:${titles.get(item.groupId)}` : ""}`);
      assert.equal(strip.join(" "), expected, place);
      const {note, color} = list.find(({title}) => title === "G");
      assert.deepEqual([note, color], ["Kept", "red"]);
      const parents = await page.parents(target);
      assert.deepEqual([parents.g1, parents.g2, parents.g3, parents.a1], [null, "g1", null, "a"], place);
      const saved = page.firefox.storage["contexts.v1"].away.tabs.map(({id}) => id);
      assert.deepEqual(saved, expected.replace(/:\w+/g, "").split(" "));
    }
  }
});

test("a group is not moved when its place in the other window is gone or makes no sense (#273)", async () => {
  const away = {id: "away", name: "Away", tabs: row("a", "z")};
  const page = setup(row("x", "g"), {contexts: {away}, firefox: {live: ["home", "away"]}});
  const target = page.contextWindow("away");
  const groupId = await page.group("G", ["g"]);
  for (const place of [
    {targetId: "gone", position: "before"},
    {targetGroupId: 12345, position: "after"},
    {targetId: "a", position: "inside"},
    {targetId: "a"},
    {position: "before"},
  ]) {
    const reply = await page.background.request("group.move", {
      windowId: page.windowId,
      groupId,
      targetWindowId: target,
      ...place,
    });
    assert.equal(reply.ok, false, JSON.stringify(place));
    assert.equal(page.nativeStrip(), "x g:G");
    assert.equal(page.nativeStrip(target), "a z");
  }
});

test("moved tabs land together where they belong when the target window changes meanwhile (#462)", async () => {
  const branch = ["m0", "m1", "m2", "m3", "m4"];
  const strip = ["p", "q", "u", "v", "w", "x", "y"];
  for (const [change, gone] of [
    ["closes", "q"],
    ["closes", "u"],
    ["closes", "x"],
    ["closes slowly", "u"],
    ["leaves", "u"],
    ["opens", null],
  ]) {
    for (const [where, behind] of [
      [{targetId: "v", position: "after"}, "v"],
      [{targetId: "w", position: "before"}, "v"],
      [{targetId: "v", position: "inside"}, "v"],
      [{}, "y"],
    ]) {
      // The user views the tab that closes or leaves.
      const away = strip.map(id => tab(id, null, {pinned: ["p", "q"].includes(id), active: id === (gone ?? "y")}));
      const moving = [tab("mp", null, {pinned: true}), ...branch.map((id, index) => tab(id, index ? "m0" : null))];
      const page = setup(
        [tab("a", null, {active: true}), ...moving, tab("z")].toSorted((a, b) => b.pinned - a.pinned),
        {
          contexts: {away: {id: "away", name: "Away", tabs: away}},
          firefox: {live: ["home", "away"]},
        },
      );
      const target = page.contextWindow("away");
      const {tabs} = page.firefox.browser;
      const {move} = tabs;
      const other = page.firefox.openWindow([{url: "https://example.com/other", active: true}]).windowId;
      const native = id => page.firefox.windowTabs(target).find(item => item.metadata?.id === id).id;
      let calls = 0;
      tabs.move = async (ids, options) => {
        // The first call has the pinned tab.
        if (++calls === 1 && gone === "q") await tabs.remove(native("q"));
        if (calls === 4 && gone !== "q") {
          if (change === "closes") await tabs.remove(native(gone));
          if (change === "closes slowly") await page.firefox.closeAnimated([native(gone)]);
          if (change === "leaves") {
            page.firefox.events.tabs.onDetached.fire(native(gone), {oldWindowId: target, oldPosition: 2});
            await move(native(gone), {windowId: other, index: -1});
          }
          if (change === "opens") {
            const {id} = await tabs.create({windowId: target, index: 2, url: "https://example.com/new", active: false});
            page.firefox.events.tabs.onCreated.fire(structuredClone(page.firefox.tabs.get(id)));
          }
        }
        return move(ids, options);
      };
      // A pinned tab can't go inside this one.
      const pinned = where.position === "inside" ? [] : ["mp"];
      if (gone === "q" && !pinned.length) continue;
      if (!pinned.length) calls++;
      const params = {tabIds: [...pinned, "m0"], includeDescendants: true, targetWindowId: target, ...where};
      await page.request("tab.move", params);
      page.firefox.finishClosing();
      await page.background.idle();
      const wanted = strip.filter(id => id !== gone);
      wanted.splice(wanted.indexOf(behind) + 1, 0, ...branch);
      wanted.splice(gone === "q" ? 1 : 2, 0, ...pinned);
      const shown = page.firefox.windowTabs(target).map(item => item.metadata.id);
      const known = shown.filter(id => wanted.includes(id));
      assert.deepEqual(known, wanted, `${gone ?? "a tab"} ${change}, ${JSON.stringify(where)}`);
      const [first] = branch.map(id => shown.indexOf(id));
      assert.deepEqual(shown.slice(first, first + branch.length), branch, `together, ${change}`);
    }
  }
});

test("a reopened tab that the user moves to another window while one is closing stays there (#446)", async () => {
  for (const isMoved of [false, true]) {
    const away = {id: "away", name: "Away", tabs: [tab("u")]};
    const page = setup(row("x", "b", "c", "y", "z"), {contexts: {away}, firefox: {live: ["home", "away"]}});
    const {tabs, sessions} = page.firefox.browser;
    await page.request("tree.get");
    await tabs.remove(page.native("b"));
    await tabs.remove(page.native("x"));
    page.firefox.finishClosing();
    await page.request("tree.get");
    const {query} = tabs;
    let isWaiting = false;
    tabs.query = async options => {
      isWaiting ||= /closedTabsLeft/.test(new Error().stack);
      return query(options);
    };
    await page.firefox.closeAnimated([page.native("z")]);
    // Firefox puts it between c and y, and it belongs before c.
    const closed = page.firefox.recentlyClosed.find(entry => entry.tab?.title === "b").tab;
    const {tab: back} = await sessions.restore(closed.sessionId);
    for (let waited = 0; !isWaiting && waited < 1000; waited++) await new Promise(resolve => setTimeout(resolve, 1));
    assert.ok(isWaiting, "the reopened tab waits for the closing one");
    if (isMoved) await tabs.move(back.id, {windowId: page.contextWindow("away"), index: -1});
    page.firefox.finishClosing();
    await page.request("tree.get");
    await page.background.idle();
    assert.equal(page.nativeStrip(), isMoved ? "c y" : "b c y");
    assert.equal(page.nativeStrip(page.contextWindow("away")), isMoved ? "u b" : "u");
  }
});

test("a group comes back when its tabs were closed one by one with the close button (#436)", async () => {
  for (const [isUngrouped, isAtOnce] of [
    [false, false],
    [false, true],
    [true, false],
  ]) {
    const page = setup(row("a", "b", "c", "z"));
    const groupId = await page.group("Trip", ["b", "c"], {color: "green"});
    await page.request("group.note.set", {groupId, note: "Kept"});
    for (const id of ["b", "c"]) {
      if (isUngrouped && id === "c") await page.firefox.browser.tabs.ungroup([page.native("c")]);
      await page.firefox.closeAnimated(isAtOnce ? ["b", "c"].map(page.native) : [page.native(id)]);
      await page.background.idle();
      page.firefox.finishClosing();
      await page.request("tree.get");
      if (isAtOnce) break;
    }
    for (const id of ["c", "b"]) {
      const {tab: closed} = page.firefox.recentlyClosed.find(entry => entry.tab?.title === id);
      await page.firefox.browser.sessions.restore(closed.sessionId);
      for (let i = 0; i < 3; i++) await page.request("tree.get");
    }
    const groups = (await page.request("group.list")).map(({title, color, note}) => [title, color, note]);
    assert.deepEqual(groups, isUngrouped ? [] : [["Trip", "green", "Kept"]]);
    assert.equal(page.nativeStrip(), isUngrouped ? "a b c z" : "a b:new c:new z");
  }
});

test("a group comes back when its last tabs close without the animation (#437)", async () => {
  for (const closed of [["b"], ["b", "c"]]) {
    for (const isRestarted of [false, true]) {
      const page = setup(row("a", "b", "c", "z"));
      const groupId = await page.group("Old name", closed, {color: "green"});
      // Renamed in Firefox.
      await page.firefox.browser.tabGroups.update(groupId, {title: "Trip"});
      await page.request("group.note.set", {groupId, note: "Kept"});
      if (isRestarted) {
        for (const events of Object.values(page.firefox.events)) {
          for (const event of Object.values(events)) event.listeners = [];
        }
        page.background = loadBackground(page.firefox);
        await page.background.idle();
      }
      const ask = method => page.background.request(method, {windowId: page.windowId});
      await page.firefox.browser.tabs.remove(closed.map(page.native));
      page.firefox.finishClosing();
      for (const id of closed.toReversed()) {
        const {tab: entry} = page.firefox.recentlyClosed.find(({tab: item}) => item?.title === id);
        await page.firefox.browser.sessions.restore(entry.sessionId);
        for (let i = 0; i < 3; i++) await ask("tree.get");
      }
      const groups = (await ask("group.list")).result.map(({title, color, note}) => [title, color, note]);
      assert.deepEqual(groups, [["Trip", "green", "Kept"]], `${closed}, restarted: ${isRestarted}`);
    }
  }
});

test("a group comes back when its last tabs close while a long command runs, unless the user ungroups it (#436)", async () => {
  for (const [grouped, closed, isUngrouped] of [
    [["b"], ["b"], false],
    [["b", "c"], ["b", "c"], false],
    [["b", "c"], ["b"], true],
    [["b", "c", "d"], ["b", "c"], true],
  ]) {
    const page = setup(row("a", "b", "c", "d", "z"));
    const groupId = await page.group("Trip", grouped, {color: "green"});
    await page.request("group.note.set", {groupId, note: "Kept"});
    page.background.run("var release; void serialize(() => new Promise(resolve => { release = resolve; }))");
    await page.firefox.closeAnimated(closed.map(page.native));
    await new Promise(resolve => setImmediate(resolve));
    if (isUngrouped) {
      await page.firefox.browser.tabs.ungroup(grouped.filter(id => !closed.includes(id)).map(page.native));
    }
    page.firefox.finishClosing();
    page.background.run("release()");
    await page.request("tree.get");
    for (const id of closed.toReversed()) {
      const {tab: entry} = page.firefox.recentlyClosed.find(({tab: item}) => item?.title === id);
      await page.firefox.browser.sessions.restore(entry.sessionId);
      for (let i = 0; i < 3; i++) await page.request("tree.get");
    }
    const groups = (await page.request("group.list")).map(({title, color, note}) => [title, color, note]);
    const what = `${closed} of ${grouped} closed${isUngrouped ? ", the rest ungrouped" : ""}`;
    assert.deepEqual(groups, isUngrouped ? [] : [["Trip", "green", "Kept"]], what);
  }
});

test("closing many tabs of a group does not ask for the window's tabs for each of them (#436)", async () => {
  for (const isWhole of [false, true]) {
    const page = await largeBranch();
    await page.request("tab.place", {tabId: "p", targetGroupId: page.groupId, position: "inside"});
    const {query} = page.firefox.browser.tabs;
    let asked = 0;
    page.firefox.browser.tabs.query = (...args) => {
      asked++;
      return query(...args);
    };
    const closed = isWhole ? [...page.names, "p", "g"] : page.names.slice(0, 200);
    await page.firefox.closeAnimated(closed.map(page.native));
    await page.background.idle();
    assert.ok(asked < 20, `asked ${asked} times`);
  }
});

test("a group comes back when its last tab closes while another one is still closing (#433)", async () => {
  for (const [method, params] of [
    ["tab.close", {tabIds: ["c"]}],
    ["tab.close", {tabIds: ["c", "z"], includeDescendants: true}],
    ["group.close", {}],
  ]) {
    for (const isWaiting of [false, true]) {
      const page = setup(row("a", "b", "c", "z", "y"));
      const groupId = await page.group("Trip", ["b", "c"], {color: "green"});
      await page.request("group.note.set", {groupId, note: "Kept"});
      await page.firefox.closeAnimated([page.native("b")]);
      if (isWaiting) page.firefox.finishClosing();
      await page.request(method, {...params, ...(method === "group.close" && {groupId})});
      await page.background.idle();
      page.firefox.finishClosing();
      await page.request("tree.get");
      for (const id of ["c", "b"]) {
        const {tab: closed} = page.firefox.recentlyClosed.find(entry => entry.tab?.title === id);
        await page.firefox.browser.sessions.restore(closed.sessionId);
        for (let i = 0; i < 3; i++) await page.request("tree.get");
      }
      const groups = (await page.request("group.list")).map(({title, color, note}) => [title, color, note]);
      const what = `${method} ${JSON.stringify(params)}, ${isWaiting ? "after" : "during"} the animation`;
      assert.deepEqual(groups, [["Trip", "green", "Kept"]], what);
      assert.match(page.nativeStrip(), /^a b:new c:new/, what);
    }
  }
});

test("a new tab, a copy and a branch that comes back get the right place while another tab is still closing (#435)", async () => {
  const names = Array.from({length: 8}, (_, index) => `t${index}`);
  const parentOf = id => (["t3", "t5"].includes(id) ? names[names.indexOf(id) - 1] : null);
  for (const closed of [["t1"], ["t1", "t7"], ["t0", "t1"], ["t6"]]) {
    for (const [what, act, behind] of [
      ["below", page => page.request("tab.open", {url: "https://example.com/new", afterId: "t2"}), "t3"],
      ["child", page => page.request("tab.open", {url: "https://example.com/new", parentId: "t2"}), "t3"],
      ["copy", page => page.request("tab.duplicate", {tabIds: ["t2"]}), "t3"],
      ["two copies", page => page.request("tab.duplicate", {tabIds: ["t2", "t4"]}), "t3"],
      ["undo", page => page.request("branch.undo"), null],
    ]) {
      const page = setup(names.map(id => tab(id, parentOf(id))));
      if (what === "undo") await page.request("tab.close", {tabIds: ["t4"], includeDescendants: true});
      await page.firefox.closeAnimated(closed.map(page.native));
      await act(page);
      page.firefox.finishClosing();
      const shown = page.firefox.windowTabs(page.windowId).map(({metadata}) => metadata.id);
      const wanted = names.filter(id => !closed.includes(id));
      if (behind) wanted.splice(wanted.indexOf("t3") + 1, 0, "new");
      if (what === "two copies") wanted.splice(wanted.indexOf("t5") + 1, 0, "new");
      assert.deepEqual(
        shown.map(id => (names.includes(id) ? id : "new")),
        wanted,
        `${what}, ${closed} closing`,
      );
    }
  }
});

test("a large branch keeps its order when tabs close with Firefox's animation while it moves (#431)", async () => {
  for (const isOut of [false, true]) {
    for (const victims of [["c5"], ["c5", "c120", "c240"], ["a", "c0", "c1"]]) {
      for (const at of [0, 1, 3]) {
        const page = await largeBranch();
        const inside = {tabId: "p", targetGroupId: page.groupId, position: "inside"};
        if (isOut) await page.request("tab.place", inside);
        const natives = victims.map(
          id => page.firefox.windowTabs(page.windowId).find(tab => tab.metadata.id === id).id,
        );
        const {move} = page.firefox.browser.tabs;
        let calls = 0;
        page.firefox.browser.tabs.move = async (...args) => {
          const moved = await move(...args);
          if (calls++ === at) await page.firefox.closeAnimated(natives);
          return moved;
        };
        await page.request("tab.place", isOut ? {tabId: "p", targetId: "z", position: "after"} : inside);
        page.firefox.finishClosing();
        const branch = ["p", ...page.names];
        const wanted = isOut ? ["a", "g:G", "z", ...branch] : ["a", "g:G", ...branch.map(id => `${id}:G`), "z"];
        const open = wanted.filter(id => !victims.includes(id.replace(":G", "")));
        assert.equal(page.nativeStrip(), open.join(" "), `${isOut ? "out" : "in"}: ${victims}, after call ${at}`);
      }
    }
  }
});

test("a large branch keeps its order when several of its tabs close at once while it moves (#429)", async () => {
  for (const isOut of [false, true]) {
    for (const victims of [
      ["c10", "c60", "c120"],
      ["c0", "c1", "c2"],
      ["c200", "c100", "c3"],
      ["c40", "a", "c249"],
    ]) {
      for (const isAfter of [false, true]) {
        for (const at of [0, 1, 2, 4]) {
          const page = await largeBranch();
          const inside = {tabId: "p", targetGroupId: page.groupId, position: "inside"};
          if (isOut) await page.request("tab.place", inside);
          const native = victims.map(
            id => page.firefox.windowTabs(page.windowId).find(tab => tab.metadata.id === id).id,
          );
          const {move, remove} = page.firefox.browser.tabs;
          let calls = 0;
          page.firefox.browser.tabs.move = async (...args) => {
            const isNow = calls++ === at;
            if (isNow && !isAfter) await remove(native);
            const moved = await move(...args);
            if (isNow && isAfter) await remove(native);
            return moved;
          };
          await page.request("tab.place", isOut ? {tabId: "p", targetId: "a", position: "before"} : inside);
          const branch = ["p", ...page.names].filter(id => !victims.includes(id));
          const wanted = isOut ? [...branch, "a", "g:G", "z"] : ["a", "g:G", ...branch.map(id => `${id}:G`), "z"];
          assert.equal(
            page.nativeStrip(),
            wanted.filter(id => !victims.includes(id)).join(" "),
            `${isOut ? "out" : "in"}: ${victims}, ${isAfter}, ${at}`,
          );
        }
      }
    }
  }
});

test("a tab that closed while its branch got grouped comes back into the branch (#429)", async () => {
  for (const method of ["group.create", "group.add"]) {
    for (const victim of ["c0", "c120", "c249"]) {
      const page = await largeBranch();
      const {id: native} = page.firefox.windowTabs(page.windowId).find(item => item.metadata.id === victim);
      const {group} = page.firefox.browser.tabs;
      let isClosed = false;
      page.firefox.browser.tabs.group = async options => {
        if (!isClosed) {
          isClosed = true;
          await page.firefox.browser.tabs.remove(native);
        }
        return group(options);
      };
      const target = method === "group.create" ? {title: "New"} : {groupId: page.groupId};
      await page.request(method, {tabIds: ["p"], ...target});
      await shownTree(page);
      await page.request("tab.closed.restore", {latest: true});
      const title = method === "group.create" ? "New" : "G";
      const branch = [`p<:${title}`, ...page.names.map(id => `${id}<p:${title}`)].join(" ");
      assert.ok((await shownTree(page)).includes(branch), `${method}: ${victim}`);
    }
  }
});

test("a parent that closes while its branch moves comes back where the branch went (#429)", async () => {
  const page = await largeBranch();
  await page.request("tab.place", {tabId: "p", targetId: "a", position: "inside"});
  const {id: native} = page.firefox.windowTabs(page.windowId).find(item => item.metadata.id === "p");
  const {move} = page.firefox.browser.tabs;
  let calls = 0;
  page.firefox.browser.tabs.move = async (...args) => {
    if (calls++ === 2) await page.firefox.browser.tabs.remove(native);
    return move(...args);
  };
  await page.request("tab.place", {tabId: "p", targetGroupId: page.groupId, position: "inside"});
  await page.request("tab.closed.restore", {latest: true});
  const branch = ["p<:G", ...page.names.map(id => `${id}<p:G`)];
  assert.equal(await shownTree(page), ["a<", "g<:G", ...branch, "z<"].join(" "));
});

test("a large move that fails half way loses no tab, group or parent", async () => {
  const page = await largeBranch();
  const before = await page.parents();
  const {move} = page.firefox.browser.tabs;
  let calls = 0;
  page.firefox.browser.tabs.move = async (...args) => {
    if (++calls === 2) throw new Error("Invalid tab ID: 1");
    return move(...args);
  };
  const params = {windowId: page.windowId, tabId: "p", targetGroupId: page.groupId, position: "inside"};
  assert.equal((await page.background.request("tab.place", params)).ok, false);
  assert.deepEqual(Object.keys(await page.parents()).sort(), Object.keys(before).sort());
  assert.ok((await page.request("group.list")).some(group => group.id === page.groupId));
  // The part that moved is in the group. Out of it, the branch is whole again.
  await page.request("group.remove", {tabIds: ["p"]});
  assert.deepEqual(await page.parents(), before);
});

test("a split view in a large branch moves by itself and stays together", async () => {
  const page = await largeBranch();
  const [c10, c11] = ["c10", "c11"].map(
    id => page.firefox.windowTabs(page.windowId).find(item => item.metadata.id === id).id,
  );
  page.firefox.split(c10, c11);
  await page.request("tab.place", {tabId: "p", targetId: "z", position: "after"});
  assert.deepEqual(page.calls, [11, 2, 50, 50, 50, 50, 38]);
  assert.equal(page.nativeStrip(), ["a", "g:G", "z", "p", ...page.names].join(" "));
  assert.ok(page.firefox.tabs.get(c10).splitViewId);
});

test("an undone close in Chrome keeps the tab in its group", async () => {
  const page = setup(row("a", "b", "c", "z"));
  await page.group("G", ["b", "c"]);
  await page.request("tree.get");
  const {tabs, sessions} = page.firefox.browser;
  // Chrome reports that a closing tab left its group, then the close. It reopens it in its group, without its node.
  const {remove} = tabs;
  const groupId = page.firefox.windowTabs(page.windowId)[1].groupId;
  tabs.remove = async ids => {
    for (const id of [ids].flat()) {
      page.firefox.events.tabs.onUpdated.fire(id, {groupId: -1}, {...page.firefox.tabs.get(id), groupId: -1});
      delete page.firefox.tabs.get(id).metadata;
    }
    return remove(ids);
  };
  const {restore} = sessions;
  sessions.restore = async id => {
    const {tab: reopened} = await restore(id);
    await tabs.group({groupId, tabIds: [reopened.id]});
    return {tab: reopened};
  };
  const {record} = await page.request("tab.close", {tabIds: ["c"], record: true});
  await page.request("branch.undo", {record});
  for (let i = 0; i < 3; i++) await page.request("tree.get");
  assert.equal(page.nativeStrip(), "a b:G c:G z");
});

test("a closed tab comes back into its group after the group's window was closed and reopened (#272)", async () => {
  for (const isUngrouped of [false, true]) {
    const page = setup(row("a", "b", "c", "z"));
    const groupId = await page.group("Trip", ["b", "c"], {color: "green"});
    await page.request("group.note.set", {groupId, note: "Kept"});
    await page.firefox.browser.tabs.remove(page.native("b"));
    await page.request("tree.get");
    const other = page.firefox.openWindow([{url: "https://example.com/other", active: true}]);
    const elsewhere = () => page.background.request("tree.get", {windowId: other.windowId});
    await page.firefox.browser.tabs.remove(page.firefox.windowTabs(page.windowId).map(item => item.id));
    await elsewhere();
    page.firefox.events.sessions.onChanged.fire();
    await elsewhere();
    await elsewhere();
    // Firefox gives the group back with its window, under the same ID.
    await page.firefox.browser.sessions.restore(`closed-window-${page.windowId}`);
    const windowId = [...page.firefox.windows.values()].at(-1).id;
    const native = id => page.firefox.windowTabs(windowId).find(item => item.metadata?.id === id).id;
    page.firefox.restoreGroup(groupId, [native("c")]);
    page.firefox.events.sessions.onChanged.fire();
    for (let i = 0; i < 3; i++) await elsewhere();
    const request = (method, params = {}) => page.background.request(method, {windowId, ...params});
    if (isUngrouped) await page.firefox.browser.tabs.ungroup([native("c")]);
    else await request("group.close", {groupId});
    const wanted = isUngrouped ? ["b"] : ["c", "b"];
    for (const id of wanted) {
      const entry = page.firefox.recentlyClosed.find(({tab: closed}) => closed?.title === id);
      entry.tab.windowId = windowId;
      await page.firefox.browser.sessions.restore(entry.tab.sessionId);
      for (let i = 0; i < 3; i++) await elsewhere();
    }
    const groups = (await request("group.list")).result;
    const shown = page.firefox.windowTabs(windowId).map(item => `${item.metadata.id}${item.groupId ? ":G" : ""}`);
    if (isUngrouped) {
      assert.deepEqual(groups, []);
      assert.deepEqual(shown, ["a", "b", "c", "z"]);
    } else {
      assert.deepEqual(
        groups.map(({title, color, note}) => [title, color, note]),
        [["Trip", "green", "Kept"]],
      );
      assert.deepEqual(shown, ["a", "b:G", "c:G", "z"]);
    }
  }
});

test("a closed group survives when Firefox closes its only reopened tab", async () => {
  const h = setup(row("a", "b", "c"));
  const groupId = await h.group("G", ["b", "c"]);
  await h.request("group.note.set", {groupId, note: "Kept"});
  await h.request("group.close", {groupId});
  await reopen(h, "c");
  await h.firefox.browser.tabs.remove(h.firefox.windowTabs(h.windowId).find(item => item.metadata.id === "c").id);
  h.firefox.events.sessions.onChanged.fire();
  await h.request("tree.get");
  await reopen(h, "c", "b");
  assert.deepEqual(await details(h.request), ["G/Kept"]);
  assert.equal(h.nativeStrip(), "a b:new c:new");
});
