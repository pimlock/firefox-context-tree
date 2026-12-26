"use strict";

// Interactive tab moves (move.js) and branch undo (undo.js).

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createClock, createFirefox, loadBackground, tab} = require("./helpers/firefox");

function setup({contexts = {}, live = [], startPages} = {}) {
  const firefox = createFirefox({contexts, live, startPages, clock: createClock(Date.UTC(2026, 2, 1))});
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
    remaining: [
      ["a", null],
      ["a11", "a"],
      ["a2", "a"],
      ["b", null],
    ],
  });
  assert.deepEqual(split(["a1"], true), {
    transferred: [
      ["a1", null],
      ["a11", "a1"],
    ],
    remaining: [
      ["a", null],
      ["a2", "a"],
      ["b", null],
    ],
  });
  assert.deepEqual(split(["a", "a11"], false), {
    transferred: [
      ["a", null],
      ["a11", "a"],
    ],
    remaining: [
      ["a1", null],
      ["a2", null],
      ["b", null],
    ],
  });
  assert.deepEqual(split(["a"], true).remaining, [["b", null]]);
});

test("moving a branch to a parked context opens it and saves both trees", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: branchy()},
      later: {id: "later", name: "Later", tabs: [tab("l", null, {active: true})]},
    },
    live: ["work"],
  });
  const source = windowOf(h, "work");
  const reply = await h.request("tab.move", {
    windowId: source,
    contextId: "later",
    tabIds: ["a1"],
    includeDescendants: true,
  });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.moved, 2);
  assert.equal(windowOf(h, "later"), reply.result.windowId);
  assert.deepEqual(links(await liveTree(h, reply.result.windowId)), [
    ["l", null],
    ["a1", null],
    ["a11", "a1"],
  ]);
  const saved = h.firefox.storage["contexts.v1"];
  assert.deepEqual(links(saved.later.tabs), [
    ["l", null],
    ["a1", null],
    ["a11", "a1"],
  ]);
  assert.deepEqual(links(saved.work.tabs), [
    ["a", null],
    ["a2", "a"],
    ["b", null],
  ]);
});

const failures = {
  "a native tab move": (h, source) => {
    let moves = 0;
    h.firefox.fault.tabsMove = (_id, windowId) => windowId !== source && ++moves === 2;
    return /Simulated tabsMove failure/;
  },
  "saving the moved trees": h => {
    h.firefox.fault.storageSet = values => "contexts.v1" in values;
    return /Simulated storageSet failure/;
  },
};
for (const [step, inject] of Object.entries(failures)) {
  test(`a failure in ${step} puts every tab back in its original place and tree`, async () => {
    const h = setup({
      contexts: {
        work: {id: "work", name: "Work", tabs: branchy()},
        later: {id: "later", name: "Later", tabs: [tab("l", null, {active: true})]},
      },
      live: ["work", "later"],
    });
    const source = windowOf(h, "work");
    const before = h.firefox.windowTabs(source).map(t => [t.id, t.index]);
    const error = inject(h, source);
    const reply = await h.request("tab.move", {
      windowId: source,
      contextId: "later",
      tabIds: ["a1"],
      includeDescendants: true,
    });
    assert.equal(reply.ok, false);
    assert.match(reply.error, error);
    assert.deepEqual(
      h.firefox.windowTabs(source).map(t => [t.id, t.index]),
      before,
    );
    assert.deepEqual(links(await liveTree(h, source)), links(branchy()));
    assert.deepEqual(links(await liveTree(h, windowOf(h, "later"))), [["l", null]]);
  });
}

test("moving every tab keeps the source window open on a blank placeholder tab", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w", null, {active: true})]},
      later: {id: "later", name: "Later", tabs: [tab("l", null, {active: true})]},
    },
    live: ["work"],
  });
  const source = windowOf(h, "work");
  assert.equal((await h.request("tab.move", {windowId: source, contextId: "later", tabIds: ["w"]})).ok, true);
  assert.deepEqual(
    h.firefox.windowTabs(source).map(t => t.url),
    ["about:blank"],
  );
  // The placeholder is what the window now shows, so it is what the context saves.
  assert.deepEqual(
    h.firefox.storage["contexts.v1"].work.tabs.map(t => t.url),
    ["about:blank"],
  );
});

test("invalid moves are rejected before any tab changes window", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w", null, {active: true}), tab("shared")]},
      later: {id: "later", name: "Later", tabs: [tab("shared", null, {active: true})]},
    },
    live: ["work"],
  });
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
  assert.deepEqual((await h.request("tab.close", {windowId, tabIds: ["a1"], includeDescendants: true})).result, {
    closed: 2,
  });
  assert.deepEqual(links(await liveTree(h, windowId)), [
    ["a", null],
    ["a2", "a"],
    ["b", null],
  ]);
  const reply = await h.request("branch.undo");
  assert.deepEqual(reply.result, {windowId, restored: 2});
  assert.deepEqual(links(await liveTree(h, windowId)), links(branchy()));
  assert.equal(h.firefox.storage["branchUndo.v1"], undefined);
  assert.deepEqual(await h.request("branch.undo"), {
    ok: false,
    error: "No closed branch to restore.",
    code: "noClosedBranch",
    params: [],
  });
});

// What the sidebar does: it keeps the record of its own close, and undoes with it.
async function recordedClose(h, windowId, tabIds, extra = {}) {
  const reply = await h.request("tab.close", {windowId, tabIds, includeFoldedBranches: true, record: true, ...extra});
  assert.equal(reply.ok, true, reply.error);
  return reply.result;
}

test("a close undone with its record comes back also after a branch closed in another window (#92)", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: branchy()},
      trip: {id: "trip", name: "Trip", tabs: [tab("x"), tab("x1", "x"), tab("y")]},
    },
    live: ["work", "trip"],
  });
  const [work, trip] = ["work", "trip"].map(id => windowOf(h, id));
  const {record} = await recordedClose(h, work, ["a"], {includeDescendants: true});
  await recordedClose(h, trip, ["x"], {includeDescendants: true});
  assert.deepEqual((await h.request("branch.undo", {record})).result, {windowId: work, restored: 4});
  assert.deepEqual(links(await liveTree(h, work)), links(branchy()));
  assert.equal((await liveTree(h, trip)).length, 1, "the other window's close stays");
  assert.deepEqual((await h.request("branch.undo")).result, {windowId: trip, restored: 2}, "for Undo close branch");
});

test("a selection with a folded branch comes back whole when Firefox forgot part of it (#92)", async () => {
  const tabs = [
    tab("root", null, {folded: true}),
    ...Array.from({length: 19}, (_, index) => tab(`child${index}`, "root")),
    ...Array.from({length: 20}, (_, index) => tab(`alone${index}`)),
    tab("stays", null, {active: true}),
  ];
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  const alone = tabs.map(({id}) => id).filter(id => id.startsWith("alone"));
  for (const tabIds of [alone, ["root", ...alone]]) {
    const {closed, record} = await recordedClose(h, windowId, tabIds);
    // Firefox remembers 25 closed tabs of a window.
    h.firefox.recentlyClosed.splice(tabIds === alone ? 15 : 25);
    assert.deepEqual((await h.request("branch.undo", {record})).result, {windowId, restored: closed});
    assert.deepEqual(links(await liveTree(h, windowId)), links(tabs));
  }
});

test("undo reopens the current tab that the sidebar closed, with its history, and not a later one with the same address (#92)", async () => {
  const url = "https://example.com/same";
  const tabs = [tab("mine", null, {url, active: true}), tab("other", null, {url}), tab("stays")];
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  const {record} = await recordedClose(h, windowId, ["mine"]);
  const [other, stays] = h.firefox.windowTabs(windowId);
  await h.firefox.browser.tabs.update(stays.id, {active: true});
  await h.firefox.browser.tabs.remove(other.id);
  h.firefox.browser.tabs.create = async () => assert.fail("a new tab has no history");
  assert.deepEqual((await h.request("branch.undo", {record})).result, {windowId, restored: 1});
  const back = await liveTree(h, windowId);
  assert.deepEqual(links(back), [
    ["mine", null],
    ["stays", null],
  ]);
  assert.equal(back.find(({active}) => active).id, "mine");
  assert.equal(h.firefox.recentlyClosed.length, 1);
});

// Views a tab for a while, as Firefox tells a current tab by when it was last viewed.
async function view(h, windowId, id) {
  const {tabId} = (await liveTree(h, windowId)).find(node => node.id === id);
  h.firefox.clock.advance(5000);
  await h.firefox.browser.tabs.update(tabId, {active: true});
  h.firefox.clock.advance(5000);
}
const viewed = async (h, windowId) => (await liveTree(h, windowId)).find(({active}) => active)?.id;

for (const [what, tabIds, folded] of [
  ["one tab", ["b"], false],
  ["a selection", ["a1", "b"], false],
  ["a branch", ["a"], true],
]) {
  test(`undoing the close of ${what} goes back to its current tab, and otherwise stays on the viewed one (#92)`, async () => {
    const tabs = [...branchy(), tab("viewed")].map(node => ({
      ...node,
      active: false,
      folded: folded && node.id === "a",
    }));
    tabs.at(-1).active = true;
    for (const current of [false, true]) {
      for (const way of ["record", ...(folded ? ["Undo close branch"] : [])]) {
        const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
        const windowId = windowOf(h, "work");
        const inClose = folded ? "a1" : tabIds.at(-1);
        if (current) await view(h, windowId, inClose);
        const {record} = await recordedClose(h, windowId, tabIds);
        await view(h, windowId, "viewed");
        const activated = [];
        const {update} = h.firefox.browser.tabs;
        h.firefox.browser.tabs.update = (id, options) => {
          if (options.active) activated.push(id);
          return update(id, options);
        };
        const reply = await h.request("branch.undo", way === "record" ? {record} : {});
        assert.equal(reply.ok, true, reply.error);
        assert.deepEqual(links(await liveTree(h, windowId)), links(tabs), way);
        assert.equal(await viewed(h, windowId), current ? inClose : "viewed", `${way}, current: ${current}`);
        // Firefox shows a single tab as it reopens it. Several come back without a tab switch, which would take the
        // keyboard from the sidebar.
        if (!current && record.tabs.length > 1) assert.deepEqual(activated, []);
      }
    }
  });
}

test("undoing the close of one tab in the background reopens it, with its history, and not as viewed", async () => {
  for (const browserName of ["Firefox", "Chrome"]) {
    const tabs = [...branchy(), tab("viewed")].map(node => ({...node, active: node.id === "viewed"}));
    Object.assign(tabs[1], {note: "A note", label: "A name", title: "A name", lastUsedAt: 1000});
    const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
    const windowId = windowOf(h, "work");
    const {tabs: api, sessions} = h.firefox.browser;
    for (const win of h.firefox.windows.values()) win.focused = true;
    const {record} = await recordedClose(h, windowId, ["a1"]);
    api.create = async () => assert.fail("a new tab has no history");
    const {restore, getRecentlyClosed} = sessions;
    // Unloading would lose typed text and the scroll position.
    api.discard = async () => assert.fail("the tab is unloaded");
    const viewedTab = h.firefox.windowTabs(windowId).find(({active}) => active);
    sessions.restore = async id => {
      const result = await restore(id);
      h.firefox.events.tabs.onActivated.fire({windowId, tabId: result.tab.id, previousTabId: viewedTab.id});
      if (browserName === "Chrome") delete h.firefox.tabs.get(result.tab.id).metadata;
      return result;
    };
    if (browserName === "Chrome") {
      sessions.getRecentlyClosed = async filter =>
        (await getRecentlyClosed(filter)).map(entry => ({...entry, tab: {...entry.tab, windowId: 0}}));
    }
    assert.deepEqual((await h.request("branch.undo", {record})).result, {windowId, restored: 1});
    const back = await liveTree(h, windowId);
    assert.deepEqual(links(back), links(tabs), browserName);
    assert.equal(await viewed(h, windowId), "viewed");
    const {note, label, lastUsedAt} = back.find(({id}) => id === "a1");
    assert.deepEqual([note, label, lastUsedAt], ["A note", "A name", 1000]);
  }
});

test("Reopen closed tab goes back to a tab that was current, and otherwise stays on the viewed one (#92)", async () => {
  for (const current of [false, true]) {
    const tabs = [...branchy(), tab("viewed")].map(node => ({...node, active: node.id === "viewed"}));
    const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
    const windowId = windowOf(h, "work");
    h.firefox.clock.advance(5000);
    if (current) await view(h, windowId, "b");
    await h.request("tab.close", {windowId, tabIds: ["b"]});
    await view(h, windowId, "viewed");
    assert.equal((await h.request("tab.closed.restore", {windowId, latest: true})).ok, true);
    assert.equal(await viewed(h, windowId), current ? "b" : "viewed", String(current));
  }
});

test("undo brings back a tab whose page Firefox won't reopen, and one whose session it lost or can't restore (#92)", async () => {
  for (const lose of [
    h => h.firefox.recentlyClosed.splice(0),
    h => {
      h.firefox.browser.sessions.restore = async () => {
        throw new Error("Could not restore the tab");
      };
    },
    // As in Chrome, which does not say which window a closed tab was in.
    h => {
      const list = h.firefox.browser.sessions.getRecentlyClosed;
      h.firefox.browser.sessions.getRecentlyClosed = async filter =>
        (await list(filter)).map(entry => ({...entry, tab: {...entry.tab, windowId: undefined}}));
    },
  ]) {
    const tabs = [tab("config", null, {url: "about:config"}), tab("page"), tab("stays", null, {active: true})];
    const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
    const windowId = windowOf(h, "work");
    const {record} = await recordedClose(h, windowId, ["config", "page"]);
    lose(h);
    assert.deepEqual((await h.request("branch.undo", {record})).result, {windowId, restored: 2});
    assert.deepEqual(links(await liveTree(h, windowId)), links(tabs));
  }
});

test("undo with a record skips what is open again, also when that is everything (#92)", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: branchy()}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  const {record} = await recordedClose(h, windowId, ["a1", "a2"]);
  await h.request("tab.closed.restore", {windowId, latest: true});
  assert.equal((await h.request("branch.undo", {record})).result.restored, 1);
  assert.deepEqual(links(await liveTree(h, windowId)), links(branchy()));
  assert.equal((await h.request("branch.undo", {record})).result.restored, 0);
  assert.equal((await liveTree(h, windowId)).length, branchy().length);
});

test("undo after Firefox reopened part of a closed branch restores the rest around it", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: branchy()}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  await h.request("tab.close", {windowId, tabIds: ["a"], includeDescendants: true});
  const reopened = await h.request("tab.closed.restore", {windowId, latest: true});
  assert.equal(reopened.ok, true, reopened.error);
  assert.deepEqual(links(await liveTree(h, windowId)), [
    ["a2", null],
    ["b", null],
  ]);
  const reply = await h.request("branch.undo");
  assert.deepEqual(reply.result, {windowId, restored: 3});
  assert.deepEqual(links(await liveTree(h, windowId)), links(branchy()));
  assert.equal(h.firefox.windowTabs(windowId).length, branchy().length, "the reopened tab is not restored twice");
});

const closedUrls = h => h.firefox.recentlyClosed.map(entry => entry.tab.url.split("/").at(-1));

test("after undo close branch, reopen closed tab cannot bring the branch back a second time (#109)", async () => {
  const h = setup({
    contexts: {work: {id: "work", name: "Work", tabs: [...branchy(), tab("c")]}},
    live: ["work"],
  });
  const windowId = windowOf(h, "work");
  await h.request("tab.close", {windowId, tabIds: ["c"]});
  await h.request("tab.close", {windowId, tabIds: ["a1"], includeDescendants: true});
  assert.deepEqual(closedUrls(h), ["c", "a1", "a11"]);
  assert.equal((await h.request("branch.undo")).ok, true);
  assert.deepEqual(closedUrls(h), ["c"], "only the tab closed on its own can still be reopened");
  assert.equal((await h.request("tab.closed.restore", {windowId, latest: true})).ok, true);
  await h.idle();
  assert.deepEqual(links(await liveTree(h, windowId)), [...links(branchy()), ["c", null]]);
  assert.equal((await h.request("tab.closed.restore", {windowId, latest: true})).code, "noClosedTab");
});

test("undo close branch forgets only the closed tabs it restores", async () => {
  const tabs = [tab("a", null, {active: true}), tab("a1", "a", {folded: true}), tab("a11", "a1"), tab("b")];
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  await h.request("tab.close", {windowId, tabIds: ["a1", "b"], includeFoldedBranches: true});
  assert.deepEqual(closedUrls(h), ["a1", "a11", "b"]);
  assert.equal((await h.request("branch.undo")).result.restored, 2);
  assert.deepEqual(closedUrls(h), ["b"]);
});

test("undo after reopening part of a branch forgets the rest of its closed tabs", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: branchy()}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  await h.request("tab.close", {windowId, tabIds: ["a"], includeDescendants: true});
  await h.request("tab.closed.restore", {windowId, latest: true});
  await h.idle();
  assert.equal((await h.request("branch.undo")).result.restored, 3);
  assert.deepEqual(closedUrls(h), []);
});

test("undo close branch is dropped once every tab of the branch was reopened one by one (#104)", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: branchy()}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  await h.request("tab.close", {windowId, tabIds: ["a1"], includeDescendants: true});
  await h.request("tab.closed.restore", {windowId, latest: true});
  await h.idle();
  assert.notEqual(h.firefox.storage["branchUndo.v1"], undefined, "one tab of the branch is still closed");
  await h.request("tab.closed.restore", {windowId, latest: true});
  await h.idle();
  assert.deepEqual(links(await liveTree(h, windowId)), links(branchy()));
  assert.equal(h.firefox.storage["branchUndo.v1"], undefined);
  assert.equal((await h.request("branch.undo")).code, "noClosedBranch");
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
  assert.deepEqual(links(await liveTree(h, reply.result.windowId)), [
    ["r", null],
    ["c", "r"],
  ]);
});

test("after undo close branch that closed the whole window, Firefox can't reopen that window a second time (#125)", async () => {
  const tabs = [tab("r", null, {active: true}), tab("c", "r")];
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
  h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const other = h.firefox.openWindow([{url: "https://example.com/other"}]);
  await h.firefox.browser.tabs.remove(other.tabIds[0]);
  const windowId = windowOf(h, "work");
  await h.request("tab.close", {windowId, tabIds: ["r"], includeDescendants: true});
  const closedWindows = () =>
    h.firefox.recentlyClosed.filter(entry => entry.window).map(entry => entry.window.sessionId);
  assert.deepEqual(closedWindows(), [`closed-window-${windowId}`, `closed-window-${other.windowId}`]);
  const reply = await h.request("branch.undo");
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(closedWindows(), [`closed-window-${other.windowId}`], "only the other closed window is left");
});

test("a closed window that Firefox lists only later, as with a busy page, can't reopen after its undo (#417)", async () => {
  const pages = ["r", "c"].map(id => tab(id).url);
  const start = async () => {
    const h = setup({contexts: {}, live: []});
    const {windowId, tabIds} = h.firefox.openWindow(pages.map(url => ({url})));
    h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
    // A window with the same pages that closed before stays.
    const same = h.firefox.openWindow(pages.map(url => ({url})));
    await h.firefox.browser.tabs.remove(same.tabIds);
    const [root, child] = (await h.request("tree.get", {windowId})).result;
    await h.request("tab.reparent", {windowId, tabId: child.id, parentId: root.id});
    const {sessions} = h.firefox.browser;
    const {getRecentlyClosed} = sessions;
    const late = `closed-window-${windowId}`;
    let listed = false;
    sessions.getRecentlyClosed = async options =>
      (await getRecentlyClosed(options)).filter(entry => listed || entry.window?.sessionId !== late);
    const list = async () => {
      listed = true;
      h.firefox.events.sessions.onChanged.fire();
      await h.request("window.list");
    };
    const closed = () => h.firefox.recentlyClosed.flatMap(({window}) => (window ? [window.sessionId] : []));
    await h.request("tab.close", {windowId, tabIds: [root.id], includeDescendants: true});
    assert.deepEqual(closed(), [late, `closed-window-${same.windowId}`]);
    const undo = async () => {
      const reply = await h.request("branch.undo");
      assert.equal(reply.ok, true, reply.error);
    };
    return {h, late, same: `closed-window-${same.windowId}`, tabIds, list, closed, undo};
  };
  const after = await start();
  await after.undo();
  await after.list();
  assert.deepEqual(after.closed(), [after.same], "listed after the undo");

  const before = await start();
  await before.list();
  assert.deepEqual(before.closed(), [before.late, before.same], "it stays until the undo");
  await before.undo();
  assert.deepEqual(before.closed(), [before.same], "listed before the undo");

  // The window that the undo opened closes too. That is the only copy, so it can be reopened.
  const again = await start();
  await again.undo();
  const {tabs} = again.h.firefox.browser;
  const reopened = (await tabs.query({})).filter(item => pages.includes(item.url));
  assert.equal(reopened.length, 2);
  await tabs.remove(reopened.map(item => item.id));
  again.h.firefox.events.windows.onRemoved.fire(reopened[0].windowId);
  again.h.firefox.events.sessions.onChanged.fire();
  await again.h.request("window.list");
  assert.ok(again.closed().includes(`closed-window-${reopened[0].windowId}`));
});

for (const named of [false, true]) {
  test(`once Firefox reopens the window a whole-window branch closed, there is nothing to undo (${named ? "named" : "unnamed"}, #134)`, async () => {
    const tabs = [tab("r", null, {active: true}), tab("c", "r")];
    const h = setup(named ? {contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]} : {});
    h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
    const windowId = named
      ? windowOf(h, "work")
      : h.firefox.openWindow(tabs.map(({id, parentId, url, active}) => ({url, active, metadata: {id, parentId}})))
          .windowId;
    await h.request("tab.close", {windowId, tabIds: ["r"], includeDescendants: true});
    assert.notEqual(h.firefox.storage["branchUndo.v1"], undefined);
    await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
    await h.idle();
    assert.equal(h.firefox.storage["branchUndo.v1"], undefined, "Undo close branch is no longer offered");
    assert.equal((await h.request("branch.undo")).code, "noClosedBranch");
    const open = [...h.firefox.tabs.values()].map(item => item.url).sort();
    assert.deepEqual(open, ["https://example.com/c", "https://example.com/elsewhere", "https://example.com/r"]);
  });
}

// #155: Close branch on every tab of a named window saves the context with no tabs as the window closes.
// root
// ├─ t1 … t10 (t6 selected)
// └─ t11 under t10
const bigTree = () => [
  tab("root"),
  ...Array.from({length: 10}, (_, i) => tab(`t${i + 1}`, "root", {active: i === 5})),
  tab("t11", "t10"),
];
const timerList = (firefox, timers) => (run, ms) => timers.push({run, at: firefox.clock.now() + ms});
const closeWholeWindow = async ({tabs = bigTree(), reopenedPagesLoad = true} = {}) => {
  const firefox = createFirefox({
    contexts: {work: {id: "work", name: "Work", tabs}},
    live: ["work"],
    clock: createClock(Date.UTC(2026, 2, 1)),
    reopenedPagesLoad,
  });
  // The wait for a reopened page runs on this list instead of a real timer.
  const timers = [];
  const h = {firefox, timers, ...loadBackground(firefox, {globals: {setTimeout: timerList(firefox, timers)}})};
  firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const windowId = windowOf(h, "work");
  const reply = await h.request("tab.close", {
    windowId,
    contextId: "work",
    tabIds: [tabs[0].id],
    includeDescendants: true,
  });
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(firefox.storage["contexts.v1"].work.tabs, []);
  return {h, windowId};
};
const saved = (h, id) =>
  h.firefox.storage["contexts.v1"][id].tabs.map(({id: tabId, parentId, url, active}) => ({
    id: tabId,
    parentId,
    url,
    active: active === true,
  }));
const expected = tabs => tabs.map(({id, parentId, url, active}) => ({id, parentId, url, active: active === true}));

const savedPages = (h, id = "work") => h.firefox.storage["contexts.v1"][id].tabs.map(({url, title}) => ({url, title}));
// Runs the timers that are due, as the background's checks and the end of its wait.
const runTimers = async (h, ms = 10000) => {
  h.firefox.clock.advance(ms);
  const due = h.timers.filter(timer => timer.at <= h.firefox.clock.now());
  h.timers.splice(0, Infinity, ...h.timers.filter(timer => !due.includes(timer)));
  for (const timer of due) timer.run();
  await h.idle();
};
const update = async (h, id, values, changes = values) => {
  Object.assign(h.firefox.tabs.get(id), values);
  h.firefox.events.tabs.onUpdated.fire(id, changes, structuredClone(h.firefox.tabs.get(id)));
  await h.idle();
};

test("a named window that Firefox's Reopen Closed Window brings back after Close branch emptied it is saved at once, with its pages (#155, #163)", async () => {
  const {h, windowId} = await closeWholeWindow();
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await h.idle();
  const selected = h.firefox.windowTabs(windowOf(h, "work")).find(item => item.active);
  assert.equal(selected.url, "about:blank", "Firefox has not started loading the selected tab's page yet");
  assert.deepEqual(saved(h, "work"), expected(bigTree()), "the selected tab is saved with the page it had");
  h.firefox.finishLoading();
  await h.idle();
  await runTimers(h);
  assert.deepEqual(saved(h, "work"), expected(bigTree()));
  await h.firefox.browser.windows.remove(windowOf(h, "work"));
  assert.deepEqual(saved(h, "work"), expected(bigTree()), "closing the reopened window keeps its tabs");
});

test("a reopened window with a tab that really is about:blank is saved at once (#155, #163)", async () => {
  const tabs = [tab("r", null, {active: true}), tab("blank", "r", {url: "about:blank", active: false})];
  const {h, windowId} = await closeWholeWindow({tabs, reopenedPagesLoad: false});
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await h.idle();
  assert.deepEqual(saved(h, "work"), expected(tabs));
});

test("tabs that a reopened window has not listed yet stay saved in their places, and tabs closed there do not (#163)", async () => {
  const {h, windowId} = await closeWholeWindow();
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  const reopened = windowOf(h, "work");
  const [root, ...rest] = h.firefox.windowTabs(reopened);
  for (const {id} of rest) h.firefox.tabs.delete(id);
  await h.idle();
  assert.deepEqual(saved(h, "work"), expected(bigTree()), "only the root is back");
  for (const item of rest) h.firefox.tabs.set(item.id, item);
  await runTimers(h, 300);
  assert.deepEqual(saved(h, "work"), expected(bigTree()));
  const leaf = (await liveTree(h, reopened)).find(node => node.id === "t11");
  await h.firefox.browser.tabs.remove(leaf.tabId);
  await h.idle();
  await runTimers(h, 300);
  assert.deepEqual(saved(h, "work"), expected(bigTree().filter(node => node.id !== "t11")));
  assert.equal(h.firefox.windowTabs(reopened)[0].id, root.id);
});

test("a reopened window whose page is not known is saved again when the page and its title arrive (#208)", async () => {
  const {h, windowId} = await closeWholeWindow();
  delete h.firefox.storage["emptiedContexts.v1"];
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await h.idle();
  const {id} = h.firefox.windowTabs(windowOf(h, "work")).find(item => item.active);
  const of = () => savedPages(h)[6];
  await update(h, id, {url: "https://example.com/t6", title: "example.com/t6", status: "loading"});
  await runTimers(h, 300);
  assert.equal(of().url, "https://example.com/t6");
  await update(h, id, {title: "Page six"});
  await runTimers(h, 300);
  assert.deepEqual(of(), {url: "https://example.com/t6", title: "Page six"});
  await update(h, id, {title: "example.com/t6"});
  await runTimers(h, 300);
  assert.deepEqual(of(), {url: "https://example.com/t6", title: "Page six"}, "an address does not replace a title");
});

test("many changes in a reopened window are saved in few writes (#163)", async () => {
  const {h, windowId} = await closeWholeWindow();
  let writes = 0;
  h.firefox.fault.storageSet = values => {
    if ("contexts.v1" in values) writes++;
    return false;
  };
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await h.idle();
  assert.equal(writes, 1);
  for (let round = 0; round < 5; round++) {
    for (const {id} of h.firefox.windowTabs(windowOf(h, "work"))) await update(h, id, {title: `Round ${round}`});
  }
  assert.equal(writes, 1, "changes right after a save wait");
  await runTimers(h, 300);
  assert.equal(writes, 2);
  await runTimers(h);
  assert.equal(writes, 2, "nothing changed since");
});

test("a named window that Undo close branch brings back after Close branch emptied it is saved again (#155)", async () => {
  const {h} = await closeWholeWindow();
  const reply = await h.request("branch.undo");
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(saved(h, "work"), expected(bigTree()));
});

test("a context that Close branch emptied stays empty while its window does not come back (#155)", async () => {
  const {h} = await closeWholeWindow();
  const other = h.firefox.openWindow([{url: "https://example.com/other"}]);
  const created = await h.firefox.browser.tabs.create({windowId: other.windowId, url: "https://example.com/new"});
  h.firefox.events.tabs.onCreated.fire(created);
  h.firefox.events.sessions.onChanged.fire();
  await h.idle();
  await runTimers(h, 500);
  assert.deepEqual(h.firefox.storage["contexts.v1"].work.tabs, []);
  assert.deepEqual(h.timers, []);
});

test("reopening the window of a context deleted after Close branch emptied it does not bring the context back (#155)", async () => {
  const {h, windowId} = await closeWholeWindow();
  assert.equal((await h.request("context.delete", {contextId: "work", expectedTabs: 0})).ok, true);
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  h.firefox.finishLoading();
  await h.idle();
  assert.deepEqual(h.firefox.storage["contexts.v1"], {});
});

test("a named window reopened after closing normally keeps the tabs it closed with (#155, #161)", async () => {
  const tabs = [tab("r", null, {active: true}), tab("c", "r")];
  const contexts = {work: {id: "work", name: "Work", tabs}};
  const firefox = createFirefox({contexts, live: ["work"], clock: createClock(Date.UTC(2026, 2, 1))});
  const timers = [];
  const h = {firefox, timers, ...loadBackground(firefox, {globals: {setTimeout: timerList(firefox, timers)}})};
  h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const windowId = windowOf(h, "work");
  const extra = await h.request("tab.open", {windowId, url: "https://example.com/extra"});
  assert.equal(extra.ok, true, extra.error);
  await runTimers(h, 500);
  const latest = [...tabs.map(node => node.url), "https://example.com/extra"];
  assert.deepEqual(savedUrls(h), latest);
  await h.firefox.browser.tabs.remove(h.firefox.windowTabs(windowId).map(item => item.id));
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await h.idle();
  await runTimers(h, 500);
  await runTimers(h);
  assert.deepEqual(savedUrls(h), latest);
});

// #160: every surface closes a whole named window with the same result, whether or not it sends the context.
for (const [surface, params] of [
  ["the sidebar's Close branch", {tabIds: ["r"], includeFoldedBranches: true, includeDescendants: true}],
  ["the palette's close command on a folded parent", {tabIds: ["r"], includeFoldedBranches: true}],
  ["the palette's tab results", {tabIds: ["r"], includeDescendants: true, contextId: "work"}],
]) {
  test(`closing every tab of a named window from ${surface} empties its context, and undo saves them again (#160)`, async () => {
    const tabs = [tab("r", null, {active: true, folded: true}), tab("c", "r")];
    const h = setup({contexts: {work: {id: "work", name: "Work", note: "Keep", tabs}}, live: ["work"]});
    h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
    const reply = await h.request("tab.close", {windowId: windowOf(h, "work"), ...params});
    assert.equal(reply.ok, true, reply.error);
    assert.deepEqual(saved(h, "work"), []);
    const {name, note} = h.firefox.storage["contexts.v1"].work;
    assert.deepEqual({name, note}, {name: "Work", note: "Keep"});
    const undone = await h.request("branch.undo");
    assert.equal(undone.ok, true, undone.error);
    assert.deepEqual(saved(h, "work"), expected(tabs));
  });
}

// A close that Undo close branch does not cover keeps the saved tabs, which can hold more than the window had.
for (const [close, closedBefore, tabIds, extra] of [
  ["the last tab of a window", ["b", "c", "d"], ["a"]],
  ["the last tab of a window from the palette's tab results", ["b", "c", "d"], ["a"], {contextId: "work"}],
  ["a selection without a branch", [], ["a", "b", "c", "d"]],
]) {
  test(`closing ${close} keeps the context's saved tabs (#160, #212)`, async () => {
    const tabs = [tab("a", null, {active: true}), tab("b", "a"), tab("c"), tab("d")];
    const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
    h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
    const windowId = windowOf(h, "work");
    const nativeIds = (await liveTree(h, windowId)).filter(node => closedBefore.includes(node.id)).map(n => n.tabId);
    await h.firefox.browser.tabs.remove(nativeIds);
    const reply = await h.request("tab.close", {
      windowId,
      tabIds,
      includeFoldedBranches: true,
      includeDescendants: false,
      ...extra,
    });
    assert.deepEqual(structuredClone(reply.result), {closed: tabIds.length});
    assert.equal(h.firefox.windows.has(windowId), false);
    assert.deepEqual(saved(h, "work"), expected(tabs));
    assert.equal(h.firefox.storage["branchUndo.v1"], undefined);
  });
}

test("a branch close keeps the saved tabs when the rest of its window is closed during a leave prompt (#160)", async () => {
  const tabs = [tab("r", null, {active: true}), tab("c", "r"), tab("other")];
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
  h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const windowId = windowOf(h, "work");
  const remove = h.firefox.browser.tabs.remove;
  h.firefox.browser.tabs.remove = () => remove(h.firefox.windowTabs(windowId).map(item => item.id));
  await h.request("tab.close", {windowId, tabIds: ["r"], includeDescendants: true});
  assert.equal(h.firefox.windows.has(windowId), false);
  assert.deepEqual(saved(h, "work"), expected(tabs));
});

test("closing some tabs of a named window, or all tabs of an unnamed one, empties no context (#160)", async () => {
  const tabs = [tab("r", null, {active: true}), tab("c", "r")];
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
  const other = h.firefox.openWindow([{url: "https://example.com/other"}]);
  await h.request("tab.close", {windowId: windowOf(h, "work"), tabIds: ["c"]});
  const [{id}] = await liveTree(h, other.windowId);
  await h.request("tab.close", {windowId: other.windowId, tabIds: [id]});
  assert.equal(h.firefox.windows.has(other.windowId), false);
  assert.deepEqual(saved(h, "work"), expected(tabs));
});

for (const named of [true, false]) {
  test(`undo brings back every tab closed with a branch when the window closed (${named ? "named" : "unnamed"}, #160)`, async () => {
    const tabs = [tab("r", null, {active: true, folded: true}), tab("c", "r"), tab("alone")];
    const h = setup(named ? {contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]} : {});
    h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
    const windowId = named
      ? windowOf(h, "work")
      : h.firefox.openWindow(tabs.map(({id, parentId, folded, url}) => ({url, metadata: {id, parentId, folded}})))
          .windowId;
    await h.request("tab.close", {windowId, tabIds: ["r", "alone"], includeFoldedBranches: true});
    assert.equal(h.firefox.windows.has(windowId), false);
    const reply = await h.request("branch.undo");
    assert.equal(reply.ok, true, reply.error);
    assert.deepEqual(links(await liveTree(h, reply.result.windowId)), links(tabs));
    if (named) assert.deepEqual(saved(h, "work"), expected(tabs));
  });
}

// #162: an empty context opens as a window with a blank tab.
const openEmpty = async () => {
  const firefox = createFirefox({
    contexts: {work: {id: "work", name: "Work", tabs: []}},
    clock: createClock(Date.UTC(2026, 2, 1)),
  });
  const timers = [];
  const h = {firefox, timers, ...loadBackground(firefox, {globals: {setTimeout: timerList(firefox, timers)}})};
  h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const reply = await h.request("context.open", {contextId: "work"});
  assert.equal(reply.ok, true, reply.error);
  const {windowId} = reply.result;
  const [blank] = h.firefox.windowTabs(windowId);
  h.firefox.events.tabs.onCreated.fire(structuredClone(blank));
  await h.idle();
  return {h, windowId, blank};
};

test("opening an empty context opens a window with a blank tab, and opening it again focuses that window (#162)", async () => {
  const {h, windowId} = await openEmpty();
  assert.equal(windowOf(h, "work"), windowId);
  assert.equal(h.firefox.windows.get(windowId).focused, true);
  assert.deepEqual(
    h.firefox.windowTabs(windowId).map(item => item.url),
    ["about:blank"],
  );
  const again = await h.request("context.open", {contextId: "work"});
  assert.equal(again.result.windowId, windowId);
  assert.equal(h.firefox.windows.size, 2);
});

test("switching to an empty context parks the current one (#162)", async () => {
  const tabs = [tab("r", null, {active: true})];
  const h = setup({
    contexts: {now: {id: "now", name: "Now", tabs}, work: {id: "work", name: "Work", tabs: []}},
    live: ["now"],
  });
  const reply = await h.request("context.switch", {windowId: windowOf(h, "now"), contextId: "work"});
  assert.equal(reply.ok, true, reply.error);
  assert.equal(windowOf(h, "now"), undefined);
  assert.equal(windowOf(h, "work"), reply.result.windowId);
  assert.deepEqual(saved(h, "now"), expected(tabs));
});

test("the first page of an opened empty context is saved at once, and again when its title arrives (#162)", async () => {
  const {h, windowId, blank} = await openEmpty();
  assert.deepEqual(saved(h, "work"), []);
  const url = "https://example.com/first";
  await update(h, blank.id, {url, title: "example.com/first", status: "loading"});
  assert.deepEqual(savedPages(h), [{url, title: "example.com/first"}]);
  await update(h, blank.id, {title: "First"});
  await runTimers(h, 300);
  assert.deepEqual(savedPages(h), [{url, title: "First"}]);
  await h.firefox.browser.windows.remove(windowId);
  assert.deepEqual(savedPages(h), [{url, title: "First"}]);
});

test("the wait ends for a page that never finishes loading, which stays saved (#162)", async () => {
  const {h, windowId, blank} = await openEmpty();
  const page = {url: "https://example.com/board", title: "Board"};
  await update(h, blank.id, {...page, status: "loading"});
  assert.deepEqual(savedPages(h), [page]);
  await runTimers(h);
  assert.equal(h.run("returningWindows.size"), 0);
  // Auto-save takes over, and looks at a new window twice.
  await runTimers(h, 500);
  await runTimers(h);
  await runTimers(h, 500);
  assert.deepEqual(h.timers, []);
  await h.request("tab.open", {windowId, url: "https://example.com/later"});
  await update(h, blank.id, {title: "Changed later"});
  assert.deepEqual(savedPages(h), [page], "a window that no longer waits is not saved at once");
});

test("a blank tab of an empty context that gets a name or note is saved (#162)", async () => {
  for (const [method, values, field] of [
    ["tab.name.set", {name: "Keep"}, "label"],
    ["tab.note.set", {note: "Keep"}, "note"],
  ]) {
    const {h, windowId} = await openEmpty();
    const [{id}] = await liveTree(h, windowId);
    assert.equal((await h.request(method, {windowId, tabId: id, ...values})).ok, true);
    await h.idle();
    assert.equal(h.firefox.storage["contexts.v1"].work.tabs[0]?.[field], "Keep");
  }
});

test("tabs opened beside the unused blank tab of an empty context are saved without it (#162)", async () => {
  const {h, windowId, blank} = await openEmpty();
  const opened = async url => {
    const created = await h.firefox.browser.tabs.create({windowId, url, title: url});
    h.firefox.events.tabs.onCreated.fire(created);
    await h.idle();
    return created;
  };
  const newTab = await opened("about:newtab");
  assert.deepEqual(
    savedPages(h).map(({url}) => url),
    ["about:newtab"],
    "a tab the user opened is saved",
  );
  await runTimers(h);
  await update(h, newTab.id, {url: "https://example.com/late", title: "Late"});
  assert.deepEqual(savedPages(h), [{url: "https://example.com/late", title: "Late"}], "however late its page loads");
  await opened("https://example.com/beside");
  await runTimers(h, 300);
  await runTimers(h);
  assert.deepEqual(
    savedPages(h).map(({url}) => url),
    ["https://example.com/late", "https://example.com/beside"],
  );
  assert.equal(h.firefox.tabs.has(blank.id), true);
  const reply = await h.request("context.park", {windowId});
  assert.equal(reply.result.tabs, 2);
  assert.equal(savedPages(h).length, 2, "parking does not save the blank tab either");
});

const fakeOpen = async (h, windowId, url) => {
  const created = await h.firefox.browser.tabs.create({windowId, url, title: url});
  h.firefox.events.tabs.onCreated.fire(created);
  await h.idle();
  return created;
};
const savedUrls = h => savedPages(h).map(({url}) => url);

for (const dragged of [false, true]) {
  test(`a page in a context's blank window does not replace the tabs saved from its other window${dragged ? ", nor does a tab dragged there" : ""} (#163)`, async () => {
    const {h, windowId: closedId} = await closeWholeWindow({reopenedPagesLoad: false});
    const {windowId: blankWindow} = (await h.request("context.open", {contextId: "work"})).result;
    h.firefox.events.tabs.onCreated.fire(h.firefox.windowTabs(blankWindow)[0]);
    await h.idle();
    await h.firefox.browser.sessions.restore(`closed-window-${closedId}`);
    await h.idle();
    assert.deepEqual(saved(h, "work"), expected(bigTree()));
    await runTimers(h);
    if (dragged) {
      const reopened = [...h.firefox.windows.values()].findLast(win => win.contextId === "work").id;
      const leaf = (await liveTree(h, reopened)).find(node => node.id === "t11");
      await h.firefox.browser.tabs.move(leaf.tabId, {windowId: blankWindow, index: -1});
    }
    await fakeOpen(h, blankWindow, "https://example.com/first");
    await runTimers(h, 300);
    await runTimers(h);
    const urls = savedUrls(h);
    for (const {url} of bigTree()) assert.ok(urls.includes(url), `${url} stays saved`);
    assert.ok(urls.includes("https://example.com/first"), "the page joins them (#161)");
    assert.equal(urls.length, bigTree().length + 1);
    assert.equal(saved(h, "work").filter(node => node.active).length, 1);
  });
}

const FIRST = "https://example.com/first";
const branchNodes = (h, ids) =>
  h.firefox.storage["contexts.v1"].work.tabs
    .filter(node => ids.includes(node.id))
    .map(({id, parentId, url, title, label, note, pinned, cookieStoreId}) => {
      return {id, parentId, url, title, label, note, pinned, cookieStoreId};
    });

for (const pageWindow of ["open", "closed"]) {
  test(`tabs that Reopen Closed Window brings back join a page saved in the context since (page's window ${pageWindow}, #163)`, async () => {
    const tabs = [
      tab("pin", null, {
        active: true,
        pinned: true,
        label: "Named",
        title: "Named",
        pageTitle: "Pin",
        note: "Pin note",
      }),
      tab("a", "pin", {cookieStoreId: "firefox-container-1"}),
      tab("b", "a", {label: "Bee", title: "Bee", pageTitle: "b"}),
      tab("c", "pin", {note: "C note"}),
    ];
    const ids = tabs.map(node => node.id);
    const {h, windowId: closedId} = await closeWholeWindow({tabs, reopenedPagesLoad: false});
    const before = structuredClone(h.firefox.storage["emptiedContexts.v1"][0].tabs);
    const {windowId: pageWindowId} = (await h.request("context.open", {contextId: "work"})).result;
    const [blank] = h.firefox.windowTabs(pageWindowId);
    h.firefox.events.tabs.onCreated.fire(blank);
    await h.idle();
    await update(h, blank.id, {url: FIRST, title: "First"});
    await runTimers(h);
    assert.deepEqual(savedUrls(h), [FIRST]);
    if (pageWindow === "closed") await h.firefox.browser.windows.remove(pageWindowId);

    await h.firefox.browser.sessions.restore(`closed-window-${closedId}`);
    await h.idle();
    const check = () => {
      const stored = branchNodes(h, ids);
      assert.deepEqual(
        stored,
        structuredClone(before).map(({id, parentId, url, title, label, note, pinned, cookieStoreId}) => {
          return {id, parentId, url, title, label, note, pinned, cookieStoreId};
        }),
      );
      assert.deepEqual(savedUrls(h).sort(), [...tabs.map(node => node.url), FIRST].sort());
      assert.equal(h.firefox.storage["contexts.v1"].work.tabs.filter(node => node.active).length, 1);
    };
    check();
    assert.equal((await h.request("branch.undo")).code, "noClosedBranch");

    // A page that changes its title is saved again while the window waits, and a tab the user closes is not kept.
    const reopened = [...h.firefox.windows.values()].findLast(win => win.contextId === "work").id;
    const live = await liveTree(h, reopened);
    await update(h, live.find(node => node.id === "c").tabId, {title: "Better title"});
    await runTimers(h, 300);
    assert.equal(branchNodes(h, ["c"])[0].title, "Better title");
    await h.firefox.browser.tabs.remove(live.find(node => node.id === "b").tabId);
    await h.idle();
    await runTimers(h, 300);
    assert.deepEqual(branchNodes(h, ["b"]), []);
    await runTimers(h);
    const kept = savedUrls(h);
    assert.equal(kept.length, 4);

    // Closing the window and reopening it once more adds nothing.
    await h.firefox.browser.tabs.remove(h.firefox.windowTabs(reopened).map(item => item.id));
    await h.firefox.browser.sessions.restore(`closed-window-${reopened}`);
    await h.idle();
    await runTimers(h, 300);
    assert.deepEqual(savedUrls(h), kept);
  });
}

test("a tab group that comes back with its window joins a page saved in the context since (#163)", async () => {
  const {h, windowId: closedId, before} = await closeGroupedWindow();
  const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
  await fakeOpen(h, windowId, FIRST);
  await runTimers(h);
  await h.firefox.browser.sessions.restore(`closed-window-${closedId}`);
  await h.idle();
  const stored = groupedTabs(h);
  assert.deepEqual({...stored, tabs: stored.tabs.filter(name => name !== "first")}, before);
  await runTimers(h, 300);
  await runTimers(h);
  assert.equal(h.firefox.storage["contexts.v1"].work.tabs.length, 4);
  assert.deepEqual(groupedTabs(h).groups, before.groups);
});

test("a page the user closed does not stay saved when only the blank tab is left, and the next one is saved (#162)", async () => {
  for (const url of ["https://example.com/closed", "about:newtab"]) {
    const {h, windowId, blank} = await openEmpty();
    const page = await fakeOpen(h, windowId, url);
    assert.deepEqual(savedUrls(h), [url]);
    await h.firefox.browser.tabs.remove(page.id);
    await h.idle();
    await runTimers(h, 300);
    assert.deepEqual(savedUrls(h), []);
    await runTimers(h);
    await update(h, blank.id, {url: "https://example.com/next", title: "Next"});
    await runTimers(h, 300);
    assert.deepEqual(savedUrls(h), ["https://example.com/next"], "however late");
  }
});

test("tabs remembered from an earlier close do not come back with a window reopened later (#163)", async () => {
  const {h} = await closeWholeWindow({reopenedPagesLoad: false});
  const {windowId} = (await h.request("branch.undo")).result;
  h.firefox.clock.advance(60000);
  const leaf = (await liveTree(h, windowId)).find(node => node.id === "t11");
  await h.request("tab.close", {windowId, tabIds: ["t11"]});
  assert.equal(h.firefox.tabs.has(leaf.tabId), false);
  // Parks as Firefox does, which lists the closed window.
  const remove = h.firefox.browser.windows.remove;
  h.firefox.browser.windows.remove = id => h.firefox.browser.tabs.remove(h.firefox.windowTabs(id).map(item => item.id));
  assert.equal((await h.request("context.park", {windowId})).ok, true);
  h.firefox.browser.windows.remove = remove;
  h.firefox.clock.advance(1000);
  const tabIds = saved(h, "work").map(node => node.id);
  assert.equal(tabIds.includes("t11"), false);
  await h.request("tab.close", {contextId: "work", windowId: null, tabIds});
  assert.deepEqual(saved(h, "work"), []);
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await h.idle();
  await runTimers(h, 300);
  assert.deepEqual(
    saved(h, "work").map(node => node.id),
    tabIds,
  );
});

test("a tab that undo close branch brought back stays where the user moves it (#160)", async () => {
  for (const reopenFirst of [false, true]) {
    const {h} = await closeWholeWindow({reopenedPagesLoad: false});
    if (reopenFirst) await h.request("context.open", {contextId: "work"});
    const {windowId} = (await h.request("branch.undo")).result;
    await h.idle();
    await h.request("tab.place", {windowId, tabId: "t11", targetId: "root", position: "before"});
    const order = (await liveTree(h, windowId)).map(node => node.id);
    assert.equal(order[0], "t11");
    await fakeOpen(h, windowId, "https://example.com/other");
    h.firefox.events.sessions.onChanged.fire();
    await h.idle();
    assert.deepEqual(
      (await liveTree(h, windowId)).map(node => node.id).filter(id => order.includes(id)),
      order,
    );
  }
});

test("a reopened page that fails to load keeps its own title in every way of saving (#218, #163)", async () => {
  const {h, windowId} = await closeWholeWindow();
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await h.idle();
  const reopened = windowOf(h, "work");
  const {id} = h.firefox.windowTabs(reopened).find(item => item.active);
  await update(h, id, {url: "https://example.com/t6", title: "example.com/t6", status: "loading"});
  await update(h, id, {title: "Problem z wczytaniem strony", status: "complete"});
  await update(h, id, {favIconUrl: "chrome://global/skin/icons/info.svg"});
  await runTimers(h, 300);
  const page = {url: "https://example.com/t6", title: "t6"};
  assert.deepEqual(savedPages(h)[6], page);
  await h.request("tab.close", {windowId: reopened, tabIds: ["root"], includeDescendants: true});
  assert.equal((await h.request("branch.undo")).ok, true);
  assert.deepEqual(savedPages(h)[6], page);
});

test("a reopened window can be parked before its page loads, and an unused blank tab parks without a wait (#270, #162)", async () => {
  const {h, windowId} = await closeWholeWindow();
  await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
  await h.idle();
  assert.equal(h.firefox.windowTabs(windowOf(h, "work")).find(item => item.active).url, "about:blank");
  const reply = await h.request("context.park", {windowId: windowOf(h, "work")});
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(saved(h, "work"), expected(bigTree()));
  assert.deepEqual(
    savedPages(h).map(({title}) => title),
    bigTree().map(({title}) => title),
  );
});

test("a blank tab of an empty context that waits for a typed address is not parked away (#270, #162)", async () => {
  const firefox = createFirefox({contexts: {work: {id: "work", name: "Work", tabs: []}}});
  const h = {firefox, ...loadBackground(firefox, {globals: {setTimeout: run => setTimeout(run)}})};
  firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
  Object.assign(firefox.tabs.get(firefox.windowTabs(windowId)[0].id), {status: "loading"});
  const reply = await h.request("context.park", {windowId});
  assert.equal(reply.code, "tabsNotLoaded");
  assert.equal(firefox.windows.has(windowId), true);
});

test("early saves, undo and Reopen Closed Window keep each tab's container, also when one was deleted (#163)", async () => {
  const firefox = createFirefox({
    contexts: {work: {id: "work", name: "Work", tabs: []}},
    clock: createClock(Date.UTC(2026, 2, 1)),
    enforceContainers: true,
  });
  const timers = [];
  const h = {firefox, timers, ...loadBackground(firefox, {globals: {setTimeout: timerList(firefox, timers)}})};
  firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const identities = firefox.browser.contextualIdentities;
  const {cookieStoreId: personal} = await identities.create({name: "Personal"});
  const {cookieStoreId: work} = await identities.create({name: "Work"});
  const stores = () => firefox.storage["contexts.v1"].work.tabs.map(node => node.cookieStoreId);
  const liveStores = windowId => firefox.windowTabs(windowId).map(item => item.cookieStoreId);
  const saves = [];
  firefox.fault.storageSet = values => {
    const tabs = values["contexts.v1"]?.work.tabs;
    if (tabs?.length) saves.push([...tabs].map(node => node.cookieStoreId));
    return false;
  };
  const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
  const [blank] = firefox.windowTabs(windowId);
  const {id: root} = (await h.request("tab.open", {windowId, url: "https://example.com/a", containerId: personal}))
    .result;
  await h.request("tab.open", {windowId, url: "https://example.com/b", containerId: work, parentId: root});
  firefox.events.tabs.onCreated.fire(firefox.windowTabs(windowId)[1]);
  await h.idle();
  await runTimers(h, 300);
  const both = [personal, work];
  assert.deepEqual(stores(), both);
  await firefox.browser.tabs.remove(blank.id);
  await h.idle();

  // A tab reopened in another container is the same tab at the same address, and is saved again.
  await h.request("tab.reopen-in-container", {windowId, tabIds: [root], containerId: work});
  firefox.events.tabs.onCreated.fire(firefox.windowTabs(windowId)[0]);
  await h.idle();
  await runTimers(h, 300);
  assert.deepEqual(stores(), [work, work]);
  await h.request("tab.reopen-in-container", {windowId, tabIds: [root], containerId: personal});
  await runTimers(h, 300);
  await h.request("context.save", {windowId});
  assert.deepEqual(stores(), both);
  saves.length = 0;

  const close = async id => {
    const reply = await h.request("tab.close", {windowId: id, tabIds: [root], includeDescendants: true});
    assert.equal(reply.ok, true, reply.error);
    assert.deepEqual(stores(), []);
  };
  let current = windowId;
  for (const back of ["new window", "reopened empty window", "Reopen Closed Window"]) {
    await close(current);
    if (back === "Reopen Closed Window") {
      await firefox.browser.sessions.restore(`closed-window-${current}`);
      await h.idle();
    } else {
      if (back === "reopened empty window") await h.request("context.open", {contextId: "work"});
      assert.equal((await h.request("branch.undo")).ok, true, back);
    }
    await runTimers(h, 300);
    await runTimers(h);
    current = windowOf(h, "work");
    assert.deepEqual(liveStores(current), both, back);
    assert.deepEqual(stores(), both, back);
  }
  assert.ok(saves.length >= 3);
  for (const save of saves) assert.deepEqual(save, both);

  // Without its container, a tab opens in none and the window says so. The other one keeps its own.
  await close(current);
  firefox.identities.splice(
    firefox.identities.findIndex(item => item.cookieStoreId === work),
    1,
  );
  assert.equal((await h.request("branch.undo")).ok, true);
  current = windowOf(h, "work");
  assert.deepEqual(liveStores(current), [personal, "firefox-default"]);
  assert.deepEqual((await h.request("container.lost", {windowId: current})).result, {tabs: 1});
  assert.deepEqual(
    savedPages(h).map(({url}) => url),
    ["https://example.com/a", "https://example.com/b"],
  );
  assert.equal(stores()[0], personal);
});

test("closing a group that fills the window keeps the context's saved tabs, also those that were not open (#160)", async () => {
  const tabs = [tab("a", null, {active: true}), tab("b", "a"), tab("c"), tab("d")];
  const savedAt = "2026-02-28T00:00:00.000Z";
  for (const nested of [false, true]) {
    const h = setup({contexts: {work: {id: "work", name: "Work", savedAt, tabs}}, live: ["work"]});
    h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
    const windowId = windowOf(h, "work");
    const open = nested ? ["a", "b"] : ["a"];
    const closing = (await liveTree(h, windowId)).filter(node => !open.includes(node.id)).map(node => node.tabId);
    await h.firefox.browser.tabs.remove(closing);
    const {result: group} = await h.request("group.create", {windowId, tabIds: open, title: "Trip"});
    assert.equal((await h.request("group.close", {windowId, groupId: group.id})).ok, true);
    assert.equal(h.firefox.windows.has(windowId), false);
    assert.deepEqual(saved(h, "work"), expected(tabs));
    const undone = await h.request("branch.undo");
    assert.equal(undone.ok, true, undone.error);
    const [{title}] = (await h.request("group.list", {windowId: undone.result.windowId})).result;
    assert.equal(title, "Trip");
    assert.deepEqual(saved(h, "work"), expected(tabs));
  }
});

// #213: the saved tabs that weren't open when Close branch emptied the context are saved again when the branch comes back.
// pin (pinned)
// a
// ├─ gone (closed before)
// │  └─ b
// └─ c (closed before, in a container and in the group "Trip")
// last (closed before)
const SAVED_AT = "2026-02-28T00:00:00.000Z";
const partlyOpen = async ({closeBefore = ["gone", "c", "last"]} = {}) => {
  const tabs = [
    tab("pin", null, {pinned: true}),
    tab("a", "pin", {active: true, note: "A note"}),
    tab("gone", "a", {label: "Named", title: "Named", pageTitle: "gone", note: "Gone note", folded: true}),
    tab("b", "gone"),
    tab("c", "a", {cookieStoreId: "firefox-container-1", groupId: 7}),
    tab("last"),
  ];
  const groups = [{id: 7, title: "Trip", color: "red", collapsed: true, note: "Book"}];
  const firefox = createFirefox({
    contexts: {work: {id: "work", name: "Work", note: "Keep", savedAt: SAVED_AT, tabs, groups}},
    live: ["work"],
    clock: createClock(Date.UTC(2026, 2, 1)),
  });
  const timers = [];
  const globals = {setTimeout: timerList(firefox, timers)};
  const h = {firefox, timers, ...loadBackground(firefox, {globals})};
  // Pages load with their titles.
  const {create} = firefox.browser.tabs;
  firefox.browser.tabs.create = options => create({title: options.url?.split("/").at(-1), ...options});
  const other = firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const windowId = windowOf(h, "work");
  const nodes = new Map((await liveTree(h, windowId)).map(node => [node.id, node]));
  await firefox.browser.tabs.remove(closeBefore.map(id => nodes.get(id).tabId));
  await h.idle();
  const before = structuredClone(firefox.storage["contexts.v1"].work);
  const close = async (id = windowOf(h, "work")) => {
    const reply = await h.request("tab.close", {windowId: id, tabIds: ["pin"], includeDescendants: true});
    assert.equal(reply.ok, true, reply.error);
    assert.equal(firefox.windows.has(id), false);
    assert.deepEqual(firefox.storage["contexts.v1"].work.tabs, []);
    return id;
  };
  const back = {
    "Undo close branch": async () => {
      const reply = await h.request("branch.undo");
      assert.equal(reply.ok, true, reply.error);
    },
    "Reopen Closed Window": closedId => firefox.browser.sessions.restore(`closed-window-${closedId}`),
  };
  return {h, windowId, otherId: other.windowId, before, close, back};
};
const record = h => h.firefox.storage["contexts.v1"].work;
const fields = ({tabs, groups, note}) => ({
  note,
  groups: groups?.map(({title, color, note: groupNote}) => ({title, color, note: groupNote})),
  tabs: tabs.map(node => ({
    id: node.id,
    parentId: node.parentId,
    url: node.url,
    title: node.title,
    label: node.label ?? null,
    note: node.note,
    pinned: node.pinned,
    folded: node.folded,
    active: node.active === true,
    cookieStoreId: node.cookieStoreId,
    group: groups?.find(({id}) => id === node.groupId)?.title,
  })),
});
const without = (state, ...ids) => ({...state, tabs: state.tabs.filter(node => !ids.includes(node.id))});
const openUrls = h => [...h.firefox.tabs.values()].map(item => item.url.replace("https://example.com/", "")).sort();
const settleReturn = async h => {
  await h.idle();
  h.firefox.finishLoading();
  await h.idle();
  await runTimers(h, 300);
  await runTimers(h);
};
const WAYS_BACK = ["Undo close branch", "Reopen Closed Window"];

for (const way of WAYS_BACK) {
  test(`${way} saves the tabs that weren't open again, round after round, and doesn't open them (#213)`, async () => {
    const {h, before, close, back} = await partlyOpen();
    assert.equal(record(h).tabs.length, 6);
    for (let round = 0; round < 3; round++) {
      const closedId = await close();
      await back[way](closedId);
      await h.idle();
      assert.deepEqual(fields(record(h)), fields(before), `right away, round ${round}`);
      await settleReturn(h);
      assert.deepEqual(fields(record(h)), fields(before), `round ${round}`);
      assert.deepEqual(openUrls(h), ["a", "b", "elsewhere", "pin"]);
      assert.deepEqual(h.firefox.storage["emptiedContexts.v1"], []);
      assert.equal((await h.request("branch.undo")).code, "noClosedBranch");
    }
  });

  test(`${way} saves the tabs that weren't open next to a page saved since (#213)`, async () => {
    for (const pageOpen of [true, false]) {
      const {h, before, close, back} = await partlyOpen();
      const closedId = await close();
      const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
      await fakeOpen(h, windowId, FIRST);
      await runTimers(h);
      assert.deepEqual(savedUrls(h), [FIRST]);
      if (!pageOpen) await h.firefox.browser.windows.remove(windowId);
      await back[way](closedId);
      await settleReturn(h);
      const state = fields(record(h));
      const stripped = tabs => tabs.map(node => ({...node, active: null}));
      assert.deepEqual(stripped(state.tabs.filter(node => node.url !== FIRST)), stripped(fields(before).tabs));
      assert.equal(state.tabs.length, 7);
      assert.equal(state.tabs.filter(node => node.active).length, 1);
      assert.deepEqual(
        openUrls(h).filter(url => ["gone", "c", "last"].includes(url)),
        [],
      );
    }
  });

  test(`${way} saves the tabs that weren't open after the empty context was opened and parked, and after a restart (#213)`, async () => {
    const {h, before, close, back} = await partlyOpen();
    const closedId = await close();
    const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
    assert.equal((await h.request("context.park", {windowId})).ok, true);
    assert.deepEqual(record(h).tabs, []);
    const {firefox} = h;
    for (const events of [firefox.events.tabs, firefox.events.sessions, firefox.events.windows]) {
      for (const event of Object.values(events)) event.listeners = [];
    }
    const timers = [];
    const again = {firefox, timers, ...loadBackground(firefox, {globals: {setTimeout: timerList(firefox, timers)}})};
    if (way === "Undo close branch") assert.equal((await again.request("branch.undo")).ok, true);
    else await back[way](closedId);
    await settleReturn(again);
    assert.deepEqual(fields(record(again)), fields(before));
  });

  test(`${way} doesn't bring back tabs the user closed or removed since (#213)`, async () => {
    const {h, before, close, back} = await partlyOpen();
    const closedId = await close();
    // One comes back alone in another window and is closed there.
    const alone = await h.firefox.browser.tabs.create({
      windowId: windowOf(h, undefined),
      url: "https://example.com/last",
    });
    h.firefox.tabs.get(alone.id).metadata = {...before.tabs.at(-1)};
    await liveTree(h, windowOf(h, undefined));
    await h.firefox.browser.tabs.remove(alone.id);
    await h.idle();
    await back[way](closedId);
    await h.idle();
    assert.deepEqual(fields(record(h)), without(fields(before), "last"));
    // Then a saved tab is removed, and the branch is closed and comes back once more.
    await settleReturn(h);
    await h.request("context.park", {windowId: windowOf(h, "work")});
    assert.deepEqual(
      record(h).tabs.map(node => node.id),
      ["pin", "a", "b"],
    );
  });

  test(`a tab closed while the window that ${way} brought back waits stays closed, and the others stay saved (#213)`, async () => {
    const {h, before, close, back} = await partlyOpen();
    const closedId = await close();
    if (way === "Undo close branch") await h.request("context.open", {contextId: "work"});
    await back[way](closedId);
    await h.idle();
    const {tabId} = (await liveTree(h, windowOf(h, "work"))).find(node => node.id === "b");
    await h.firefox.browser.tabs.remove(tabId);
    await h.idle();
    await runTimers(h, 300);
    assert.deepEqual(fields(record(h)), without(fields(before), "b"));
    // Closing the branch right after another tab closed, before that is saved, does not bring that tab back either.
    const again = await close();
    await back[way](again);
    await settleReturn(h);
    assert.deepEqual(fields(record(h)), without(fields(before), "b"));
  });
}

test("a tab that wasn't open joins its group's open tabs, whose group has a new ID since the context was reopened (#213)", async () => {
  for (const way of WAYS_BACK) {
    const tabs = [tab("r", null, {active: true, groupId: 7}), tab("s", "r", {groupId: 7}), tab("t", "s", {groupId: 7})];
    const groups = [{id: 7, title: "Trip", color: "red", collapsed: false, note: "Book"}];
    const h = setup({contexts: {work: {id: "work", name: "Work", tabs, groups}}});
    h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
    const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
    const {tabId} = (await liveTree(h, windowId)).find(node => node.id === "t");
    await h.firefox.browser.tabs.remove(tabId);
    await h.idle();
    const before = groupedTabs(h);
    await h.request("tab.close", {windowId, tabIds: ["r"], includeDescendants: true});
    assert.deepEqual(record(h).tabs, []);
    if (way === "Undo close branch") await h.request("branch.undo");
    else await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
    await h.idle();
    assert.deepEqual(groupedTabs(h), before, way);
    assert.equal(new Set(record(h).tabs.map(node => node.groupId)).size, 1);
  }
});

test("a tree changed since the last save keeps its changes and gets the tabs that weren't open (#213)", async () => {
  const {h, windowId, close, back} = await partlyOpen();
  // b leaves its closed parent's branch. a goes under b, which its own saved children must not turn into a cycle.
  assert.equal((await h.request("tab.reparent", {windowId, tabId: "b", parentId: "pin"})).ok, true);
  assert.equal((await h.request("tab.reparent", {windowId, tabId: "a", parentId: "b"})).ok, true);
  await close();
  await back["Undo close branch"]();
  assert.deepEqual(
    new Map(record(h).tabs.map(node => [node.id, node.parentId])),
    new Map([
      ["pin", null],
      ["a", "b"],
      ["gone", "a"],
      ["b", "pin"],
      ["c", "a"],
      ["last", null],
    ]),
  );
});

test("a branch closed again and again in one context comes back with its own saved tabs each time (#213)", async () => {
  const {h, before, close, back} = await partlyOpen();
  const first = await close();
  const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
  const [blank] = h.firefox.windowTabs(windowId);
  h.firefox.events.tabs.onCreated.fire(blank);
  await h.idle();
  await update(h, blank.id, {url: FIRST, title: "First"});
  const {result: child} = await h.request("tab.open", {
    windowId,
    url: "https://example.com/child",
    parentId: record(h).tabs[0].id,
  });
  await runTimers(h, 300);
  await runTimers(h);
  await h.request("context.save", {windowId});
  await h.request("tab.close", {windowId, tabIds: [record(h).tabs[0].id], includeDescendants: true});
  assert.deepEqual(record(h).tabs, []);
  await back["Reopen Closed Window"](first);
  await settleReturn(h);
  assert.deepEqual(fields(record(h)), fields(before), "the first window brings its own tabs");
  await h.firefox.browser.windows.remove(windowOf(h, "work"));
  await back["Reopen Closed Window"](windowId);
  await settleReturn(h);
  assert.equal(record(h).tabs.length, 8);
  assert.ok(record(h).tabs.some(node => node.id === child.id));
});

test("records of windows that are still closed don't make a new tab read the contexts more often (#213)", async () => {
  const readsForNewTab = async records => {
    const {h, otherId, close} = await partlyOpen();
    await close();
    const [record] = h.firefox.storage["emptiedContexts.v1"];
    h.firefox.storage["emptiedContexts.v1"] = Array.from({length: records}, () => record);
    let reads = 0;
    const {local} = h.firefox.browser.storage;
    const {get} = local;
    local.get = key => {
      if ([key].flat().includes("contexts.v1")) reads++;
      return get(key);
    };
    await fakeOpen(h, otherId, "https://example.com/new");
    return reads;
  };
  const without = await readsForNewTab(0);
  assert.ok(without > 0);
  assert.equal(await readsForNewTab(10), without);
});

test("deleting an emptied context also deletes what was kept for its undo (#213)", async () => {
  const {h, close} = await partlyOpen();
  await close();
  assert.equal(h.firefox.storage["emptiedContexts.v1"].length, 1);
  assert.equal((await h.request("context.delete", {contextId: "work", expectedTabs: 0})).ok, true);
  assert.deepEqual(h.firefox.storage["emptiedContexts.v1"], []);
});

test("tabs moved out of a context's other window do not come back with its closed branch (#213)", async () => {
  const {h, close, back, otherId, before} = await partlyOpen({closeBefore: ["gone", "last"]});
  const windowId = windowOf(h, "work");
  // c is in a second window of the context, next to a page of its own.
  const second = h.firefox.openWindow([{url: "https://example.com/beside"}]);
  h.firefox.windows.get(second.windowId).contextId = "work";
  const {tabId} = (await liveTree(h, windowId)).find(node => node.id === "c");
  await h.firefox.browser.tabs.move(tabId, {windowId: second.windowId, index: -1});
  await h.idle();
  const closedId = await close(windowId);
  h.firefox.events.sessions.onChanged.fire();
  await h.idle();
  assert.deepEqual(savedUrls(h).sort(), ["https://example.com/beside", "https://example.com/c"]);
  const moved = await h.request("tab.move", {windowId: second.windowId, targetWindowId: otherId, tabIds: ["c"]});
  assert.equal(moved.ok, true, moved.error);
  await back["Reopen Closed Window"](closedId);
  await settleReturn(h);
  const ids = record(h).tabs.map(node => node.id);
  for (const {id} of before.tabs) assert.equal(ids.includes(id), id !== "c", id);
});

// A window of root > t1 > t2 with t1 and t2 in the group "Trip", emptied by closing it as one branch.
const closeGroupedWindow = async () => {
  const h = await openEmpty();
  const urls = ["root", "t1", "t2"].map(id => `https://example.com/${id}`);
  const ids = [];
  for (const url of urls) {
    const {result} = await h.h.request("tab.open", {windowId: h.windowId, url, parentId: ids.at(-1)});
    ids.push(result.id);
  }
  await runTimers(h.h);
  await h.h.request("group.create", {windowId: h.windowId, tabIds: ids.slice(1), title: "Trip", color: "red"});
  const [{id: groupId}] = (await h.h.request("group.list", {windowId: h.windowId})).result;
  await h.h.request("group.note.set", {windowId: h.windowId, groupId, note: "Book"});
  await h.h.firefox.browser.tabs.remove(h.blank.id);
  await h.h.request("context.save", {windowId: h.windowId});
  const before = groupedTabs(h.h);
  assert.deepEqual(before, {tabs: ["root", "t1:Trip", "t2:Trip<t1"], groups: [["Trip", "red", "Book"]]});
  const reply = await h.h.request("tab.close", {
    windowId: h.windowId,
    contextId: "work",
    tabIds: ids,
    includeDescendants: true,
  });
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(groupedTabs(h.h), {tabs: [], groups: []});
  return {...h, before};
};
const groupedTabs = (h, context = h.firefox.storage["contexts.v1"].work) => {
  const names = new Map((context.groups ?? []).map(({id, title}) => [id, title]));
  const page = ({url}) => url.replace("https://example.com/", "");
  const pages = new Map(context.tabs.map(node => [node.id, page(node)]));
  return {
    tabs: context.tabs.map(
      node =>
        page(node) +
        (node.groupId ? `:${names.get(node.groupId)}` : "") +
        (node.parentId ? `<${pages.get(node.parentId)}` : ""),
    ),
    groups: (context.groups ?? []).map(({title, color, note}) => [title, color, note]),
  };
};

for (const restorer of ["Context Tree", "Firefox"]) {
  test(`every save of a reopened window keeps its tab groups, which ${restorer} restores after its tabs (#163)`, async () => {
    const {h, windowId, before} = await closeGroupedWindow();
    if (restorer === "Firefox") delete h.firefox.storage["closedGroups.v1"];
    const saves = [];
    h.firefox.fault.storageSet = values => {
      if (values["contexts.v1"]) saves.push(groupedTabs(h, structuredClone(values["contexts.v1"].work)));
      return false;
    };
    await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
    await h.idle();
    assert.deepEqual(saves[0], before, "the first save");
    const reopened = windowOf(h, "work");
    const tree = await liveTree(h, reopened);
    assert.deepEqual(
      tree.map(node => node.url),
      ["root", "t1", "t2"].map(id => `https://example.com/${id}`),
      "the tabs stay where Firefox reopened them",
    );
    if (restorer === "Firefox") {
      assert.equal(tree[1].groupId, undefined, "Firefox has not restored the group yet");
      for (const node of tree.slice(1)) {
        const [group] = (await h.request("group.list", {windowId: reopened})).result;
        const id = await h.firefox.browser.tabs.group({
          tabIds: [node.tabId],
          ...(group ? {groupId: group.id} : {createProperties: {windowId: reopened}}),
        });
        await h.firefox.browser.tabGroups.update(id, {title: "Trip", color: "red", collapsed: false});
        await h.request("group.note.set", {windowId: reopened, groupId: id, note: "Book"});
        await runTimers(h, 300);
      }
    }
    await runTimers(h, 300);
    for (const save of saves) assert.deepEqual(save, before);
    assert.equal(h.firefox.storage["contexts.v1"].work.groups.length, 1);
    const [group] = (await h.request("group.list", {windowId: reopened})).result;
    assert.equal(h.firefox.storage["contexts.v1"].work.groups[0].id, group.id, "the saved group is the open one");

    await h.request("group.ungroup", {windowId: reopened, groupId: group.id});
    await runTimers(h, 300);
    assert.deepEqual(
      groupedTabs(h),
      {tabs: ["root", "t1<root", "t2<t1"], groups: []},
      "a group the user removes is gone",
    );
  });
}

test("undo close branch brings groups back into a new window and into the reopened empty context, and saves them (#160)", async () => {
  for (const reopenFirst of [false, true]) {
    const {h, before} = await closeGroupedWindow();
    if (reopenFirst) await h.request("context.open", {contextId: "work"});
    const reply = await h.request("branch.undo");
    assert.equal(reply.ok, true, reply.error);
    assert.deepEqual(groupedTabs(h), before);
    const [group] = (await h.request("group.list", {windowId: reply.result.windowId})).result;
    assert.deepEqual([group.title, group.color, group.note], ["Trip", "red", "Book"]);
    await runTimers(h, 300);
    await runTimers(h);
    assert.deepEqual(groupedTabs(h), before);
  }
});

test("parking or closing a reopened window while its page loads keeps the page (#163)", async () => {
  for (const leave of ["context.park", "tab.close"]) {
    const {h, windowId} = await closeWholeWindow();
    await h.firefox.browser.sessions.restore(`closed-window-${windowId}`);
    await h.idle();
    const reopened = windowOf(h, "work");
    const params = leave === "tab.close" ? {tabIds: ["root"], includeDescendants: true} : {};
    const reply = await h.request(leave, {windowId: reopened, ...params});
    assert.equal(reply.ok, true, reply.error);
    if (leave === "tab.close") assert.equal((await h.request("branch.undo")).ok, true);
    assert.deepEqual(saved(h, "work"), expected(bigTree()), leave);
  }
});

const reopenEmptied = async () => {
  const {h} = await closeWholeWindow();
  const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
  const loadPage = async () => {
    const [blank] = h.firefox.windowTabs(windowId);
    Object.assign(h.firefox.tabs.get(blank.id), {url: "https://example.com/first", title: "First"});
    h.firefox.events.tabs.onCreated.fire(h.firefox.windowTabs(windowId)[0]);
    await h.idle();
    assert.deepEqual(
      saved(h, "work").map(item => item.url),
      ["https://example.com/first"],
    );
  };
  return {h, windowId, loadPage};
};

test("undo close branch into its reopened empty context replaces the blank tab and saves the branch at once (#162)", async () => {
  const {h, windowId} = await reopenEmptied();
  const reply = await h.request("branch.undo");
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.windowId, windowId);
  assert.deepEqual(links(await liveTree(h, windowId)), links(bigTree()));
  assert.deepEqual(saved(h, "work"), expected(bigTree()));
  assert.equal(h.firefox.storage["branchUndo.v1"], undefined);
});

for (const open of [true, false]) {
  test(`undo close branch after a page loaded in its reopened context saves the page and the branch (window ${open ? "open" : "closed"}, #162)`, async () => {
    const {h, windowId, loadPage} = await reopenEmptied();
    await loadPage();
    if (!open) await h.firefox.browser.windows.remove(windowId);
    const reply = await h.request("branch.undo");
    assert.equal(reply.ok, true, reply.error);
    const urls = (await liveTree(h, reply.result.windowId)).map(item => item.url).sort();
    assert.deepEqual(urls, [...bigTree().map(item => item.url), "https://example.com/first"].sort());
    const stored = saved(h, "work");
    assert.deepEqual(stored.map(item => item.url).sort(), urls);
    assert.deepEqual(
      stored.filter(item => item.active).map(item => item.id),
      ["t6"],
    );
    assert.deepEqual(links(stored.filter(item => item.url !== "https://example.com/first")), links(bigTree()));
  });
}

test("undo close branch is kept, and its tabs are closed again, when the restored branch cannot be saved (#162)", async () => {
  const {h, windowId} = await reopenEmptied();
  h.firefox.fault.storageSet = values => "contexts.v1" in values;
  assert.equal((await h.request("branch.undo")).ok, false);
  assert.deepEqual(
    h.firefox.windowTabs(windowId).map(item => item.url),
    ["about:blank"],
  );
  h.firefox.fault.storageSet = null;
  assert.equal((await h.request("branch.undo")).ok, true);
  assert.deepEqual(saved(h, "work"), expected(bigTree()));
});

test("undoing part of a window does not save the window's other changes", async () => {
  const tabs = [tab("r"), tab("c", "r"), tab("stay", null, {active: true})];
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
  const windowId = windowOf(h, "work");
  await h.request("tab.open", {windowId, url: "https://example.com/unsaved"});
  await h.request("tab.close", {windowId, tabIds: ["r"], includeDescendants: true});
  assert.equal((await h.request("branch.undo")).ok, true);
  assert.deepEqual(saved(h, "work"), expected(tabs));
});

for (const [how, leave] of [
  ["parking", h => h.request("context.park", {windowId: windowOf(h, "work")})],
  ["switching from", h => h.request("context.switch", {windowId: windowOf(h, "work"), contextId: "other"})],
]) {
  test(`${how} an untouched empty context keeps it empty (#162)`, async () => {
    const h = setup({
      contexts: {
        work: {id: "work", name: "Work", tabs: []},
        other: {id: "other", name: "Other", tabs: [tab("o", null, {active: true})]},
      },
    });
    h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
    await h.request("context.open", {contextId: "work"});
    const reply = await leave(h);
    assert.equal(reply.ok, true, reply.error);
    assert.equal(reply.result.tabs, 0);
    assert.equal(windowOf(h, "work"), undefined);
    assert.deepEqual(saved(h, "work"), []);
  });
}

test("moving tabs to an empty saved context leaves no blank tab with them (#162)", async () => {
  const tabs = [tab("r", null, {active: true}), tab("c", "r"), tab("stay")];
  const h = setup({
    contexts: {now: {id: "now", name: "Now", tabs}, work: {id: "work", name: "Work", tabs: []}},
    live: ["now"],
  });
  const reply = await h.request("tab.move", {
    windowId: windowOf(h, "now"),
    contextId: "work",
    tabIds: ["r"],
    includeDescendants: true,
  });
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(links(await liveTree(h, windowOf(h, "work"))), links(tabs.slice(0, 2)));
  assert.deepEqual(saved(h, "work"), expected(tabs.slice(0, 2)));
});

for (const isDragged of [false, true]) {
  const how = isDragged ? "dragging a tab" : "Move to… with a tab";
  test(`${how} into an open, untouched empty context closes its blank tab, but never a used one (#231)`, async () => {
    for (const [use, isKept] of [
      [null, false],
      [{status: "loading"}, true],
      [{pinned: true}, true],
      ["group", true],
      [{note: "Later"}, true],
      [{url: "https://example.com/first", title: "First"}, true],
      ["other", true],
    ]) {
      const tabs = [tab("r", null, {active: true}), tab("c", "r"), tab("stay")];
      const h = setup({
        contexts: {now: {id: "now", name: "Now", tabs}, work: {id: "work", name: "Work", tabs: []}},
        live: ["now"],
      });
      const {windowId} = (await h.request("context.open", {contextId: "work"})).result;
      const [blank] = await liveTree(h, windowId);
      if (use?.note) await h.request("tab.note.set", {windowId, tabId: blank.id, note: use.note});
      else if (use === "group") await h.request("group.create", {windowId, tabIds: [blank.id], title: "Plans"});
      else if (use === "other") await fakeOpen(h, windowId, "https://example.com/other");
      else if (use) Object.assign(h.firefox.tabs.get(blank.tabId), use);
      const destination = isDragged ? {targetWindowId: windowId} : {contextId: "work"};
      const params = {windowId: windowOf(h, "now"), tabIds: ["r"], includeDescendants: true, ...destination};
      const reply = await h.request("tab.move", params);
      assert.equal(reply.ok, true, reply.error);
      const native = h.firefox.windowTabs(windowId);
      assert.equal(
        native.some(item => item.id === blank.tabId),
        isKept,
        JSON.stringify(use),
      );
      assert.equal(native.filter(item => item.active).length, 1);
      if (isKept) continue;
      assert.deepEqual(links(await liveTree(h, windowId)), links(tabs.slice(0, 2)));
      assert.deepEqual(saved(h, "work"), expected(tabs.slice(0, 2)));
    }
  });
}

test("undo close branch does not restore a tab of the branch that is open in another window (#134)", async () => {
  const h = setup();
  const other = h.firefox.openWindow([{url: "https://example.com/elsewhere"}]);
  const {windowId} = h.firefox.openWindow(
    [tab("keep", null, {active: true}), tab("r"), tab("c", "r")].map(({id, parentId, url, active}) => ({
      url,
      active,
      metadata: {id, parentId},
    })),
  );
  await h.request("tab.close", {windowId, tabIds: ["r"], includeDescendants: true});
  await h.request("tab.closed.restore", {windowId, latest: true});
  await h.idle();
  const reopened = (await liveTree(h, windowId)).find(row => row.id !== "keep");
  await h.firefox.browser.tabs.move(reopened.tabId, {windowId: other.windowId, index: -1});
  const reply = await h.request("branch.undo");
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.restored, 1);
  const open = [...h.firefox.tabs.values()].map(item => item.url).sort();
  assert.deepEqual(open, [
    "https://example.com/c",
    "https://example.com/elsewhere",
    "https://example.com/keep",
    "https://example.com/r",
  ]);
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
  assert.deepEqual(
    rows.slice(1).map(row => [row.id, row.parentId, row.url]),
    [
      [keep, null, "https://example.com/keep"],
      [debug, keep, "about:debugging"],
    ],
  );
  assert.match(h.firefox.windowTabs(windowId)[2].url, /^moz-extension:\/\/test\/placeholder\.html#/);
});

test("moving a branch to a new context opens it in a new named window and saves both trees", async () => {
  const h = setup({
    contexts: {
      work: {
        id: "work",
        name: "Work",
        tabs: [tab("a", null, {active: true}), tab("a1", "a", {note: "Keep me"}), tab("a11", "a1"), tab("b")],
      },
    },
    live: ["work"],
  });
  const source = windowOf(h, "work");
  await h.firefox.browser.windows.update(source, {focused: true});
  const reply = await h.request("tab.move", {
    windowId: source,
    newContextName: "  Reading  ",
    tabIds: ["a1"],
    includeDescendants: true,
  });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.moved, 2);
  const saved = h.firefox.storage["contexts.v1"];
  const created = Object.values(saved).find(context => context.name === "Reading");
  assert.ok(created, "the new context is saved under the trimmed name");
  assert.equal(reply.result.contextId, created.id);
  assert.equal(windowOf(h, created.id), reply.result.windowId);
  assert.deepEqual(
    h.firefox.windowTabs(reply.result.windowId).map(t => t.url),
    ["https://example.com/a1", "https://example.com/a11"],
    "no blank tab is left behind",
  );
  assert.deepEqual(links(created.tabs), [
    ["a1", null],
    ["a11", "a1"],
  ]);
  assert.equal(created.tabs[0].note, "Keep me");
  assert.equal(created.tabs.filter(t => t.active).length, 1);
  assert.deepEqual(links(saved.work.tabs), [
    ["a", null],
    ["b", null],
  ]);
  assert.equal(
    h.firefox.windows.get(reply.result.windowId).focused,
    false,
    "like other moves, it opens in the background",
  );
});

test("moving to a new context is rejected before anything changes when the name is empty, too long or taken", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w", null, {active: true}), tab("x")]},
      later: {id: "later", name: "Later", tabs: [tab("l", null, {active: true})]},
    },
    live: ["work"],
  });
  const windowId = windowOf(h, "work");
  const before = structuredClone(h.firefox.storage["contexts.v1"]);
  const move = name => h.request("tab.move", {windowId, newContextName: name, tabIds: ["w"]});
  for (const name of ["", "   ", "n".repeat(81)])
    assert.match((await move(name)).error, /between 1 and 80/, JSON.stringify(name));
  assert.match((await move("later")).error, /already in use/);
  assert.match((await move("WORK")).error, /already in use/);
  assert.match(
    (await h.request("tab.move", {windowId, contextId: "later", newContextName: "New", tabIds: ["w"]})).error,
    /Choose a destination context or a new name/,
  );
  assert.equal(h.firefox.windows.size, 1);
  assert.deepEqual(
    h.firefox.windowTabs(windowId).map(t => t.url),
    ["https://example.com/w", "https://example.com/x"],
  );
  assert.deepEqual(h.firefox.storage["contexts.v1"], before);
});

test("a failed move to a new context puts the tabs back and removes the new window", async () => {
  const h = setup({contexts: {work: {id: "work", name: "Work", tabs: branchy()}}, live: ["work"]});
  const source = windowOf(h, "work");
  const before = h.firefox.windowTabs(source).map(t => [t.id, t.index]);
  h.firefox.fault.storageSet = values => "contexts.v1" in values;
  const reply = await h.request("tab.move", {
    windowId: source,
    newContextName: "Reading",
    tabIds: ["a1"],
    includeDescendants: true,
  });
  assert.equal(reply.ok, false);
  assert.deepEqual(
    h.firefox.windowTabs(source).map(t => [t.id, t.index]),
    before,
  );
  assert.deepEqual(links(await liveTree(h, source)), links(branchy()));
  assert.equal(h.firefox.windows.size, 1);
  assert.deepEqual(Object.keys(h.firefox.storage["contexts.v1"]), ["work"]);
});

test("context.create opens a focused window under a new name and rejects invalid or taken names", async () => {
  const h = setup({
    contexts: {work: {id: "work", name: "Work", tabs: [tab("w", null, {active: true})]}},
    live: ["work"],
  });
  const reply = await h.request("context.create", {name: " Errands "});
  assert.equal(reply.ok, true, reply.error);
  const created = h.firefox.storage["contexts.v1"][reply.result.id];
  assert.equal(created.name, "Errands");
  assert.equal(reply.result.name, "Errands");
  assert.equal(windowOf(h, reply.result.id), reply.result.windowId);
  assert.equal(h.firefox.windows.get(reply.result.windowId).focused, true);
  assert.equal(h.firefox.windowTabs(reply.result.windowId).length, 1);
  assert.deepEqual(created.tabs, [], "the start page that nobody has used is not saved (#412)");

  for (const name of ["work", "", "n".repeat(81)]) {
    assert.equal((await h.request("context.create", {name})).ok, false, JSON.stringify(name));
  }
  assert.equal(h.firefox.windows.size, 2);
});

for (const startPage of ["about:home", "chrome://browser/content/blanktab.html"]) {
  test(`a tab moved into a new context closes its ${startPage}, but never a used one (#412)`, async () => {
    for (const [use, isKept] of [
      [null, false],
      [{status: "loading"}, true],
      [{pinned: true}, true],
      ["note", true],
      ["group", true],
      ["visit", true],
      ["other", true],
    ]) {
      const h = setup({
        contexts: {now: {id: "now", name: "Now", tabs: [tab("m", null, {active: true}), tab("stay")]}},
        live: ["now"],
        startPages: [startPage],
      });
      const {id, windowId} = (await h.request("context.create", {name: "Fresh"})).result;
      const [start] = await liveTree(h, windowId);
      if (use === "note") await h.request("tab.note.set", {windowId, tabId: start.id, note: "Later"});
      else if (use === "group") await h.request("group.create", {windowId, tabIds: [start.id], title: "Plans"});
      else if (use === "other") await fakeOpen(h, windowId, "https://example.com/other");
      else if (use === "visit") {
        // A page and right back, before anything reads the window.
        for (const url of ["https://example.com/page", startPage]) {
          const item = Object.assign(h.firefox.tabs.get(start.tabId), {url});
          h.firefox.events.tabs.onUpdated.fire(start.tabId, {url}, structuredClone(item));
        }
        await h.idle();
      } else if (use) Object.assign(h.firefox.tabs.get(start.tabId), use);
      const reply = await h.request("tab.move", {windowId: windowOf(h, "now"), tabIds: ["m"], contextId: id});
      assert.equal(reply.ok, true, reply.error);
      const isOpen = h.firefox.windowTabs(windowId).some(item => item.id === start.tabId);
      assert.equal(isOpen, isKept, JSON.stringify(use));
      if (!isKept) assert.deepEqual(saved(h, id), expected([tab("m", null, {active: true})]));
    }
  });
}

test("a blank tab that the user has done something with is saved in its empty context (#412)", async () => {
  for (const how of ["context.create", "context.open"]) {
    for (const [use, change] of [
      ["pinned", (h, params) => h.request("tab.pin", {...params, pinned: true})],
      [
        "grouped",
        ({request}, {windowId, tabId}) => request("group.create", {windowId, tabIds: [tabId], title: "Plans"}),
      ],
      ["folded", (h, params) => h.request("tab.fold", {...params, folded: true})],
      ["noted", (h, params) => h.request("tab.note.set", {...params, note: "Later"})],
      ["named", (h, params) => h.request("tab.name.set", {...params, name: "Mine"})],
      [
        "a parent",
        (h, {windowId, tabId}) => h.request("tab.open", {windowId, parentId: tabId, url: "https://example.com/child"}),
      ],
    ]) {
      const h = setup({
        contexts: {
          now: {id: "now", name: "Now", tabs: [tab("m", null, {active: true}), tab("stay")]},
          empty: {id: "empty", name: "Empty", tabs: []},
        },
        live: ["now"],
      });
      const params = how === "context.create" ? {name: "Fresh"} : {contextId: "empty"};
      const {windowId, id = "empty"} = (await h.request(how, params)).result;
      const [blank] = await liveTree(h, windowId);
      const changed = await change(h, {windowId, tabId: blank.id});
      assert.equal(changed.ok, true, changed.error);
      const isSaved = () => h.firefox.storage["contexts.v1"][id].tabs.some(node => node.id === blank.id);
      await h.request("context.save", {windowId});
      assert.ok(isSaved(), `${how}: ${use}`);
      if (use === "grouped") assert.equal(h.firefox.storage["contexts.v1"][id].groups[0].title, "Plans");
      await h.request("tab.move", {windowId: windowOf(h, "now"), tabIds: ["m"], contextId: id});
      assert.ok(isSaved(), `${how}: ${use}, after a tab moved in`);
      assert.ok(h.firefox.tabs.has(blank.tabId), `${how}: ${use} stays open`);
    }
  }
});

test("a homepage of the user's own is saved and stays in a new context (#412)", async () => {
  for (const startPages of [["https://example.com/home"], ["about:home", "https://example.com/home"]]) {
    const h = setup({
      contexts: {now: {id: "now", name: "Now", tabs: [tab("m", null, {active: true}), tab("stay")]}},
      live: ["now"],
      startPages,
    });
    const {id, windowId} = (await h.request("context.create", {name: "Fresh"})).result;
    const urls = () => h.firefox.storage["contexts.v1"][id].tabs.map(({url}) => url);
    assert.deepEqual(urls(), startPages);
    await h.request("tab.move", {windowId: windowOf(h, "now"), tabIds: ["m"], contextId: id});
    assert.equal(h.firefox.windowTabs(windowId).length, startPages.length + 1);
  }
});

test("a tab that is still closing does not stop the parking, but a change during the save does (#434)", async () => {
  const change = {
    nothing: () => {},
    "a tab opens": (h, windowId) => h.firefox.browser.tabs.create({windowId, url: "https://example.com/new"}),
    "a tab closes": (h, windowId) => h.firefox.closeAnimated([h.firefox.windowTabs(windowId).at(-1).id]),
    "a page changes": (h, windowId) => {
      h.firefox.tabs.get(h.firefox.windowTabs(windowId).at(-1).id).url = "https://example.com/other";
    },
    "a tab is pinned": (h, windowId) =>
      h.firefox.browser.tabs.update(h.firefox.windowTabs(windowId).at(-1).id, {pinned: true}),
    "tabs change places": (h, windowId) =>
      h.firefox.browser.tabs.move(h.firefox.windowTabs(windowId).at(-1).id, {windowId, index: 0}),
  };
  for (const [what, make] of Object.entries(change)) {
    for (const closing of [[], ["b"], ["a", "c"]]) {
      const tabs = ["now", "a", "b", "c", "d", "e"].map(id => tab(id, null, {active: id === "now"}));
      const h = setup({contexts: {work: {id: "work", name: "Work", tabs}}, live: ["work"]});
      const windowId = windowOf(h, "work");
      const natives = h.firefox.windowTabs(windowId).filter(item => closing.includes(item.metadata.id));
      if (natives.length) await h.firefox.closeAnimated(natives.map(item => item.id));
      const {set} = h.firefox.browser.storage.local;
      let isSaved = false;
      h.firefox.browser.storage.local.set = async values => {
        await set(values);
        if (isSaved || !values["contexts.v1"]) return;
        isSaved = true;
        await make(h, windowId);
      };
      const reply = await h.request("context.park", {windowId});
      const label = `${what}, ${closing} closing`;
      assert.equal(reply.ok, what === "nothing", `${label}: ${reply.error}`);
      if (reply.ok) assert.equal(h.firefox.windows.has(windowId), false, label);
      else assert.equal(reply.code, "tabsChangedWhileSaving", label);
      const kept = h.firefox.storage["contexts.v1"].work.tabs.map(({id}) => id);
      assert.deepEqual(
        kept,
        tabs.map(({id}) => id).filter(id => !closing.includes(id)),
        label,
      );
    }
  }
});

test("a failed context.create removes its window and saves nothing", async () => {
  const h = setup({
    contexts: {work: {id: "work", name: "Work", tabs: [tab("w", null, {active: true})]}},
    live: ["work"],
  });
  h.firefox.fault.setWindowValue = () => true;
  const reply = await h.request("context.create", {name: "Errands"});
  assert.equal(reply.ok, false);
  assert.equal(h.firefox.windows.size, 1);
  assert.deepEqual(Object.keys(h.firefox.storage["contexts.v1"]), ["work"]);
});

test("tab.move with targetWindowId places a branch before, after, and inside targets and updates saved contexts", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: branchy()},
      later: {
        id: "later",
        name: "Later",
        tabs: [tab("l1", null, {active: true}), tab("l1a", "l1"), tab("l2", null, {folded: true}), tab("l2a", "l2")],
      },
    },
    live: ["work", "later"],
  });
  const source = windowOf(h, "work");
  const dest = windowOf(h, "later");

  // Drop branch a1+a11 inside folded l2 -> becomes last child of l2 and unfolds l2
  const inside = await h.request("tab.move", {
    windowId: source,
    targetWindowId: dest,
    tabIds: ["a1"],
    includeDescendants: true,
    targetId: "l2",
    position: "inside",
  });
  assert.equal(inside.ok, true, inside.error);
  assert.deepEqual(inside.result, {moved: 2, contextId: "later", windowId: dest});
  const destAfterInside = await liveTree(h, dest);
  assert.deepEqual(links(destAfterInside), [
    ["l1", null],
    ["l1a", "l1"],
    ["l2", null],
    ["l2a", "l2"],
    ["a1", "l2"],
    ["a11", "a1"],
  ]);
  assert.equal(destAfterInside.find(t => t.id === "l2").folded, false, "folded target unfolds on inside drop");
  assert.deepEqual(links(h.firefox.storage["contexts.v1"].later.tabs), links(destAfterInside));
  assert.deepEqual(links(h.firefox.storage["contexts.v1"].work.tabs), [
    ["a", null],
    ["a2", "a"],
    ["b", null],
  ]);

  // Drop b before l1a -> becomes sibling under l1 right before l1a
  const before = await h.request("tab.move", {
    windowId: source,
    targetWindowId: dest,
    tabIds: ["b"],
    includeDescendants: true,
    targetId: "l1a",
    position: "before",
  });
  assert.equal(before.ok, true, before.error);
  assert.deepEqual(links(await liveTree(h, dest)), [
    ["l1", null],
    ["b", "l1"],
    ["l1a", "l1"],
    ["l2", null],
    ["l2a", "l2"],
    ["a1", "l2"],
    ["a11", "a1"],
  ]);

  // Drop a+a2 after l1 -> becomes root sibling right after l1's branch (l1, b, l1a)
  const after = await h.request("tab.move", {
    windowId: source,
    targetWindowId: dest,
    tabIds: ["a"],
    includeDescendants: true,
    targetId: "l1",
    position: "after",
  });
  assert.equal(after.ok, true, after.error);
  assert.deepEqual(links(await liveTree(h, dest)), [
    ["l1", null],
    ["b", "l1"],
    ["l1a", "l1"],
    ["a", null],
    ["a2", "a"],
    ["l2", null],
    ["l2a", "l2"],
    ["a1", "l2"],
    ["a11", "a1"],
  ]);
});

test("tab.move with targetWindowId supports unnamed open windows and empty-area append", async () => {
  const h = setup({
    contexts: {work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true}), tab("w2")]}},
    live: ["work"],
  });
  const source = windowOf(h, "work");
  const unnamed = await h.firefox.browser.windows.create({url: "https://example.com/u1", focused: false});
  const u1 = (await liveTree(h, unnamed.id))[0].id;

  const reply = await h.request("tab.move", {
    windowId: source,
    targetWindowId: unnamed.id,
    tabIds: ["w2"],
    includeDescendants: true,
  });
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.result, {moved: 1, contextId: null, windowId: unnamed.id});
  assert.deepEqual(links(await liveTree(h, unnamed.id)), [
    [u1, null],
    ["w2", null],
  ]);
  assert.deepEqual(links(h.firefox.storage["contexts.v1"].work.tabs), [["w1", null]]);

  // Move from unnamed back to bound context at root append
  const back = await h.request("tab.move", {
    windowId: unnamed.id,
    targetWindowId: source,
    tabIds: ["w2"],
    includeDescendants: true,
  });
  assert.equal(back.ok, true, back.error);
  assert.deepEqual(back.result, {moved: 1, contextId: "work", windowId: source});
  assert.deepEqual(links(h.firefox.storage["contexts.v1"].work.tabs), [
    ["w1", null],
    ["w2", null],
  ]);
});

test("tab.move with targetWindowId clamps pinned and unpinned tabs to the pinned boundary", async () => {
  const h = setup({
    contexts: {
      work: {
        id: "work",
        name: "Work",
        tabs: [tab("p1", null, {pinned: true}), tab("p1c", "p1"), tab("u1", null, {active: true})],
      },
      later: {
        id: "later",
        name: "Later",
        tabs: [tab("dp1", null, {pinned: true}), tab("du1", null, {active: true}), tab("du2")],
      },
    },
    live: ["work", "later"],
  });
  const source = windowOf(h, "work");
  const dest = windowOf(h, "later");

  // Moving pinned p1 with its unpinned child p1c before du1 puts p1 in pinned section and p1c at start of unpinned
  const reply = await h.request("tab.move", {
    windowId: source,
    targetWindowId: dest,
    tabIds: ["p1"],
    includeDescendants: true,
    targetId: "du1",
    position: "before",
  });
  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(links(await liveTree(h, dest)), [
    ["dp1", null],
    ["p1", null],
    ["p1c", "p1"],
    ["du1", null],
    ["du2", null],
  ]);

  // Moving unpinned u1 inside pinned dp1 puts u1 at the start of the unpinned section with parent dp1
  const reply2 = await h.request("tab.move", {
    windowId: source,
    targetWindowId: dest,
    tabIds: ["u1"],
    includeDescendants: true,
    targetId: "dp1",
    position: "inside",
  });
  assert.equal(reply2.ok, true, reply2.error);
  assert.deepEqual(links(await liveTree(h, dest)), [
    ["dp1", null],
    ["p1", null],
    ["u1", "dp1"],
    ["p1c", "p1"],
    ["du1", null],
    ["du2", null],
  ]);
});

test("tab.move with targetWindowId does not steal focus by default even when followMovedTabs is enabled", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true}), tab("w2")]},
      later: {id: "later", name: "Later", tabs: [tab("l1", null, {active: true})]},
    },
    live: ["work", "later"],
  });
  h.firefox.storage["followMovedTabs.v1"] = true;
  const source = windowOf(h, "work");
  const dest = windowOf(h, "later");
  await h.firefox.browser.windows.update(source, {focused: true});

  const reply = await h.request("tab.move", {
    windowId: source,
    targetWindowId: dest,
    tabIds: ["w2"],
    includeDescendants: true,
    targetId: "l1",
    position: "after",
  });
  assert.equal(reply.ok, true, reply.error);
  assert.equal(h.firefox.windows.get(dest).focused, false);
  assert.equal((await liveTree(h, dest)).find(t => t.active).id, "l1");

  // Explicit follow: true focuses the destination window and activates the moved tab
  const followed = await h.request("tab.move", {
    windowId: source,
    targetWindowId: dest,
    tabIds: ["w1"],
    includeDescendants: true,
    follow: true,
  });
  assert.equal(followed.ok, true, followed.error);
  assert.equal(h.firefox.windows.get(dest).focused, true);
  assert.equal((await liveTree(h, dest)).find(t => t.active).id, "w1");
});

test("tab.move rejects invalid targetWindowId and placement parameters before moving anything", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true})]},
      later: {id: "later", name: "Later", tabs: [tab("l1", null, {active: true})]},
    },
    live: ["work", "later"],
  });
  const source = windowOf(h, "work");
  const dest = windowOf(h, "later");
  const privateWin = h.firefox.openWindow([tab("priv", null, {active: true})], {incognito: true});

  assert.equal(
    (await h.request("tab.move", {windowId: source, targetWindowId: source, tabIds: ["w1"]})).code,
    "moveSameContext",
  );
  assert.equal(
    (await h.request("tab.move", {windowId: source, targetWindowId: 9999, tabIds: ["w1"]})).code,
    "windowNotFound",
  );
  assert.equal(
    (await h.request("tab.move", {windowId: source, targetWindowId: privateWin.windowId, tabIds: ["w1"]})).code,
    "windowNotFound",
  );
  assert.equal(
    (await h.request("tab.move", {windowId: source, contextId: "later", targetWindowId: dest, tabIds: ["w1"]})).code,
    "moveDestination",
  );
  assert.equal(
    (
      await h.request("tab.move", {
        windowId: source,
        targetWindowId: dest,
        tabIds: ["w1"],
        targetId: "l1",
        position: "diagonal",
      })
    ).code,
    "invalidPlacement",
  );
  assert.equal(
    (
      await h.request("tab.move", {
        windowId: source,
        targetWindowId: dest,
        tabIds: ["w1"],
        targetId: "l1",
      })
    ).code,
    "invalidPlacement",
  );
  assert.equal(
    (
      await h.request("tab.move", {
        windowId: source,
        targetWindowId: dest,
        tabIds: ["w1"],
        position: "before",
      })
    ).code,
    "placementTabMissing",
  );
  assert.equal(
    (
      await h.request("tab.move", {
        windowId: source,
        targetWindowId: dest,
        tabIds: ["w1"],
        targetId: "missing",
        position: "before",
      })
    ).code,
    "placementTabMissing",
  );
  assert.deepEqual(links(await liveTree(h, source)), [["w1", null]]);
  assert.deepEqual(links(await liveTree(h, dest)), [["l1", null]]);
});

test("a failed placed targetWindowId move rolls back tabs, links, placeholder, and target fold state", async () => {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true}), tab("w1a", "w1")]},
      later: {id: "later", name: "Later", tabs: [tab("l1", null, {active: true, folded: true}), tab("l1a", "l1")]},
    },
    live: ["work", "later"],
  });
  const source = windowOf(h, "work");
  const dest = windowOf(h, "later");
  const beforeSource = h.firefox.windowTabs(source).map(t => [t.id, t.index]);
  h.firefox.fault.storageSet = values => "contexts.v1" in values;

  const reply = await h.request("tab.move", {
    windowId: source,
    targetWindowId: dest,
    tabIds: ["w1"],
    includeDescendants: true,
    targetId: "l1",
    position: "inside",
  });
  assert.equal(reply.ok, false);
  assert.deepEqual(
    h.firefox.windowTabs(source).map(t => [t.id, t.index]),
    beforeSource,
  );
  assert.deepEqual(links(await liveTree(h, source)), [
    ["w1", null],
    ["w1a", "w1"],
  ]);
  const destAfter = await liveTree(h, dest);
  assert.deepEqual(links(destAfter), [
    ["l1", null],
    ["l1a", "l1"],
  ]);
  assert.equal(destAfter.find(t => t.id === "l1").folded, true, "folded state of target is restored on rollback");
});

// Work's window has focus, Later is parked, and an unnamed third window is open.
function focusSetup() {
  const h = setup({
    contexts: {
      work: {id: "work", name: "Work", tabs: [tab("w1", null, {active: true}), tab("w2")]},
      later: {id: "later", name: "Later", tabs: [tab("l1", null, {active: true})]},
    },
    live: ["work"],
  });
  const third = h.firefox.openWindow([{url: "https://example.com/third"}]).windowId;
  const source = windowOf(h, "work");
  const focus = async id => {
    await h.firefox.browser.windows.update(id, {focused: true});
    h.firefox.events.windows.onFocusChanged.fire(id);
  };
  const focused = () => [...h.firefox.windows.values()].find(win => win.focused)?.id;
  const move = params => h.request("tab.move", {windowId: source, tabIds: ["w2"], ...params});
  // Runs `action` as soon as a new window is open.
  const onCreate = action => {
    const {create} = h.firefox.browser.windows;
    h.firefox.browser.windows.create = async options => {
      const created = await create(options);
      await action(created);
      return created;
    };
  };
  return {...h, source, third, focus, focused, move, onCreate};
}

for (const [name, destination] of [
  ["a parked context", {contextId: "later"}],
  ["a new context", {newContextName: "Reading"}],
]) {
  test(`moving tabs to ${name} leaves focus where it was unless it is set to follow them (#249)`, async () => {
    const h = focusSetup();
    await h.focus(h.source);
    const reply = await h.move(destination);
    assert.equal(reply.ok, true, reply.error);
    assert.notEqual(reply.result.windowId, h.source);
    assert.equal(h.focused(), h.source);

    const following = focusSetup();
    following.firefox.storage["followMovedTabs.v1"] = true;
    await following.focus(following.source);
    const visited = [];
    const {update} = following.firefox.browser.windows;
    following.firefox.browser.windows.update = async (id, options) => {
      if (options.focused) visited.push(id);
      return update(id, options);
    };
    const followed = await following.move(destination);
    assert.equal(following.focused(), followed.result.windowId);
    assert.deepEqual(visited, [followed.result.windowId], "the source window does not come forward in between");
  });

  test(`a user who goes to a third window while ${name} opens is not pulled back (#249)`, async () => {
    const h = focusSetup();
    await h.focus(h.source);
    h.onCreate(() => h.focus(h.third));
    const reply = await h.move(destination);
    assert.equal(reply.ok, true, reply.error);
    assert.equal(h.focused(), h.third);

    // Firefox can focus a new window once more while it starts.
    const pulled = focusSetup();
    await pulled.focus(pulled.source);
    pulled.onCreate(async created => {
      await pulled.focus(pulled.third);
      await pulled.focus(created.id);
    });
    assert.equal((await pulled.move(destination)).ok, true);
    assert.equal(pulled.focused(), pulled.third);

    // The user can also go there just as focus is given back.
    const late = focusSetup();
    await late.focus(late.source);
    late.onCreate(async created => {
      await late.focus(created.id);
      const {windows} = late.firefox.browser;
      const {update} = windows;
      windows.update = async id => {
        windows.update = update;
        await late.focus(late.third);
        await late.focus(id);
      };
    });
    assert.equal((await late.move(destination)).ok, true);
    assert.equal(late.focused(), late.third);
  });

  test(`a user who goes to the destination while the move to ${name} runs stays there (#249)`, async () => {
    for (const {follow, fails} of [{follow: false}, {follow: false, fails: true}, {follow: true, fails: true}]) {
      const h = focusSetup();
      await h.focus(h.source);
      let opened;
      h.onCreate(({id}) => {
        opened = id;
        if (follow) h.firefox.events.windows.onFocusChanged.fire(id);
      });
      const {move} = h.firefox.browser.tabs;
      let moves = 0;
      h.firefox.browser.tabs.move = async (...args) => {
        if (!moves++) {
          if (!follow) assert.equal(h.focused(), h.source, "focus is back before the first tab moves");
          await h.focus(h.third);
          await h.focus(opened);
          if (fails) throw new Error("Simulated failure");
        }
        return move(...args);
      };
      const reply = await h.move({...destination, follow});
      assert.equal(reply.ok, !fails, reply.error);
      if (h.firefox.windows.has(opened)) assert.equal(h.focused(), opened);
    }
  });

  test(`a third window that closes while the move to ${name} runs leaves the source window in front (#249)`, async () => {
    const h = focusSetup();
    await h.focus(h.source);
    h.onCreate(async created => {
      await h.focus(h.third);
      await h.firefox.browser.windows.remove(h.third);
      h.firefox.events.windows.onRemoved.fire(h.third);
      await h.focus(created.id);
    });
    assert.equal((await h.move(destination)).ok, true);
    assert.equal(h.focused(), h.source);
  });

  for (const follow of [false, true]) {
    test(`a failed move to ${name} leaves the source window in front (follow: ${follow}) (#249)`, async () => {
      const h = focusSetup();
      await h.focus(h.source);
      let failed = false;
      h.firefox.fault.tabsMove = () => {
        const fail = !failed;
        failed = true;
        return fail;
      };
      assert.equal((await h.move({...destination, follow})).ok, false);
      assert.equal(h.focused(), h.source);
    });
  }
}

test("a move does not bring Firefox forward when none of its windows had focus (#249)", async () => {
  const h = focusSetup();
  h.onCreate(() => {
    for (const win of h.firefox.windows.values()) win.focused = false;
  });
  assert.equal((await h.move({contextId: "later"})).ok, true);
  assert.equal(h.focused(), undefined);
});

test("the background tells the stable ID of a tab to the extension's pages, also while a request waits (#447)", async () => {
  const firefox = createFirefox();
  const {tabIds} = firefox.openWindow([
    {url: "https://example.com/a", active: true, metadata: {id: "a", parentId: null}},
  ]);
  const h = loadBackground(firefox);
  await h.idle();
  h.run("void serialize(() => new Promise(() => {}))");
  assert.equal(await h.message("sidebar.html", {stableIdOf: tabIds[0]}), "a");
  assert.equal(await h.message("sidebar.html", {stableIdOf: 9999}), null);
});
