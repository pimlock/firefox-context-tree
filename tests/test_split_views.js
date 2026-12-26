"use strict";

// Firefox moves and groups the two tabs of a split view as one. These tests check that Context Tree puts both where the
// user dropped them, in the tab strip and in the tree.
const assert = require("node:assert/strict");
const test = require("node:test");
const {createFirefox, loadBackground, loadScript, tab} = require("./helpers/firefox");

function setup(tabs, {splits = [], contexts = {}, live = ["home"]} = {}) {
  const firefox = createFirefox({contexts: {home: {id: "home", name: "Home", tabs}, ...contexts}, live});
  const background = loadBackground(firefox);
  const [windowId, otherId] = [...firefox.windows.keys()];
  const native = id => [...firefox.tabs.values()].find(item => item.metadata?.id === id).id;
  const split = (first, second) => firefox.split(native(first), native(second));
  for (const pair of splits) split(...pair);
  const request = async (method, params = {}) => {
    const reply = await background.request(method, {windowId, ...params});
    assert.equal(reply.ok, true, `${method}: ${reply.error}`);
    return reply.result;
  };
  // "a [b c]": the strip with the tabs of a split view in brackets.
  const strip = (id = windowId) => {
    const list = firefox.windowTabs(id);
    return list
      .map((item, index) => {
        const isSame = other => item.splitViewId && other?.splitViewId === item.splitViewId;
        const name = item.metadata?.id ?? "?";
        return `${item.splitViewId && !isSame(list[index - 1]) ? "[" : ""}${name}${
          item.splitViewId && !isSame(list[index + 1]) ? "]" : ""
        }`;
      })
      .join(" ");
  };
  const place = (tabId, position, targetId) => request("tab.place", {tabId, targetId, position});
  const parents = async (id = windowId) =>
    Object.fromEntries((await request("tree.get", {windowId: id})).map(node => [node.id, node.parentId]));
  return {firefox, background, windowId, otherId, native, split, request, strip, place, parents};
}

const row = (...ids) => ids.map(id => tab(id));
const letters = row("a", "b", "c", "d", "e", "f");

test("a tab dropped at a split view goes past both of its tabs", async () => {
  for (const [position, target, expected] of [
    ["after", "b", "a [b c] f d e"],
    ["before", "c", "a [b c] f d e"],
    ["after", "c", "a [b c] f d e"],
    ["before", "b", "a f [b c] d e"],
  ]) {
    const {place, strip} = setup(letters, {splits: [["b", "c"]]});
    await place("f", position, target);
    assert.equal(strip(), expected, `${position} ${target}`);
  }
  const {place, strip} = setup(letters, {splits: [["c", "d"]]});
  await place("a", "after", "c");
  assert.equal(strip(), "b [c d] a e f");
});

test("both tabs of a split view go where one of them is dropped", async () => {
  for (const [moved, position, target, expected] of [
    ["b", "after", "e", "a d e [b c] f"],
    ["c", "after", "e", "a d e [b c] f"],
    ["c", "before", "f", "a d e [b c] f"],
    ["b", "after", "f", "a d e f [b c]"],
    ["c", "before", "a", "[b c] a d e f"],
    ["b", "after", "d", "a d [b c] e f"],
  ]) {
    const {place, strip} = setup(letters, {splits: [["b", "c"]]});
    await place(moved, position, target);
    assert.equal(strip(), expected, `${moved} ${position} ${target}`);
  }
});

test("a split view moves past another one", async () => {
  const {place, strip} = setup(letters, {
    splits: [
      ["a", "b"],
      ["d", "e"],
    ],
  });
  await place("a", "after", "d");
  assert.equal(strip(), "c [d e] [a b] f");
  await place("b", "before", "e");
  assert.equal(strip(), "c [d e] [a b] f");
  await place("b", "before", "d");
  assert.equal(strip(), "c [a b] [d e] f");
});

test("a tab dropped on the other side of its split view changes places with it", async () => {
  const {place, strip, parents} = setup([...letters, tab("c1", "c")], {splits: [["b", "c"]]});
  await place("c", "before", "b");
  assert.equal(strip(), "a [c b] c1 d e f");
  await place("c", "after", "b");
  assert.equal(strip(), "a [b c] c1 d e f");
  assert.deepEqual(await parents(), {a: null, b: null, c: null, c1: "c", d: null, e: null, f: null});
});

test("both tabs get the new parent, and their branches come along", async () => {
  const {place, strip, parents} = setup(
    [tab("a"), tab("a1", "a"), tab("b"), tab("b1", "b"), tab("c"), tab("c1", "c"), tab("d")],
    {splits: [["b", "c"]]},
  );
  await place("b", "inside", "a");
  assert.equal(strip(), "a a1 [b c] b1 c1 d");
  assert.deepEqual(await parents(), {a: null, a1: "a", b: "a", b1: "b", c: "a", c1: "c", d: null});
  await place("d", "after", "b");
  assert.equal(strip(), "a a1 [b c] b1 c1 d");
  assert.equal((await parents()).d, "a");
});

test("a tab from another branch comes along in the strip and keeps its parent", async () => {
  const {place, strip, parents, request} = setup(
    [tab("a"), tab("s"), tab("s1", "s"), tab("s2", "s"), tab("u"), tab("r")],
    {splits: [["s1", "u"]]},
  );
  await place("u", "before", "a");
  assert.equal(strip(), "[s1 u] a s s2 r");
  assert.deepEqual(await parents(), {s1: "s", u: null, a: null, s: null, s2: "s", r: null});
  const {id} = await request("group.create", {tabIds: ["r"], title: "G"});
  await request("tab.place", {tabId: "u", targetGroupId: id, position: "inside"});
  await request("group.remove", {tabIds: ["u"]});
  assert.equal((await parents()).s1, "s");
});

test("two tabs that leave their group do not go back under the parent outside it", async () => {
  const opened = () => setup([tab("a"), tab("b", "a"), tab("c", "a"), tab("d"), tab("e")], {splits: [["b", "c"]]});
  for (const [drop, expected] of [
    [{targetId: "d", position: "after"}, "a d [b c] e"],
    [{targetId: "e", position: "before"}, "a d [b c] e"],
  ]) {
    for (const tabId of ["b", "c"]) {
      const {request, strip, parents} = opened();
      await request("group.create", {tabIds: ["b", "c"], title: "G"});
      await request("tab.place", {tabId, ...drop});
      assert.equal(strip(), expected, `${tabId} ${drop.position} ${drop.targetId}`);
      assert.deepEqual(await parents(), {a: null, b: null, c: null, d: null, e: null});
    }
  }
  const {request, strip, parents} = opened();
  const {id} = await request("group.create", {tabIds: ["b", "c", "d"], title: "G"});
  await request("tab.place", {tabId: "c", targetGroupId: id, position: "after"});
  assert.equal(strip(), "a d [b c] e");
  assert.deepEqual(await parents(), {a: null, b: null, c: null, d: null, e: null});
});

test("a split view of tabs that only looked like siblings in their group stays together when it leaves", async () => {
  const {request, strip, parents} = setup([tab("a"), tab("b", "a"), tab("c"), tab("d")], {splits: [["b", "c"]]});
  await request("group.create", {tabIds: ["b"], title: "G"});
  await request("tab.place", {tabId: "c", targetId: "d", position: "after"});
  assert.equal(strip(), "a d [b c]");
  assert.deepEqual(await parents(), {a: null, b: null, c: null, d: null});
});

test("tabs of a split view that are reordered below a closed parent both go back under it", async () => {
  const {firefox, background, place, strip, parents, native, request} = setup(
    [tab("p"), tab("b", "p"), tab("c", "p"), tab("d", "p"), tab("e")],
    {splits: [["b", "c"]]},
  );
  await request("tab.close", {tabIds: ["p"]});
  await background.idle();
  await place("c", "after", "d");
  assert.equal(strip(), "d [b c] e");
  const [{tab: closed}] = firefox.recentlyClosed;
  await firefox.browser.sessions.restore(closed.sessionId);
  await background.idle();
  assert.ok(native("p"));
  const {b, c, d} = await parents();
  assert.deepEqual([b, c, d], ["p", "p", "p"]);
});

test("a child goes where it is dropped, and its parent beside it keeps its own place in the tree", async () => {
  const {place, strip, parents} = setup([tab("q"), tab("l", "q"), tab("r"), tab("r1", "r"), tab("z")], {
    splits: [["q", "l"]],
  });
  await place("l", "inside", "r");
  assert.equal(strip(), "r r1 [q l] z");
  assert.deepEqual(await parents(), {r: null, r1: "r", q: null, l: "r", z: null});
});

test("grouping keeps the sides of a split view, also when the child is on the first one", async () => {
  const {request, strip, firefox, native} = setup([tab("a"), tab("p"), tab("k", "p")]);
  firefox.split(native("k"), native("p"));
  await request("group.create", {tabIds: ["p"], title: "G"});
  assert.equal(strip(), "a [k p]");
  await request("group.remove", {tabIds: ["p"]});
  assert.equal(strip(), "a [k p]");
});

test("a split view of a tab and its child stays a tab and its child", async () => {
  const {place, strip, parents} = setup([tab("a"), tab("b"), tab("b1", "b"), tab("c")], {splits: [["b", "b1"]]});
  await place("b", "after", "c");
  assert.equal(strip(), "a c [b b1]");
  assert.equal((await parents()).b1, "b");
  await place("a", "inside", "b");
  assert.equal(strip(), "c [b b1] a");
  assert.deepEqual(await parents(), {a: "b", b: null, b1: "b", c: null});
});

test("grouping one tab of a split view groups both, and counts both", async () => {
  const {firefox, request, strip, windowId, place} = setup(letters, {splits: [["b", "c"]]});
  const group = await request("group.create", {tabIds: ["c"], title: "G"});
  assert.equal(group.added, 2);
  const grouped = () =>
    firefox
      .windowTabs(windowId)
      .filter(item => item.groupId)
      .map(item => item.metadata.id);
  assert.deepEqual(grouped(), ["b", "c"]);
  await place("e", "after", "b");
  assert.equal(strip(), "a [b c] e d f");
  assert.deepEqual(grouped(), ["b", "c", "e"]);
  await place("c", "after", "f");
  assert.equal(strip(), "a e d f [b c]");
  assert.deepEqual(grouped(), ["e"]);
  assert.equal((await request("group.add", {groupId: group.id, tabIds: ["b"]})).added, 2);
  assert.deepEqual(grouped(), ["e", "b", "c"]);
  assert.equal((await request("group.remove", {tabIds: ["b"]})).removed, 2);
  assert.deepEqual(grouped(), ["e"]);
});

test("a split view moves whole within groups, into one and past one", async () => {
  const {request, strip} = setup(letters, {splits: [["a", "b"]]});
  const {id} = await request("group.create", {tabIds: ["d", "e"], title: "G"});
  await request("tab.place", {tabId: "b", targetGroupId: id, position: "inside"});
  assert.equal(strip(), "c d e [a b] f");
  await request("tab.place", {tabId: "a", targetId: "d", position: "before"});
  assert.equal(strip(), "c [a b] d e f");
  await request("tab.place", {tabId: "a", targetGroupId: id, position: "after"});
  assert.equal(strip(), "c d e [a b] f");
  await request("group.place", {groupId: id, targetId: "b", position: "before"});
  assert.equal(strip(), "c [a b] d e f");
});

test("moving one tab of a split view to a context takes both, with their notes, and saves both contexts", async () => {
  const {firefox, request, strip, otherId} = setup(
    [tab("a"), tab("b", null, {note: "B"}), tab("c", null, {note: "C"}), tab("d")],
    {splits: [["b", "c"]], contexts: {trip: {id: "trip", name: "Trip", tabs: row("x", "y")}}, live: ["home", "trip"]},
  );
  const {moved} = await request("tab.move", {tabIds: ["c"], targetWindowId: otherId, targetId: "x", position: "after"});
  assert.equal(moved, 2);
  assert.equal(strip(), "a d");
  assert.equal(strip(otherId), "x [b c] y");
  const saved = id => firefox.storage["contexts.v1"][id].tabs;
  assert.deepEqual(
    saved("trip").map(({id, note}) => [id, note]),
    [
      ["x", ""],
      ["b", "B"],
      ["c", "C"],
      ["y", ""],
    ],
  );
  assert.deepEqual(
    saved("home").map(({id}) => id),
    ["a", "d"],
  );
  assert.doesNotMatch(JSON.stringify(firefox.storage), /splitId/);
});

test("a hidden split view is in front while it changes windows, and then the tab before it is again", async () => {
  const {firefox, request, otherId, native, windowId} = setup(
    [tab("a", null, {active: true}), tab("b"), tab("c"), tab("d", null, {discarded: true})],
    {splits: [["b", "c"]], contexts: {trip: {id: "trip", name: "Trip", tabs: row("x")}}, live: ["home", "trip"]},
  );
  const front = () => firefox.windowTabs(windowId).find(item => item.active)?.metadata.id;
  const shown = [];
  firefox.fault.tabsMove = () => {
    shown.push(front());
    return false;
  };
  await request("tab.move", {tabIds: ["c"], targetWindowId: otherId});
  assert.deepEqual([...new Set(shown)], ["b"]);
  assert.equal(front(), "a");
  assert.equal(firefox.tabs.get(native("d")).discarded, true, "the tab beside it stays unloaded");
});

// A large branch goes to another window in calls of several unloaded tabs. Loaded tabs and split views have calls of their
// own, and so do the pinned tabs.
function largeBranch(options) {
  const isLoaded = index => [0, 5, 6, 29].includes(index);
  const branch = Array.from({length: 30}, (_, index) =>
    tab(`b${index}`, index ? "b0" : null, {
      discarded: !isLoaded(index),
      ...(index % 7 === 0 && {note: `Note ${index}`, label: `Name ${index}`}),
    }),
  );
  const pinned = ["p", "p1"].map(id => tab(id, id === "p" ? null : "p", {pinned: true, discarded: true}));
  const page = setup([...pinned, ...branch, tab("z")], {
    splits: [["b14", "b15"]],
    contexts: {trip: {id: "trip", name: "Trip", tabs: [tab("x0", null, {pinned: true}), ...row("x", "y")]}},
    live: ["home", "trip"],
    ...options,
  });
  const {move} = page.firefox.browser.tabs;
  const calls = [];
  page.firefox.browser.tabs.move = (ids, where) => {
    calls.push([ids].flat().length);
    return move(ids, where);
  };
  const stored = windowId => page.firefox.windowTabs(windowId).map(item => item.metadata);
  const names = (from, to) => Array.from({length: to - from}, (_, index) => `b${from + index}`).join(" ");
  const moved = `${names(0, 14)} [b14 b15] ${names(16, 30)}`;
  return {...page, calls, stored, moved};
}

test("a large branch goes to another window in a few calls, in order, with everything stored for its tabs (#427)", async () => {
  for (const [where, expected] of [
    [{}, moved => `x0 p p1 x y ${moved}`],
    [{targetId: "x", position: "after"}, moved => `x0 p p1 x ${moved} y`],
  ]) {
    const {request, strip, otherId, calls, stored, moved, windowId} = largeBranch();
    const before = new Map(stored(windowId).map(node => [node.id, node]));
    await request("tab.move", {tabIds: ["p", "b0"], includeDescendants: true, targetWindowId: otherId, ...where});
    assert.equal(strip(otherId), expected(moved));
    assert.equal(strip(), "z");
    // p p1, b0, b1 to b4, b5, b6, b7 to b13, the split view, b16 to b25, b26 to b28, b29.
    assert.deepEqual(calls, [2, 1, 4, 1, 1, 7, 2, 10, 3, 1]);
    for (const node of stored(otherId).filter(({id}) => before.has(id))) {
      const {parentId, note, label} = before.get(node.id);
      assert.deepEqual([node.parentId, node.note, node.label], [parentId, note, label], node.id);
    }
  }
});

test("a move of a large branch that fails or loses a tab half-way brings every tab back (#427)", async () => {
  for (const isClosed of [false, true]) {
    const {firefox, background, windowId, otherId, strip, native, stored, calls} = largeBranch();
    const victim = native("b22");
    const before = stored(windowId);
    const wanted = strip();
    if (isClosed) {
      const {move} = firefox.browser.tabs;
      firefox.browser.tabs.move = async (ids, where) => {
        if ([ids].flat().includes(victim) && firefox.tabs.has(victim)) await firefox.browser.tabs.remove(victim);
        return move(ids, where);
      };
    } else {
      let hasFailed = false;
      firefox.fault.tabsMove = id => {
        if (id !== victim || hasFailed) return false;
        hasFailed = true;
        return true;
      };
    }
    const params = {windowId, tabIds: ["b0"], includeDescendants: true, targetWindowId: otherId};
    const reply = await background.request("tab.move", params);
    assert.equal(reply.ok, false);
    assert.ok(calls.length > 3, "some tabs had moved");
    assert.equal(strip(), isClosed ? wanted.replace(" b22", "") : wanted);
    assert.equal(strip(otherId), "x0 x y");
    const expected = before.filter(({id}) => !isClosed || id !== "b22");
    assert.deepEqual(
      stored(windowId).map(({id, parentId, note, label}) => [id, parentId, note ?? "", label ?? null]),
      expected.map(({id, parentId, note, label}) => [id, parentId, note ?? "", label ?? null]),
    );
  }
});

test("a move that fails brings both tabs back together", async () => {
  const {firefox, background, windowId, otherId, strip} = setup(letters, {
    splits: [["b", "c"]],
    contexts: {trip: {id: "trip", name: "Trip", tabs: row("x")}},
    live: ["home", "trip"],
  });
  firefox.fault.storageSet = values => "contexts.v1" in values;
  const reply = await background.request("tab.move", {windowId, tabIds: ["b"], contextId: "trip"});
  assert.equal(reply.ok, false);
  assert.equal(strip(), "a [b c] d e f");
  assert.equal(strip(otherId), "x");
});

test("a new tab and a copy open after the split view", async () => {
  const {request, strip} = setup(row("a", "b", "c"), {splits: [["a", "b"]]});
  await request("tab.open", {url: "about:newtab", afterId: "a"});
  assert.match(strip(), /^\[a b\] \S+ c$/);
  await request("tab.duplicate", {tabIds: ["a"]});
  assert.match(strip(), /^\[a b\] \S+ \S+ c$/);
  await request("tab.open", {url: "about:newtab", parentId: "a"});
  assert.match(strip(), /^\[a b\] \S+ \S+ \S+ c$/);
});

test("parking a context with a split view does not store the split", async () => {
  const {firefox, request} = setup(row("a", "b"), {splits: [["a", "b"]]});
  firefox.openWindow([{url: "https://example.com/other"}]);
  await request("context.park", {});
  assert.equal(firefox.storage["contexts.v1"].home.tabs.length, 2);
  assert.doesNotMatch(JSON.stringify(firefox.storage), /splitId/);
});

test("Firefox before 149, without split views, shows none", async () => {
  const {request} = setup(row("a", "b"));
  assert.equal(
    (await request("tree.get")).some(node => "splitId" in node),
    false,
  );
});

test("the mark names the other tab and the side of its own", () => {
  const page = loadScript("split-view.js");
  page.sandbox.tabs = [
    {tabId: 1, title: "One", splitId: 4},
    {tabId: 2, title: "Two", splitId: 4},
    {tabId: 3, title: "Alone", splitId: 5},
    {tabId: 4, title: "None"},
  ];
  const partner = index => page.run(`JSON.stringify(splitPartnerIn(tabs, tabs[${index}]))`);
  assert.deepEqual(JSON.parse(partner(0)), {title: "Two", side: "start"});
  assert.deepEqual(JSON.parse(partner(1)), {title: "One", side: "end"});
  assert.equal(partner(2), "null");
  assert.equal(partner(3), "null");
  assert.equal(page.run("splitDescription(splitPartnerIn(tabs, tabs[0]))"), "In split view with “Two”");
});
