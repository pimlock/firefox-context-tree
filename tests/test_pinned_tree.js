"use strict";

// A pinned tab is at the top level or under another pinned tab, however it got its pin or its parent (#347), and the
// tab strip has the tree's order with the pinned tabs first, also after tabs come back (#269, #352).

const assert = require("node:assert/strict");
const test = require("node:test");
const {createFirefox, loadBackground, tab} = require("./helpers/firefox");

const PIN = {pinned: true};

function setup(tabs, options = {}) {
  const contexts = {home: {id: "home", name: "Home", tabs}, ...options.contexts};
  const firefox = createFirefox({contexts, live: options.live ?? ["home"]});
  const background = loadBackground(firefox);
  const windowOf = id => [...firefox.windows.values()].find(win => win.contextId === id)?.id;
  const windowId = windowOf("home");
  const raw = (method, params = {}) => background.request(method, {windowId, ...params});
  const request = async (method, params) => {
    const reply = await raw(method, params);
    assert.equal(reply.ok, true, `${method}: ${reply.error}`);
    return reply.result;
  };
  // The tabs in the order of the strip, as "id*<parent" with a star for pinned ones. Asserts that the tree has the same
  // order, and that no pinned tab is under an unpinned one.
  const shape = async (id = windowId) => {
    for (let i = 0; i < 4; i++) await request("tree.get", {windowId: id});
    const tree = await request("tree.get", {windowId: id});
    const walk = parentId => tree.filter(node => node.parentId === parentId).flatMap(node => [node, ...walk(node.id)]);
    const shown = walk(null);
    const text = node => `${node.id}${node.pinned ? "*" : ""}${node.parentId ? `<${node.parentId}` : ""}`;
    const strip = tree.map(text).join(" ");
    assert.equal(
      [...shown.filter(node => node.pinned), ...shown.filter(node => !node.pinned)].map(text).join(" "),
      strip,
      "the strip has the tree's order",
    );
    const pinned = new Set(tree.filter(node => node.pinned).map(node => node.id));
    for (const node of tree) assert.ok(!node.pinned || !node.parentId || pinned.has(node.parentId), strip);
    return strip;
  };
  const native = id => firefox.windowTabs(windowId).find(item => item.metadata?.id === id).id;
  const reopen = async count => {
    for (let i = 0; i < count; i++) {
      const {sessionId} = firefox.recentlyClosed.find(entry => entry.tab).tab;
      await firefox.browser.sessions.restore(sessionId);
      await shape();
    }
  };
  return {firefox, background, windowId, windowOf, raw, request, shape, native, reopen};
}

const branch = () => [tab("a"), tab("b", "a"), tab("c", "b"), tab("d", "a"), tab("e")];

test("pinning a child takes it out of its branch with its children, and unpinning puts it back", async () => {
  for (const pin of [
    (page, pinned) => page.request("tab.pin", {tabId: "b", pinned}),
    (page, pinned) => page.firefox.browser.tabs.update(page.native("b"), {pinned}),
  ]) {
    const page = setup(branch());
    await page.shape();
    await pin(page, true);
    assert.equal(await page.shape(), "b* c<b a d<a e");
    await pin(page, false);
    assert.equal(await page.shape(), "a b<a c<b d<a e");
  }
});

test("a pinned branch stays together under its nearest pinned ancestor", async () => {
  const page = setup([tab("p", null, PIN), tab("a", "p"), tab("b", "a"), tab("c", "b")]);
  await page.request("tab.pin", {tabId: "b", pinned: true});
  assert.equal(await page.shape(), "p* b*<p c<b a<p");
  await page.request("tab.pin", {tabIds: ["c", "a"], pinned: true});
  assert.equal(await page.shape(), "p* a*<p b*<a c*<b");
  await page.request("tab.pin", {tabId: "p", pinned: false});
  assert.equal(await page.shape(), "a* b*<a c*<b p");
});

test("the children of pinned tabs follow the pinned tabs' order", async () => {
  const pins = [tab("p", null, PIN), tab("q", null, PIN), tab("p1", "p"), tab("q1", "q"), tab("z")];
  const page = setup(pins);
  await page.request("tab.place", {tabId: "q", targetId: "p", position: "before"});
  assert.equal(await page.shape(), "q* p* q1<q p1<p z");
  await page.request("tab.open", {url: "https://example.com/new", parentId: "p", active: false});
  assert.match(await page.shape(), /^q\* p\* q1<q p1<p \S+<p z$/);

  const closing = setup(pins);
  await closing.shape();
  await closing.firefox.browser.tabs.remove(closing.native("p"));
  assert.equal(await closing.shape(), "q* q1<q p1 z");
  await closing.reopen(1);
  assert.equal(await closing.shape(), "p* q* p1<p q1<q z");
});

test("commands and tools refuse a pinned tab under an unpinned one, and say why", async () => {
  const page = setup([tab("p", null, PIN), tab("q", null, PIN), tab("a"), tab("b", "a")], {
    contexts: {away: {id: "away", name: "Away", tabs: [tab("y")]}},
    live: ["home", "away"],
  });
  const refused = {
    code: "pinnedParent",
    error: "A pinned tab can only be at the top level or under another pinned tab.",
  };
  const away = page.windowOf("away");
  for (const [method, params] of [
    ["tab.place", {tabId: "p", targetId: "a", position: "inside"}],
    ["tab.reparent", {tabId: "p", parentId: "b"}],
    ["tab.move", {tabIds: ["p"], targetWindowId: away, targetId: "y", position: "inside"}],
  ]) {
    const {ok, code, error} = await page.raw(method, params);
    assert.deepEqual({ok, code, error}, {ok: false, ...refused}, method);
  }
  assert.equal(await page.shape(), "p* q* a b<a");
  await page.request("tab.place", {tabId: "q", targetId: "p", position: "inside"});
  await page.request("tab.place", {tabId: "a", targetId: "q", position: "inside"});
  assert.equal(await page.shape(), "p* q*<p a<q b<a");
});

test("a saved context with a pinned tab in an unpinned branch opens without it there, and loses nothing", async () => {
  const saved = [
    tab("pin", "mid", {pinned: true, note: "Keep", label: "Mine", folded: true}),
    tab("root"),
    tab("mid", "root"),
    tab("kid", "pin"),
    tab("last", "root"),
  ];
  const page = setup([tab("h")], {contexts: {old: {id: "old", name: "Old", note: "n", tabs: saved}}});
  assert.equal((await page.background.request("context.open", {contextId: "old"})).ok, true);
  const windowId = page.windowOf("old");
  assert.equal(await page.shape(windowId), "pin* kid<pin root mid<root last<root");
  const [pin] = await page.request("tree.get", {windowId});
  assert.deepEqual([pin.note, pin.label, pin.folded], ["Keep", "Mine", true]);
  assert.equal((await page.background.request("context.park", {windowId})).ok, true);
  const {old} = page.firefox.storage["contexts.v1"];
  assert.deepEqual(
    old.tabs.map(({id, parentId}) => [id, parentId]),
    [
      ["pin", null],
      ["kid", "pin"],
      ["root", null],
      ["mid", "root"],
      ["last", "root"],
    ],
  );
  assert.equal(old.note, "n");
});

test("a window that was open before the rule gets its strip in order when Context Tree starts", async () => {
  const page = setup([tab("p", null, PIN), tab("q", "a", PIN), tab("p1", "p"), tab("a"), tab("q1", "q")]);
  await page.background.idle();
  assert.equal(await page.shape(), "p* q* p1<p q1<q a");
});

test("Undo close branch brings back a branch whose pinned parent was unpinned meanwhile", async () => {
  const page = setup([tab("p", null, PIN), tab("q", "p", PIN), tab("q1", "q"), tab("z")]);
  await page.request("tab.close", {tabIds: ["q"], includeDescendants: true});
  await page.request("tab.pin", {tabId: "p", pinned: false});
  await page.request("branch.undo");
  assert.equal(await page.shape(), "q* q1<q p z");
});

test("Undo close branch keeps a tab beside a group that moves too", async () => {
  const page = setup([
    tab("t0", null, PIN),
    tab("t2", "t0", PIN),
    tab("e", "t0"),
    tab("t4"),
    tab("t3"),
    tab("t5", "t2"),
    tab("g", "t0"),
    tab("z"),
  ]);
  await page.request("group.create", {tabIds: ["g", "t4"], title: "G"});
  await page.request("tab.close", {tabIds: ["t2", "g"], includeDescendants: true});
  await page.request("tab.place", {tabId: "t4", targetId: "e", position: "before"});
  await page.request("branch.undo");
  assert.match(await page.shape(), /^t0\* t2\*<t0 t5<t2 t4<t0 e<t0 /);
});

test("a branch closed before a group was made of its parent comes back beside it (#352)", async () => {
  const page = setup([tab("t1"), tab("t2", "t1"), tab("t4", "t1"), tab("t3"), tab("t5")]);
  await page.request("tab.close", {tabIds: ["t4", "t2"]});
  await page.request("group.create", {tabIds: ["t1", "t5"], title: "G"});
  await page.reopen(2);
  assert.equal(await page.shape(), "t1 t2<t1 t4<t1 t5 t3");
});

test("a parent reopened after its child moved to the front comes back before it (#269)", async () => {
  const page = setup([tab("0"), tab("1"), tab("2", "1"), tab("3", "1"), tab("4"), tab("5")]);
  await page.request("tab.close", {tabIds: ["1"], includeDescendants: true});
  for (const id of ["2", "3"]) {
    const {tab: closed} = page.firefox.recentlyClosed.find(entry => entry.tab?.url.endsWith(`/${id}`));
    await page.firefox.browser.sessions.restore(closed.sessionId);
    await page.shape();
  }
  await page.firefox.browser.tabs.move(page.native("3"), {windowId: page.windowId, index: 0});
  await page.reopen(1);
  assert.equal(await page.shape(), "0 1 3<1 2<1 4 5");
});
