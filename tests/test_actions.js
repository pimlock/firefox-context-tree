"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");
const {createClock, createFirefox, loadBackground, tab} = require("./helpers/firefox");

const token = "a".repeat(64);
const digest = require("node:crypto").createHash("sha256").update(token).digest("hex");

function harness({live = [], sourceTabs, destinationTabs, initialTime = Date.now(), sortsStoredKeys = false} = {}) {
  const clock = createClock(initialTime);
  const firefox = createFirefox({
    sortsStoredKeys,
    clock,
    live,
    storage: {"bridge.v1": {enabled: false}},
    contexts: {
      source: {
        id: "source",
        name: "Hosting and previews",
        tabs: sourceTabs ?? [tab("parent", null, {note: "Keep me"}), tab("child", "parent")],
      },
      destination: {id: "destination", name: "Documentation", tabs: destinationTabs ?? [tab("docs")]},
    },
  });
  const {storage, windows, tabs, fault} = firefox;
  let remainingWrites = Infinity;
  fault.setTabValue = () => --remainingWrites < 0;
  const {sandbox, socket} = loadBackground(firefox);
  async function request(method, params = {}) {
    return socket(method, params);
  }
  async function settings(action, params = {}) {
    sandbox.input = {actionSettings: action, ...params};
    return vm.runInContext("reviewResult(() => actionSettings(input))", sandbox);
  }
  async function prepare(operations) {
    const reply = await request("action.prepare", {digest, operations});
    assert.equal(reply.ok, true, reply.error);
    return reply.result.id;
  }
  return {
    storage,
    windows,
    tabs,
    sandbox,
    request,
    settings,
    prepare,
    writes: firefox.writes,
    fail: () => {
      fault.setTabValue = () => true;
    },
    failAfter: count => {
      remainingWrites = count;
    },
    failBinding: () => {
      fault.setWindowValue = () => true;
    },
    execute: id => request("action.execute", {id, token}),
    expire: () => {
      storage["actionAccess.v1"].expiresAt = clock.now() - 1;
    },
    advance: clock.advance,
  };
}

const moveAll = [{type: "move", source: "Hosting and previews", destination: "Documentation", all: true}];

test("a parked move needs explicit approval and preserves the entire tree and notes", async () => {
  const h = harness();
  const id = await h.prepare(moveAll);
  assert.equal((await h.execute(id)).ok, false);
  assert.equal((await h.settings("approve", {id})).ok, true);
  assert.equal((await h.execute(id)).result.state, "succeeded");
  assert.equal(h.windows.size, 0);
  assert.deepEqual(h.storage["contexts.v1"].source.tabs, []);
  assert.deepEqual(
    h.storage["contexts.v1"].destination.tabs.map(t => [t.id, t.parentId, t.note]),
    [
      ["docs", null, ""],
      ["parent", null, "Keep me"],
      ["child", "parent", ""],
    ],
  );
  assert.equal((await h.execute(id)).result.state, "succeeded");
  assert.equal(h.storage["contexts.v1"].destination.tabs.length, 3);
  assert.deepEqual(Object.values(h.storage["actionAnalytics.v1"]), [{"tab.move": 1}]);
});

test("analytics counts concurrent successful commands by local day and drops older counts", async () => {
  const h = harness({initialTime: new Date(2026, 10, 1, 23, 59).getTime()});
  const key = "actionAnalytics.v1";
  h.storage[key] = {"2026-10-02": {"tab.close": 1}, "2026-10-03": {"tab.close": 2}};
  const edit = {v: 1, method: "tab.note.set", params: {contextId: "source", tabId: "parent", note: "private"}};
  const send = message => {
    h.sandbox.message = message;
    return vm.runInContext("request(message)", h.sandbox);
  };
  const replies = await Promise.all([
    send(edit),
    send(edit),
    send({v: 1, method: "context.list"}),
    send({...edit, params: {...edit.params, tabId: "missing"}}),
  ]);
  assert.deepEqual(
    replies.map(reply => reply.ok),
    [true, true, true, false],
  );
  assert.deepEqual(h.storage[key], {"2026-10-03": {"tab.close": 2}, "2026-11-01": {"tab.note.set": 2}});
  h.advance(60000);
  assert.equal((await send(edit)).ok, true);
  assert.deepEqual(h.storage[key], {"2026-11-01": {"tab.note.set": 2}, "2026-11-02": {"tab.note.set": 1}});
});

test("opening Search tabs and switching context count as local activity", async () => {
  const h = harness({live: ["source", "destination"]});
  const send = (method, params) => {
    h.sandbox.message = {v: 1, method, params};
    return vm.runInContext("request(message)", h.sandbox);
  };
  const [windowId, unnamed] = h.windows.keys();
  h.windows.get(unnamed).contextId = null;
  assert.equal((await send("palette.command-used", {commandId: "search-tabs"})).ok, true);
  const {result: tabs} = await send("palette.tabs", {windowId, all: true, includeUnnamed: true});
  assert.equal(tabs.find(tab => tab.windowId === unnamed).contextName, null, "the palette names unnamed windows");
  assert.equal(
    tabs.some(tab => tab.windowId === null),
    true,
  );
  const {result: legacyTabs} = await send("palette.tabs", {windowId, all: true});
  assert.equal(
    legacyTabs.some(tab => tab.windowId === unnamed),
    false,
  );
  assert.equal((await send("context.open", {contextId: "source"})).ok, true);
  assert.deepEqual(Object.values(h.storage["actionAnalytics.v1"]), [{"search-tabs": 1, "context.open": 1}]);
});

for (const live of [["source"], ["destination"], ["source", "destination"]]) {
  test(`move all with live contexts ${live.join(", ")} preserves native tabs and parks temporary windows`, async () => {
    const h = harness({live});
    const originalNativeIds = [...h.tabs.keys()];
    const id = await h.prepare(moveAll);
    assert.equal((await h.settings("approve", {id})).ok, true);
    const result = await h.execute(id);
    assert.equal(result.result.state, "succeeded", JSON.stringify(result));
    assert.deepEqual(h.storage["contexts.v1"].source.tabs, []);
    assert.equal(h.storage["contexts.v1"].destination.tabs.length, 3);
    assert.equal(
      [...h.windows.values()].some(w => w.contextId === "source"),
      false,
    );
    assert.equal(
      [...h.windows.values()].some(w => w.contextId === "destination"),
      live.includes("destination"),
    );
    if (live.includes("destination")) for (const id of originalNativeIds) assert.ok(h.tabs.has(id));
  });
}

for (const [live, destinationTabs] of [
  [["source"], undefined],
  [["source"], []],
  [["destination"], undefined],
  [["source", "destination"], undefined],
]) {
  const kind = destinationTabs ? "an empty destination" : "tabs in both contexts";
  test(`an approved move with live contexts ${live.join(", ")} and ${kind} does not take focus (#249)`, async () => {
    const h = harness({live, destinationTabs});
    const {windows} = h.sandbox.browser;
    const home = await windows.create({url: "https://example.com/home"});
    const focused = [];
    const update = windows.update;
    h.sandbox.browser.windows.update = async (id, options) => {
      if (options.focused) focused.push(id);
      return update(id, options);
    };
    const id = await h.prepare(moveAll);
    await h.settings("approve", {id});
    const result = await h.execute(id);
    assert.equal(result.result.state, "succeeded", JSON.stringify(result));
    assert.equal(h.windows.get(home.id).focused, true);
    assert.equal(
      focused.every(windowId => windowId === home.id),
      true,
    );
  });
}

for (const destinationTabs of [undefined, []]) {
  test(`focus is back before an approved move fills ${destinationTabs ? "an empty" : "a parked"} context (#249)`, async () => {
    const h = harness({live: ["source"], destinationTabs});
    const {tabs, windows} = h.sandbox.browser;
    const home = await windows.create({url: "https://example.com/home"});
    const inFront = new Set();
    for (const name of ["create", "move"]) {
      const original = tabs[name];
      tabs[name] = async (...args) => {
        inFront.add([...h.windows.values()].find(win => win.focused)?.id);
        return original(...args);
      };
    }
    const id = await h.prepare(moveAll);
    await h.settings("approve", {id});
    assert.equal((await h.execute(id)).result.state, "succeeded");
    assert.deepEqual([...inFront], [home.id]);
  });
}

for (const live of [["source"], ["source", "destination"]]) {
  test(`moving a web tab leaves debugging tabs open and saved with live contexts ${live.join(", ")}`, async () => {
    const h = harness({
      live,
      sourceTabs: [
        tab("debug", null, {url: "about:debugging#/runtime/this-firefox", active: true}),
        tab("parent", "debug", {note: "Keep me"}),
        tab("child", "parent"),
      ],
    });
    const sourceWindow = [...h.windows.values()].find(win => win.contextId === "source");
    const debug = [...h.tabs.values()].find(tab => tab.metadata?.id === "debug");
    const parent = [...h.tabs.values()].find(tab => tab.metadata?.id === "parent");
    const result = await vm.runInContext(
      `moveTabs({windowId: ${sourceWindow.id}, contextId: "destination", tabIds: ["parent"]})`,
      h.sandbox,
    );
    assert.equal(result.moved, 1);
    assert.equal(h.tabs.get(parent.id).windowId, result.windowId);
    assert.equal(h.tabs.get(parent.id).metadata.parentId, null);
    assert.equal(h.tabs.get(parent.id).metadata.note, "Keep me");
    assert.equal(h.tabs.get(debug.id).windowId, sourceWindow.id);
    assert.equal(h.tabs.get(debug.id).active, true);
    const child = [...h.tabs.values()].find(tab => tab.metadata?.id === "child");
    assert.equal(child.metadata.parentId, "debug");
    assert.deepEqual(
      h.storage["contexts.v1"].source.tabs.map(tab => [tab.id, tab.parentId, tab.active]),
      [
        ["debug", null, true],
        ["child", "debug", false],
      ],
    );
    assert.deepEqual(
      h.storage["contexts.v1"].destination.tabs.map(tab => tab.id),
      ["docs", "parent"],
    );
  });
}

test("moving the last web tab keeps the remaining debugging tab saved in the source", async () => {
  const h = harness({
    live: ["source"],
    sourceTabs: [tab("debug", null, {url: "about:debugging", active: true}), tab("parent")],
  });
  const sourceWindow = [...h.windows.values()].find(win => win.contextId === "source");
  await vm.runInContext(
    `moveTabs({windowId: ${sourceWindow.id}, contextId: "destination", tabIds: ["parent"]})`,
    h.sandbox,
  );
  assert.deepEqual(
    h.storage["contexts.v1"].source.tabs.map(tab => [tab.id, tab.url]),
    [["debug", "about:debugging"]],
  );
  assert.equal(h.storage["contexts.v1"].source.name, "Hosting and previews");
  const remaining = [...h.tabs.values()].filter(tab => tab.windowId === sourceWindow.id);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].url, "about:debugging");
});

test("moving into a live context saves its debugging page in the snapshot", async () => {
  const h = harness({
    live: ["source", "destination"],
    destinationTabs: [tab("debug", null, {url: "about:debugging", active: true}), tab("docs", "debug")],
  });
  const sourceWindow = [...h.windows.values()].find(win => win.contextId === "source");
  const debug = [...h.tabs.values()].find(tab => tab.metadata?.id === "debug");
  const result = await vm.runInContext(
    `moveTabs({windowId: ${sourceWindow.id}, contextId: "destination", tabIds: ["parent"], includeDescendants: true})`,
    h.sandbox,
  );
  assert.equal(result.moved, 2);
  assert.equal(h.tabs.get(debug.id).windowId, result.windowId);
  assert.equal(h.tabs.get(debug.id).active, true);
  assert.deepEqual(
    h.storage["contexts.v1"].destination.tabs.map(tab => [tab.id, tab.parentId]),
    [
      ["debug", null],
      ["docs", "debug"],
      ["parent", null],
      ["child", "parent"],
    ],
  );
});

test("a debugging tab moves live into a parked destination and is saved there", async () => {
  const h = harness({
    live: ["source"],
    sourceTabs: [tab("keep", null, {active: true}), tab("debug", null, {url: "about:debugging"})],
  });
  const sourceWindow = [...h.windows.values()][0];
  const debug = [...h.tabs.values()].find(tab => tab.metadata?.id === "debug");
  const result = await vm.runInContext(
    `moveTabs({windowId: ${sourceWindow.id}, contextId: "destination", tabIds: ["debug"]})`,
    h.sandbox,
  );
  assert.equal(result.moved, 1);
  assert.equal(h.tabs.get(debug.id).windowId, result.windowId, "the same Firefox tab moves; nothing is reopened");
  assert.equal(h.tabs.get(debug.id).url, "about:debugging");
  assert.ok(h.storage["contexts.v1"].destination.tabs.some(tab => tab.id === "debug" && tab.url === "about:debugging"));
});

test("moving live tabs into an empty parked destination preserves tabs and removes temporary placeholders", async () => {
  const h = harness({live: ["source"], destinationTabs: []});
  const id = await h.prepare(moveAll);
  await h.settings("approve", {id});
  const result = await h.execute(id);
  assert.equal(result.result.state, "succeeded", JSON.stringify(result));
  assert.deepEqual(h.storage["contexts.v1"].source.tabs, []);
  assert.deepEqual(
    h.storage["contexts.v1"].destination.tabs.map(t => t.id),
    ["parent", "child"],
  );
  assert.equal(
    [...h.windows.values()].some(w => w.contextId === "destination"),
    false,
  );
});

test("overlong notes are rejected before approval for live and parked contexts", async () => {
  for (const live of [[], ["source"]]) {
    const h = harness({live});
    const reply = await h.request("action.prepare", {
      digest,
      operations: [{type: "note", context: "source", tabId: "parent", note: "n".repeat(10001)}],
    });
    assert.equal(reply.ok, false);
    assert.equal(h.storage["actionAccess.v1"], undefined);
  }
});

test("failed initialization of an empty destination removes its temporary window", async () => {
  const h = harness({live: ["source"], destinationTabs: []});
  const id = await h.prepare(moveAll);
  await h.settings("approve", {id});
  h.failBinding();
  const result = await h.execute(id);
  assert.equal(result.result.state, "failed");
  assert.equal(result.result.completed, 0);
  assert.equal(h.windows.size, 1);
  assert.equal([...h.windows.values()][0].contextId, "source");
  assert.equal(h.storage["contexts.v1"].source.tabs.length, 2);
  assert.deepEqual(h.storage["contexts.v1"].destination.tabs, []);
});

test("approval and execution accept unchanged snapshots from a storage that sorts keys, as Chrome's does", async () => {
  const h = harness({sortsStoredKeys: true});
  const id = await h.prepare(moveAll);
  const approval = await h.settings("approve", {id});
  assert.equal(approval.ok, true, approval.error);
  const result = await h.execute(id);
  assert.equal(result.result?.state, "succeeded", JSON.stringify(result));
});

test("approval and execution both reject changed context snapshots", async () => {
  for (const approveFirst of [true, false]) {
    const h = harness();
    const id = await h.prepare(moveAll);
    if (approveFirst) await h.settings("approve", {id});
    h.storage["contexts.v1"].source.tabs[0].url = "https://example.com/changed";
    const result = approveFirst ? await h.execute(id) : await h.settings("approve", {id});
    assert.equal(result.ok, false);
    assert.match(result.error, /Tabs changed/);
    assert.equal(h.storage["contexts.v1"].destination.tabs.length, 1);
  }
});

async function addTabWithoutStoredId(h, kind) {
  const window = [...h.windows.values()].find(win => win.contextId === "source");
  const parent = [...h.tabs.values()].find(item => item.metadata?.id === "parent");
  if (kind === "duplicated") return h.sandbox.browser.tabs.duplicate(parent.id, {active: false});
  return h.sandbox.browser.tabs.create({windowId: window.id, url: "https://example.com/unloaded", discarded: true});
}

test("a duplicated or unloaded tab keeps one ID from preparation through approval and execution", async () => {
  for (const kind of ["duplicated", "unloaded"]) {
    const h = harness({live: ["source"]});
    await addTabWithoutStoredId(h, kind);
    const id = await h.prepare(moveAll);
    const prepared = h.storage["actionAccess.v1"].snapshots.find(context => context.id === "source").tabs;
    assert.equal(new Set(prepared.map(item => item.id)).size, 3, `${kind}: IDs must be unique`);
    const approval = await h.settings("approve", {id});
    assert.equal(approval.ok, true, `${kind}: ${approval.error}`);
    const result = await h.execute(id);
    assert.equal(result.result.state, "succeeded", `${kind}: ${JSON.stringify(result)}`);
    const addedId = prepared.find(item => !["parent", "child"].includes(item.id)).id;
    assert.deepEqual(
      h.storage["contexts.v1"].destination.tabs.map(item => item.id).sort(),
      ["child", "docs", "parent", addedId].sort(),
    );
  }
});

test("a tab duplicated or added unloaded after preparation still blocks approval", async () => {
  for (const kind of ["duplicated", "unloaded"]) {
    const h = harness({live: ["source"]});
    const id = await h.prepare(moveAll);
    await addTabWithoutStoredId(h, kind);
    const result = await h.settings("approve", {id});
    assert.equal(result.ok, false, kind);
    assert.match(result.error, /Tabs changed in "Hosting and previews"/);
  }
});

test("wrong tokens, expired and rejected approvals cannot change tabs", async () => {
  const h = harness();
  const id = await h.prepare(moveAll);
  await h.settings("approve", {id});
  assert.equal((await h.request("action.execute", {id, token: "b".repeat(64)})).ok, false);
  h.expire();
  assert.equal((await h.execute(id)).ok, false);
  assert.equal((await h.request("action.status", {id, token})).result.state, "expired");
  const next = await h.prepare(moveAll);
  await h.settings("reject", {id: next});
  assert.equal((await h.execute(next)).ok, false);
  assert.equal(h.storage["contexts.v1"].source.tabs.length, 2);
});

test("batch notes, reparenting, and parent-only closures leave unselected children intact", async () => {
  for (const live of [[], ["source"]]) {
    const h = harness({live});
    const id = await h.prepare([
      {type: "note", context: "source", tabId: "child", note: "A new note"},
      {type: "reparent", context: "source", tabId: "child", parentId: null},
      {type: "reparent", context: "source", tabId: "child", parentId: "parent"},
      {type: "close", context: "source", tabIds: ["parent"]},
    ]);
    await h.settings("approve", {id});
    const result = await h.execute(id);
    assert.equal(result.result.state, "succeeded", JSON.stringify(result));
    const remaining = h.storage["contexts.v1"].source.tabs;
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, "child");
    assert.equal(remaining[0].parentId, null);
    assert.equal(remaining[0].note, "A new note");
  }
});

test("a batch keeps pinned tabs out of unpinned branches, and the order it was approved with (#347)", async () => {
  const pin = {pinned: true};
  const sourceTabs = [
    tab("p", null, pin),
    tab("q", null, pin),
    tab("p1", "p"),
    tab("q1", "q"),
    tab("a"),
    tab("b", "a"),
  ];
  const destinationTabs = [tab("x", null, pin), tab("x1", "x"), tab("y")];
  for (const live of [[], ["source"], ["source", "destination"]]) {
    const h = harness({live, sourceTabs, destinationTabs});
    const refused = await h.request("action.prepare", {
      digest,
      operations: [{type: "reparent", context: "source", tabId: "q", parentId: "a"}],
    });
    assert.match(refused.error, /A pinned tab can only be at the top level or under another pinned tab\./);
    const id = await h.prepare([
      {type: "reparent", context: "source", tabId: "b", parentId: "p"},
      {type: "close", context: "source", tabIds: ["p"]},
      {type: "move", source: "source", destination: "destination", tabIds: ["q"], includeDescendants: true},
    ]);
    await h.settings("approve", {id});
    const {result} = await h.execute(id);
    assert.equal(result.state, "succeeded", JSON.stringify(result));
    const saved = name => h.storage["contexts.v1"][name].tabs.map(item => [item.id, item.parentId]);
    assert.deepEqual(saved("destination"), [
      ["x", null],
      ["q", null],
      ["x1", "x"],
      ["q1", "q"],
      ["y", null],
    ]);
    assert.deepEqual(saved("source"), [
      ["p1", null],
      ["b", null],
      ["a", null],
    ]);
  }
});

test("invalid batches never produce an approvable request", async () => {
  for (const operations of [
    [{type: "reparent", context: "source", tabId: "parent", parentId: "child"}],
    [{type: "close", context: "source", tabIds: ["missing"]}],
    [{type: "move", source: "source", destination: "source", all: true}],
    [{type: "close", context: "source", all: true, tabIds: ["parent"]}],
    [{type: "note", context: "source", tabId: "parent", note: "ok", method: "context.import"}],
    [{type: "context.import", context: "source"}],
  ]) {
    const h = harness();
    assert.equal((await h.request("action.prepare", {digest, operations})).ok, false);
    assert.equal(h.storage["actionAccess.v1"], undefined);
  }
});

test("closing all tabs saves an empty context for both live and parked contexts", async () => {
  for (const live of [[], ["source"]]) {
    const h = harness({live});
    const id = await h.prepare([{type: "close", context: "source", all: true}]);
    await h.settings("approve", {id});
    const result = await h.execute(id);
    assert.equal(result.result.state, "succeeded", JSON.stringify(result));
    assert.deepEqual(h.storage["contexts.v1"].source.tabs, []);
  }
});

test("a failure consumes approval and reports completed steps without replaying mutations", async () => {
  const h = harness({live: ["source"]});
  const id = await h.prepare([
    {type: "note", context: "source", tabId: "parent", note: "Changed"},
    {type: "close", context: "source", tabIds: ["child"]},
  ]);
  await h.settings("approve", {id});
  h.fail();
  const result = await h.execute(id);
  assert.equal(result.result.state, "failed");
  assert.equal(result.result.completed, 0);
  assert.match(result.result.error, /partially completed/);
  const writes = h.writes();
  assert.equal((await h.execute(id)).result.state, "failed");
  assert.equal(h.writes(), writes);
});

test("an interrupted execution remains consumed after restart and keeps an authenticated receipt", async () => {
  const h = harness();
  const id = await h.prepare(moveAll);
  h.storage["actionAccess.v1"].state = "running";
  h.expire();
  assert.equal((await h.request("action.prepare", {digest, operations: moveAll})).ok, false);
  await vm.runInContext("recoverActions()", h.sandbox);
  assert.equal((await h.execute(id)).result.state, "interrupted");
  const next = await h.prepare(moveAll);
  assert.notEqual(next, id);
  assert.equal((await h.execute(id)).result.state, "interrupted");
  assert.equal((await h.request("action.status", {id, token})).result.total, 1);
});

test("partial batches report only verified completed steps", async () => {
  const h = harness({live: ["source"]});
  const id = await h.prepare([
    {type: "note", context: "source", tabId: "parent", note: "First completed"},
    {type: "note", context: "source", tabId: "child", note: "Second fails"},
  ]);
  await h.settings("approve", {id});
  h.failAfter(1);
  const result = await h.execute(id);
  assert.equal(result.result.state, "failed");
  assert.equal(result.result.completed, 1);
  assert.equal(h.storage["contexts.v1"].source.tabs[0].note, "First completed");
  assert.equal(h.storage["contexts.v1"].source.tabs[1].note, "");
});

test("preparation freezes branch expansion and exposes exact replacement notes for approval", async () => {
  const h = harness();
  const id = await h.prepare([
    {type: "note", context: "source", tabId: "parent", note: "Replacement"},
    {type: "move", source: "source", destination: "destination", tabIds: ["parent"], includeDescendants: true},
  ]);
  const visible = (await h.settings("status")).result;
  assert.equal(visible.digest, undefined);
  assert.equal(visible.steps[0].before[0].tabs[0].note, "Keep me");
  assert.equal(visible.steps[0].operation.note, "Replacement");
  assert.deepEqual(Array.from(visible.steps[1].operation.tabIds), ["parent", "child"]);
  await h.settings("approve", {id});
  assert.equal((await h.execute(id)).result.state, "succeeded");
  const next = await h.prepare([{type: "note", context: "destination", tabId: "docs", note: "Next batch"}]);
  assert.notEqual(next, id);
  assert.equal((await h.execute(id)).result.state, "succeeded");
  assert.equal(h.storage["contexts.v1"].destination.tabs.length, 3);
});

test("Firefox settings alone can approve requests", async () => {
  const h = harness();
  let listener;
  h.sandbox.browser.runtime.id = "test-extension";
  h.sandbox.browser.runtime.onMessage = {
    addListener: callback => {
      listener = callback;
    },
  };
  const background = readFileSync(join(__dirname, "..", "extension", "background.js"), "utf8");
  const handler = background.slice(
    background.indexOf("browser.runtime.onMessage.addListener"),
    background.indexOf("void serialize(recoverActions)"),
  );
  vm.runInContext(handler, h.sandbox);
  const id = await h.prepare(moveAll);
  for (const sender of [
    {id: "test-extension", url: "https://example.com/options.html"},
    {id: "other-extension", url: "moz-extension://test/options.html"},
    {id: "test-extension", url: "moz-extension://test/sidebar.html"},
  ]) {
    assert.equal((await listener({actionSettings: "approve", id}, sender)).ok, false);
  }
  assert.equal(
    (await listener({actionSettings: "approve", id}, {id: "test-extension", url: "moz-extension://test/options.html"}))
      .ok,
    true,
  );
});

test("approval settings opened from the palette keep the trusted sender restriction", async () => {
  const h = harness();
  let listener;
  h.sandbox.browser.runtime.id = "test-extension";
  h.sandbox.browser.runtime.onMessage = {
    addListener: callback => {
      listener = callback;
    },
  };
  const background = readFileSync(join(__dirname, "..", "extension", "background.js"), "utf8");
  vm.runInContext(
    background.slice(
      background.indexOf("browser.runtime.onMessage.addListener"),
      background.indexOf("void serialize(recoverActions)"),
    ),
    h.sandbox,
  );
  const id = await h.prepare(moveAll);
  const sender = {id: "test-extension", url: "moz-extension://test/options.html#action-heading"};
  assert.equal((await listener({actionSettings: "approve", id}, sender)).ok, true);
  assert.equal((await listener({reviewSettings: "status"}, sender)).ok, true);
  for (const url of [
    "moz-extension://test/sidebar.html#action-heading",
    "moz-extension://test/options.html?untrusted=1#action-heading",
  ]) {
    assert.equal((await listener({actionSettings: "status"}, {...sender, url})).ok, false);
  }
});

test("all-context review access includes future named contexts but excludes unnamed and private windows", async () => {
  const h = harness({live: ["source", "destination"]});
  h.storage["reviewAccess.v1"] = {grant: {digest, contextIds: ["source"], includeTags: false}};
  assert.deepEqual(
    (await h.request("review.tabs", {token})).result.map(c => c.id),
    ["source"],
  );
  h.sandbox.reviewMessage = {reviewSettings: "update", contextIds: ["source"], allContexts: true};
  assert.equal((await vm.runInContext("reviewResult(() => reviewSettings(reviewMessage))", h.sandbox)).ok, true);
  for (const id of ["future", "private"]) {
    h.storage["contexts.v1"][id] = {id, name: id, tabs: [tab(id)]};
    const win = await h.sandbox.browser.windows.create({url: `https://example.com/${id}`});
    await h.sandbox.browser.sessions.setWindowValue(win.id, "context", id);
    const [native] = await h.sandbox.browser.tabs.query({windowId: win.id});
    await h.sandbox.browser.sessions.setTabValue(native.id, "node", tab(id));
    if (id === "private") h.windows.get(win.id).incognito = true;
  }
  await h.sandbox.browser.windows.create({url: "https://example.com/unnamed"});
  assert.deepEqual(
    (await h.request("review.tabs", {token})).result.map(c => c.id),
    ["source", "destination", "future"],
  );
  h.sandbox.reviewMessage = {reviewSettings: "update", contextIds: ["source"], allContexts: false};
  assert.equal((await vm.runInContext("reviewResult(() => reviewSettings(reviewMessage))", h.sandbox)).ok, true);
  assert.deepEqual(
    (await h.request("review.tabs", {token})).result.map(c => c.id),
    ["source"],
  );
});

test("all-context pairing permits an empty selection while selected-context access requires a choice", async () => {
  const h = harness();
  h.storage["reviewAccess.v1"] = {pending: {digest, expiresAt: Date.now() + 60000}};
  h.sandbox.reviewMessage = {reviewSettings: "approve", digest, contextIds: [], allContexts: false};
  assert.equal((await vm.runInContext("reviewResult(() => reviewSettings(reviewMessage))", h.sandbox)).ok, false);
  h.sandbox.reviewMessage.allContexts = true;
  assert.equal((await vm.runInContext("reviewResult(() => reviewSettings(reviewMessage))", h.sandbox)).ok, true);
  assert.equal(h.storage["reviewAccess.v1"].grant.allContexts, true);
  assert.equal((await h.execute("b".repeat(32))).ok, false);
});

test("concurrent duplicate execute requests make exactly one state transition", async () => {
  const h = harness();
  const id = await h.prepare(moveAll);
  await h.settings("approve", {id});
  const results = await Promise.all([h.execute(id), h.execute(id)]);
  assert.deepEqual(
    results.map(r => r.result.state),
    ["succeeded", "succeeded"],
  );
  assert.equal(h.storage["contexts.v1"].destination.tabs.length, 3);
});

test("review and legacy credentials cannot grant write access", async () => {
  const h = harness();
  assert.equal((await h.request("tab.close", {token})).ok, false);
  const id = await h.prepare(moveAll);
  assert.equal((await h.request("action.execute", {id, token, approved: true})).ok, false);
  assert.equal((await h.execute(id)).ok, false);
});

test("event log retains approved action results across proposals without exposing credentials", async () => {
  const h = harness();
  assert.deepEqual(Array.from((await h.settings("history")).result), []);
  const id = await h.prepare(moveAll);
  assert.equal((await h.settings("history")).result.length, 0);
  await h.settings("approve", {id});
  const approved = (await h.settings("history")).result[0];
  assert.equal(approved.state, "approved");
  assert.ok(approved.approvedAt);
  assert.equal(approved.operations[0].type, "move");
  assert.equal(approved.operations[0].context, "Hosting and previews");
  assert.equal(approved.operations[0].destination, "Documentation");
  assert.equal(approved.operations[0].tabs, 2);
  await h.execute(id);
  const next = await h.prepare([{type: "note", context: "destination", tabId: "docs", note: "new"}]);
  let history = (await h.settings("history")).result;
  assert.equal(history.length, 1);
  assert.equal(history[0].id, id);
  assert.equal(history[0].state, "succeeded");
  assert.equal(history[0].completed, 1);
  assert.ok(history[0].finishedAt);
  assert.equal(history[0].operations[0].destination, "Documentation");
  await h.settings("approve", {id: next});
  h.expire();
  history = (await h.settings("history")).result;
  assert.deepEqual(
    Array.from(history, entry => entry.id),
    [next, id],
  );
  assert.equal(history[0].state, "expired");
  const json = JSON.stringify(history);
  assert.equal(json.includes(digest), false);
  assert.equal(json.includes(token), false);
  assert.equal(json.includes('"snapshots"'), false);
});

test("event log supports legacy receipts and preserves partial execution errors", async () => {
  const h = harness({live: ["source"]});
  h.storage["actionReceipts.v1"] = [
    {
      id: "legacy",
      digest,
      state: "succeeded",
      completed: 1,
      total: 1,
      startedAt: "2026-11-20T22:24:09.267Z",
      finishedAt: "2026-11-20T22:24:09.624Z",
    },
  ];
  const id = await h.prepare([
    {type: "note", context: "source", tabId: "parent", note: "first"},
    {type: "note", context: "source", tabId: "child", note: "second"},
  ]);
  await h.settings("approve", {id});
  h.failAfter(1);
  await h.execute(id);
  const history = (await h.settings("history")).result;
  assert.equal(history[0].state, "failed");
  assert.equal(history[0].completed, 1);
  assert.equal(history[0].total, 2);
  assert.match(history[0].error, /partially completed/);
  assert.deepEqual(Object.values(h.storage["actionAnalytics.v1"]), [{"tab.note.set": 1}]);
  assert.equal(history[1].id, "legacy");
  assert.equal(history[1].operations.length, 0);
  assert.equal(history[1].approvedAt, undefined);
});

test("event log page can read history but cannot approve actions or change review grants", async () => {
  const h = harness();
  let listener;
  h.sandbox.browser.runtime.id = "test-extension";
  h.sandbox.browser.runtime.onMessage = {
    addListener: callback => {
      listener = callback;
    },
  };
  const background = readFileSync(join(__dirname, "..", "extension", "background.js"), "utf8");
  vm.runInContext(
    background.slice(
      background.indexOf("browser.runtime.onMessage.addListener"),
      background.indexOf("void serialize(recoverActions)"),
    ),
    h.sandbox,
  );
  const id = await h.prepare(moveAll);
  const sender = {id: "test-extension", url: "moz-extension://test/events.html"};
  assert.equal((await listener({actionSettings: "history"}, sender)).ok, true);
  assert.equal((await listener({actionSettings: "approve", id}, sender)).ok, false);
  assert.equal((await listener({reviewSettings: "update", allContexts: true}, sender)).ok, false);
  assert.equal((await listener({actionSettings: "set-policy", enabled: true}, sender)).ok, false);
  assert.equal(
    (await listener({v: 1, method: "tab.close", params: {windowId: 1, tabIds: ["parent"]}}, sender)).ok,
    false,
  );
  assert.equal((await listener({actionSettings: "history"}, {...sender, id: "other-extension"})).ok, false);
  assert.equal((await h.request("action.history", {token})).ok, false);
});

test("event log can read progress while action execution holds the mutation queue", async () => {
  const h = harness();
  let listener;
  h.sandbox.browser.runtime.id = "test-extension";
  h.sandbox.browser.runtime.onMessage = {
    addListener: callback => {
      listener = callback;
    },
  };
  const background = readFileSync(join(__dirname, "..", "extension", "background.js"), "utf8");
  vm.runInContext(
    background.slice(
      background.indexOf("browser.runtime.onMessage.addListener"),
      background.indexOf("void serialize(recoverActions)"),
    ),
    h.sandbox,
  );
  const id = await h.prepare(moveAll);
  await h.settings("approve", {id});
  let release;
  let started;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const running = new Promise(resolve => {
    started = resolve;
  });
  const originalSet = h.sandbox.browser.storage.local.set;
  h.sandbox.browser.storage.local.set = async values => {
    await originalSet(values);
    if (values["actionAccess.v1"]?.state === "running") {
      started();
      await gate;
    }
  };
  const execution = h.execute(id);
  await running;
  const read = listener({actionSettings: "history"}, {id: "test-extension", url: "moz-extension://test/events.html"});
  const result = await Promise.race([read, new Promise(resolve => setImmediate(() => resolve("blocked")))]);
  release();
  await execution;
  assert.notEqual(result, "blocked");
  assert.equal(result.result[0].state, "running");
});

test("five-minute approval allows any client and retains one execution attempt per request", async () => {
  const h = harness();
  const id = await h.prepare(moveAll);
  await h.settings("approve-window", {scope: "all-clients"});
  const grant = structuredClone(h.storage["actionWindow.v1"]);
  const first = await h.execute(id);
  assert.equal(first.result.state, "succeeded");
  assert.equal(first.result.approvalWindow.id, grant.id);
  assert.equal(first.result.approvalScope, "all-clients");
  assert.equal(first.result.autoApproved, true);
  h.advance(60000);
  const nextToken = "b".repeat(64);
  const nextDigest = require("node:crypto").createHash("sha256").update(nextToken).digest("hex");
  const operations = [{type: "note", context: "destination", tabId: "docs", note: "Bulk edit"}];
  const prepared = await h.request("action.prepare", {digest: nextDigest, operations});
  assert.equal(prepared.result.state, "approved");
  assert.equal(prepared.result.autoApproved, true);
  assert.equal(prepared.result.expiresAt, grant.expiresAt);
  const request = {id: prepared.result.id, token: nextToken};
  assert.equal((await h.request("action.execute", request)).result.state, "succeeded");
  assert.equal((await h.request("action.execute", request)).result.state, "succeeded");
  assert.equal(h.storage["actionWindow.v1"].expiresAt, grant.expiresAt);
  const other = await h.request("action.prepare", {digest: nextDigest, windowToken: "c".repeat(64), operations});
  assert.equal(other.result.state, "approved");
  assert.equal((await h.request("action.execute", {id: other.result.id, token: nextToken})).result.state, "succeeded");
});

test("a global timed window can start before the first request and does not extend on repeated requests", async () => {
  const h = harness();
  assert.equal((await h.settings("window-status")).result, null);
  assert.equal((await h.settings("approve-window", {scope: "all-clients"})).ok, true);
  const grant = structuredClone(h.storage["actionWindow.v1"]);
  assert.equal(grant.scope, "all-clients");
  assert.equal(grant.digest, undefined);
  assert.equal((await h.settings("status")).result, null);
  assert.equal((await h.settings("window-status")).result.id, grant.id);
  const id = await h.prepare(moveAll);
  assert.equal((await h.execute(id)).result.state, "succeeded");
  h.advance(60000);
  assert.equal((await h.settings("approve-window", {scope: "all-clients"})).ok, false);
  assert.equal(h.storage["actionWindow.v1"].expiresAt, grant.expiresAt);
  await h.settings("revoke-window", {windowId: grant.id});
  const next = await h.prepare([{type: "note", context: "destination", tabId: "docs", note: "Requires approval"}]);
  assert.equal(h.storage["actionAccess.v1"].state, "pending");
  assert.equal((await h.execute(next)).ok, false);
});

test("an all-client window expires even when no request has been submitted", async () => {
  const h = harness();
  await h.settings("approve-window", {scope: "all-clients"});
  h.advance(5 * 60 * 1000);
  assert.equal((await h.settings("window-status")).result, null);
  const id = await h.prepare(moveAll);
  assert.equal(h.storage["actionAccess.v1"].state, "pending");
  assert.equal((await h.execute(id)).ok, false);
});

test("legacy client-specific windows are not silently broadened", async () => {
  const h = harness();
  h.storage["actionWindow.v1"] = {id: "1".repeat(32), digest, expiresAt: Date.now() + 300000};
  const reply = await h.request("action.prepare", {digest, operations: moveAll});
  assert.equal(reply.result.state, "pending");
  await h.settings("reject", {id: reply.result.id});
  const valid = await h.request("action.prepare", {digest, windowToken: token, operations: moveAll});
  assert.equal(valid.result.state, "approved");
  assert.equal((await h.execute(valid.result.id)).result.state, "succeeded");
});

test("expiry stops automatic approval and prevents execution after the window", async () => {
  const h = harness();
  const id = await h.prepare(moveAll);
  await h.settings("approve-window", {id});
  h.advance(5 * 60 * 1000);
  assert.equal((await h.execute(id)).ok, false);
  const prepared = await h.request("action.prepare", {digest, windowToken: token, operations: moveAll});
  assert.equal(prepared.result.state, "pending");
  assert.equal(h.storage["contexts.v1"].source.tabs.length, 2);
});

test("revocation invalidates the waiting batch and old window credentials", async () => {
  const h = harness();
  const id = await h.prepare(moveAll);
  await h.settings("approve-window", {id});
  const grant = h.storage["actionWindow.v1"];
  await h.settings("revoke-window", {windowId: grant.id});
  assert.equal((await h.execute(id)).ok, false);
  assert.equal(h.storage["actionAccess.v1"].state, "rejected");
  const prepared = await h.request("action.prepare", {digest, windowToken: token, operations: moveAll});
  assert.equal(prepared.result.state, "pending");
});

test("automatic approval does not bypass stale snapshots or grant read access", async () => {
  const h = harness();
  const id = await h.prepare(moveAll);
  await h.settings("approve-window", {id});
  await h.execute(id);
  const prepared = await h.request("action.prepare", {
    digest,
    windowToken: token,
    operations: [{type: "note", context: "destination", tabId: "docs", note: "Bulk edit"}],
  });
  h.storage["contexts.v1"].destination.tabs[0].note = "Changed externally";
  assert.equal((await h.execute(prepared.result.id)).ok, false);
  assert.equal((await h.request("review.tabs", {token})).ok, false);
});

test("expiry between batch steps preserves verified progress and stops remaining steps", async () => {
  const h = harness({live: ["source"]});
  const id = await h.prepare([
    {type: "note", context: "source", tabId: "parent", note: "First"},
    {type: "note", context: "source", tabId: "child", note: "Second"},
  ]);
  await h.settings("approve-window", {id});
  const original = h.sandbox.browser.sessions.setTabValue;
  let changed = false;
  h.sandbox.browser.sessions.setTabValue = async (...args) => {
    await original(...args);
    if (!changed) {
      changed = true;
      h.advance(5 * 60 * 1000);
    }
  };
  const result = await h.execute(id);
  assert.equal(result.result.state, "failed");
  assert.equal(result.result.completed, 1);
  assert.match(result.result.error, /expired or was revoked/);
  assert.equal(h.storage["contexts.v1"].source.tabs[1].note, "");
});

test("revoke control stops remaining steps while the current operation finishes", async () => {
  const h = harness({live: ["source"]});
  let listener;
  h.sandbox.browser.runtime.id = "test-extension";
  h.sandbox.browser.runtime.onMessage = {
    addListener: callback => {
      listener = callback;
    },
  };
  const background = readFileSync(join(__dirname, "..", "extension", "background.js"), "utf8");
  vm.runInContext(
    background.slice(
      background.indexOf("browser.runtime.onMessage.addListener"),
      background.indexOf("void serialize(recoverActions)"),
    ),
    h.sandbox,
  );
  const id = await h.prepare([
    {type: "note", context: "source", tabId: "parent", note: "First"},
    {type: "note", context: "source", tabId: "child", note: "Second"},
  ]);
  await h.settings("approve-window", {id});
  let release;
  let started;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const operationStarted = new Promise(resolve => {
    started = resolve;
  });
  const original = h.sandbox.browser.sessions.setTabValue;
  let blocked = false;
  h.sandbox.browser.sessions.setTabValue = async (...args) => {
    await original(...args);
    if (!blocked) {
      blocked = true;
      started();
      await gate;
    }
  };
  const execution = h.execute(id);
  await operationStarted;
  const revoked = listener(
    {actionSettings: "revoke-window", windowId: h.storage["actionWindow.v1"].id},
    {id: "test-extension", url: "moz-extension://test/options.html"},
  );
  release();
  const result = await execution;
  assert.equal(result.result.state, "failed");
  assert.equal(result.result.completed, 1);
  assert.equal((await revoked).ok, true);
  assert.equal(h.storage["actionWindow.v1"], undefined);
});

test("approval-free mode is disabled by default and applies to fresh clients and future contexts until switched off", async () => {
  const h = harness();
  assert.equal((await h.settings("policy")).result.enabled, false);
  await h.settings("set-policy", {enabled: true, policyId: null});
  assert.equal((await h.settings("policy")).result.enabled, true);
  const id = await h.prepare(moveAll);
  assert.equal(h.storage["actionAccess.v1"].approvalMode, "unrestricted");
  assert.equal((await h.execute(id)).result.state, "succeeded");
  h.advance(24 * 60 * 60 * 1000);
  h.storage["contexts.v1"].future = {id: "future", name: "Future context", tabs: [tab("future-tab")]};
  const otherToken = "c".repeat(64);
  const otherDigest = require("node:crypto").createHash("sha256").update(otherToken).digest("hex");
  const next = await h.request("action.prepare", {
    digest: otherDigest,
    operations: [{type: "note", context: "Future context", tabId: "future-tab", note: "New client's edit"}],
  });
  assert.equal(next.result.state, "approved");
  assert.equal(next.result.approvalMode, "unrestricted");
  assert.equal((await h.execute(next.result.id)).ok, false);
  assert.equal((await h.request("action.execute", {id: next.result.id, token: otherToken})).result.state, "succeeded");
  assert.equal(h.storage["contexts.v1"].future.tabs[0].note, "New client's edit");
});

test("restoring approvals invalidates waiting unrestricted requests even after the mode is enabled again", async () => {
  const h = harness();
  await h.settings("set-policy", {enabled: true, policyId: null});
  const id = await h.prepare(moveAll);
  const oldPolicy = h.storage["actionPolicy.v2"].id;
  await h.settings("set-policy", {enabled: false, policyId: oldPolicy});
  assert.equal((await h.execute(id)).ok, false);
  assert.equal(h.storage["actionAccess.v1"].state, "rejected");
  const disabledId = h.storage["actionPolicy.v2"].id;
  assert.equal((await h.settings("set-policy", {enabled: true, policyId: oldPolicy})).ok, false);
  await h.settings("set-policy", {enabled: true, policyId: disabledId});
  assert.equal((await h.execute(id)).ok, false);
  const next = await h.prepare(moveAll);
  assert.equal((await h.execute(next)).result.state, "succeeded");
});

test("switching approval-free mode on and off clears timed approval and does not strand its waiting request", async () => {
  const h = harness();
  const id = await h.prepare(moveAll);
  await h.settings("approve-window", {id});
  await h.settings("set-policy", {enabled: true, policyId: null});
  assert.equal(h.storage["actionWindow.v1"], undefined);
  assert.equal(h.storage["actionAccess.v1"].approvalMode, "unrestricted");
  assert.equal((await h.execute(id)).result.state, "succeeded");
  await h.settings("set-policy", {enabled: false, policyId: h.storage["actionPolicy.v2"].id});
  const next = await h.request("action.prepare", {
    digest,
    windowToken: token,
    operations: [{type: "note", context: "destination", tabId: "docs", note: "Needs approval again"}],
  });
  assert.equal(next.result.state, "pending");
});

test("approval-free mode preserves snapshot checks, supported operations, and review access boundaries", async () => {
  const h = harness();
  await h.settings("set-policy", {enabled: true, policyId: null});
  assert.equal(
    (
      await h.request("action.prepare", {
        digest,
        operations: [{type: "open", context: "source", url: "https://example.com"}],
      })
    ).ok,
    false,
  );
  const id = await h.prepare(moveAll);
  h.storage["contexts.v1"].source.tabs[0].note = "External edit";
  assert.equal((await h.execute(id)).ok, false);
  assert.equal(h.storage["contexts.v1"].source.tabs.length, 2);
  assert.equal((await h.request("review.tabs", {token})).ok, false);
  assert.equal((await h.request("action.set-policy", {enabled: true})).ok, false);
});

test("restoring approvals during execution stops subsequent steps", async () => {
  const h = harness({live: ["source"]});
  let listener;
  h.sandbox.browser.runtime.id = "test-extension";
  h.sandbox.browser.runtime.onMessage = {
    addListener: callback => {
      listener = callback;
    },
  };
  const background = readFileSync(join(__dirname, "..", "extension", "background.js"), "utf8");
  vm.runInContext(
    background.slice(
      background.indexOf("browser.runtime.onMessage.addListener"),
      background.indexOf("void serialize(recoverActions)"),
    ),
    h.sandbox,
  );
  await h.settings("set-policy", {enabled: true, policyId: null});
  const id = await h.prepare([
    {type: "note", context: "source", tabId: "parent", note: "First"},
    {type: "note", context: "source", tabId: "child", note: "Second"},
  ]);
  let release;
  let started;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const operationStarted = new Promise(resolve => {
    started = resolve;
  });
  const original = h.sandbox.browser.sessions.setTabValue;
  let blocked = false;
  h.sandbox.browser.sessions.setTabValue = async (...args) => {
    await original(...args);
    if (!blocked) {
      blocked = true;
      started();
      await gate;
    }
  };
  const execution = h.execute(id);
  await operationStarted;
  const restored = listener(
    {actionSettings: "set-policy", enabled: false, policyId: h.storage["actionPolicy.v2"].id},
    {id: "test-extension", url: "moz-extension://test/options.html"},
  );
  release();
  const result = await execution;
  assert.equal(result.result.state, "failed");
  assert.equal(result.result.completed, 1);
  assert.equal((await restored).ok, true);
  assert.equal((await h.settings("policy")).result.enabled, false);
  assert.equal(h.storage["contexts.v1"].source.tabs[1].note, "");
});

test("read-only note permission is explicit, scoped, and revocable without upgrading legacy tag grants", async () => {
  const note = "Private reference\nwork#22\nwork#99\nOther note text";
  const h = harness({live: ["source", "destination"], sourceTabs: [tab("parent", null, {note})]});
  h.storage["reviewAccess.v1"] = {grant: {digest, contextIds: ["source"], includeTags: true}};
  let reply = await h.request("review.tabs", {token});
  assert.equal(reply.result.length, 1);
  assert.equal(reply.result[0].tabs[0].note, undefined);
  assert.deepEqual(reply.result[0].tabs[0].workIssues, [22, 99]);
  h.sandbox.reviewMessage = {reviewSettings: "status"};
  const status = await vm.runInContext("reviewResult(() => reviewSettings(reviewMessage))", h.sandbox);
  assert.equal(status.result.grant.includeNotes, false);
  h.sandbox.reviewMessage = {reviewSettings: "update", contextIds: ["source"], includeNotes: true};
  assert.equal((await vm.runInContext("reviewResult(() => reviewSettings(reviewMessage))", h.sandbox)).ok, true);
  reply = await h.request("review.tabs", {token});
  assert.equal(reply.result.length, 1);
  assert.equal(reply.result[0].tabs[0].note, note);
  h.sandbox.reviewMessage.includeNotes = false;
  await vm.runInContext("reviewResult(() => reviewSettings(reviewMessage))", h.sandbox);
  reply = await h.request("review.tabs", {token});
  assert.equal(reply.result[0].tabs[0].note, undefined);
  assert.equal(reply.result[0].tabs[0].workIssues, undefined);
  h.sandbox.reviewMessage.includeNotes = "true";
  assert.equal((await vm.runInContext("reviewResult(() => reviewSettings(reviewMessage))", h.sandbox)).ok, false);
});

test("large note exports fail clearly before exceeding native message limits", async () => {
  const h = harness({
    live: ["source"],
    sourceTabs: Array.from({length: 100}, (_, index) => tab(`tab-${index}`, null, {note: "n".repeat(10000)})),
  });
  h.storage["reviewAccess.v1"] = {grant: {digest, contextIds: ["source"], includeNotes: true}};
  const reply = await h.request("review.tabs", {token});
  assert.equal(reply.ok, false);
  assert.match(reply.error, /Select fewer contexts, or turn off access to saved contexts or notes/);
});

test("search closes a saved parent without opening its context and preserves its children", async () => {
  const h = harness({
    sourceTabs: [
      tab("root"),
      tab("parent", "root", {active: true}),
      tab("child", "parent", {note: "Preserve this", openedAt: 123}),
    ],
  });
  h.sandbox.params = {contextId: "source", windowId: null, tabIds: ["parent"]};
  const result = await vm.runInContext('dispatch({v: 1, method: "tab.close", params})', h.sandbox);
  assert.equal(result.closed, 1);
  assert.equal(h.windows.size, 0);
  const saved = h.storage["contexts.v1"].source.tabs;
  assert.deepEqual(
    saved.map(t => [t.id, t.parentId, t.active]),
    [
      ["root", null, true],
      ["child", "root", false],
    ],
  );
  assert.equal(saved[1].note, "Preserve this");
  assert.equal(saved[1].openedAt, 123);
});

test("search removes the final saved tab and keeps an empty context", async () => {
  const h = harness({sourceTabs: [tab("last")]});
  h.sandbox.params = {contextId: "source", windowId: null, tabIds: ["last"]};
  await vm.runInContext('dispatch({v: 1, method: "tab.close", params})', h.sandbox);
  assert.deepEqual(h.storage["contexts.v1"].source.tabs, []);
  assert.equal(h.windows.size, 0);
});

test("search resolves the current context window instead of using its stale window ID", async () => {
  const h = harness({live: ["source"], sourceTabs: [tab("last")]});
  h.sandbox.params = {contextId: "source", windowId: null, tabIds: ["last"]};
  const result = await vm.runInContext('dispatch({v: 1, method: "tab.close", params})', h.sandbox);
  assert.equal(result.closed, 1);
  assert.equal(h.tabs.size, 0);
  assert.deepEqual(
    h.storage["contexts.v1"].source.tabs.map(({id}) => id),
    ["last"],
    "the saved tabs stay (#212)",
  );
});

test("search can close a context that was parked after the search results loaded", async () => {
  const h = harness();
  h.sandbox.params = {contextId: "source", windowId: 999, tabIds: ["parent"]};
  const result = await vm.runInContext('dispatch({v: 1, method: "tab.close", params})', h.sandbox);
  assert.equal(result.closed, 1);
  assert.deepEqual(
    h.storage["contexts.v1"].source.tabs.map(t => [t.id, t.parentId]),
    [["child", null]],
  );
  assert.equal(h.windows.size, 0);
});

for (const {follow, parked, active, expected} of [
  {parked: false, active: "child", expected: "docs"},
  {follow: true, parked: false, active: "child", expected: "child"},
  {follow: true, parked: true, active: "other", expected: "parent"},
]) {
  test(`interactive move follows preference ${follow ?? "unset"} with active tab ${active}`, async () => {
    const h = harness({
      live: parked ? ["source"] : ["source", "destination"],
      sourceTabs: ["parent", "child", "other"].map(id => tab(id, null, {active: id === active})),
      destinationTabs: [tab("docs", null, {active: true})],
    });
    if (follow !== undefined) h.storage["followMovedTabs.v1"] = follow;
    const focused = [];
    h.sandbox.browser.windows.update = async (id, options) => {
      if (options.focused) focused.push(id);
    };
    const source = [...h.windows.values()].find(win => win.contextId === "source");
    h.sandbox.params = {windowId: source.id, contextId: "destination", tabIds: ["parent", "child"]};
    const result = await vm.runInContext('dispatch({v: 1, method: "tab.move", params})', h.sandbox);
    assert.equal(result.moved, 2);
    assert.deepEqual(focused, follow ? [result.windowId] : []);
    assert.equal(h.storage["contexts.v1"].destination.tabs.find(tab => tab.active).id, expected);
  });
}

test("permanent deletion checks the saved count and open windows and forgets empty contexts", async () => {
  const h = harness({live: ["source"], destinationTabs: []});
  h.storage["contextUsage.v1"] = {source: 10, destination: 20};
  const remove = (contextId, expectedTabs) => {
    h.sandbox.params = {contextId, expectedTabs};
    return vm.runInContext('dispatch({v: 1, method: "context.delete", params})', h.sandbox);
  };
  const drafts = ["note:context:destination", "archive:context:destination", "note:context:source", "name:tab:other"];
  vm.runInContext("removedDrafts = []; Drafts.remove = key => removedDrafts.push(key);", h.sandbox);
  await assert.rejects(remove("source", 2), /Park the context/);
  await assert.rejects(remove("destination", 1), /count changed/);
  assert.equal(h.sandbox.removedDrafts.length, 0);
  await remove("destination", 0);
  assert.deepEqual(
    drafts.map(key => h.sandbox.removedDrafts.includes(key)),
    [true, true, false, false],
    "a draft for a deleted context goes too",
  );
  assert.deepEqual(Object.keys(h.storage["contexts.v1"]), ["source"]);
  assert.deepEqual(h.storage["contextUsage.v1"], {source: 10});
  h.windows.set(99, {id: 99, type: "normal", contextId: "destination"});
  const restored = await vm.runInContext("openWindows()", h.sandbox);
  assert.equal(restored.find(win => win.id === 99).contextId, null);
});

test("read-only titles never repeat the stripped query string or fragment", async () => {
  const secret = "https://example.com/reset?token=SECRET#frag";
  const h = harness({
    live: ["source"],
    sourceTabs: [
      tab("echo", null, {url: secret, title: "example.com/reset?token=SECRET#frag"}),
      tab("decoded", null, {url: "https://example.com/q?name=caf%C3%A9", title: "https://example.com/q?name=café"}),
      tab("untitled", null, {url: "https://example.com/doc?key=SECRET", title: ""}),
      tab("truncated", null, {url: "https://example.com/reset?token=SECRET", title: "example.com/reset?tok…"}),
      tab("fragment", null, {url: "https://example.com/app#access_token=SECRET", title: "App #access_token=SECRET"}),
      tab("normal", null, {url: "https://example.com/page?utm=1", title: "Normal page"}),
    ],
  });
  h.storage["reviewAccess.v1"] = {grant: {digest, contextIds: ["source"]}};
  const reply = await h.request("review.tabs", {token});
  assert.equal(reply.ok, true, reply.error);
  const titles = Object.fromEntries(reply.result[0].tabs.map(item => [item.id, item.title]));
  assert.deepEqual(titles, {
    echo: "https://example.com/reset",
    decoded: "https://example.com/q",
    untitled: "https://example.com/doc",
    truncated: "https://example.com/reset",
    fragment: "https://example.com/app",
    normal: "Normal page",
  });
  assert.doesNotMatch(JSON.stringify(reply), /SECRET|caf/);
});

test("an unrelated local file tab no longer blocks a move, and unpaired clients never see it", async () => {
  const h = harness({
    sourceTabs: [
      tab("parent", null, {active: true}),
      tab("child", "parent"),
      tab("local", null, {url: "file:///Users/me/salary-2025.pdf", title: "salary-2025.pdf"}),
    ],
  });
  const reply = await h.request("action.prepare", {
    digest,
    operations: [
      {type: "move", source: "source", destination: "destination", tabIds: ["parent"], includeDescendants: true},
    ],
  });
  assert.equal(reply.ok, true, reply.error);
  assert.doesNotMatch(JSON.stringify(reply), /salary|file:/);
  const id = reply.result.id;
  assert.equal((await h.settings("approve", {id})).ok, true);
  const executed = await h.execute(id);
  assert.equal(executed.result?.state, "succeeded", executed.error);
  assert.deepEqual(
    h.storage["contexts.v1"].source.tabs.map(tab => [tab.id, tab.url]),
    [["local", "file:///Users/me/salary-2025.pdf"]],
  );
});

test("closing a live parent shows its children under the nearest surviving ancestor and keeps their parent", async () => {
  const h = harness({
    live: ["source"],
    sourceTabs: [
      tab("root", null, {active: true}),
      tab("parent", "root"),
      tab("child", "parent"),
      tab("leaf", "child"),
    ],
  });
  const source = [...h.windows.values()].find(win => win.contextId === "source");
  h.sandbox.params = {windowId: source.id, tabIds: ["parent"]};
  const result = await vm.runInContext('dispatch({v: 1, method: "tab.close", params})', h.sandbox);
  assert.equal(result.closed, 1);
  h.sandbox.params = {windowId: source.id};
  const rows = await vm.runInContext('dispatch({v: 1, method: "tree.get", params})', h.sandbox);
  assert.deepEqual(
    rows.map(row => [row.id, row.parentId]),
    [
      ["root", null],
      ["child", "root"],
      ["leaf", "child"],
    ],
  );
  const child = [...h.tabs.values()].find(t => t.metadata.id === "child");
  assert.equal(child.metadata.parentId, "parent", "the child rejoins its parent if Firefox reopens it");
});

test("a closed live branch can be undone into its original position and parents", async () => {
  const h = harness({
    live: ["source"],
    sourceTabs: [
      tab("root", null, {active: true}),
      tab("parent", "root"),
      tab("child", "parent"),
      tab("after", "root"),
    ],
  });
  const source = [...h.windows.values()].find(win => win.contextId === "source");
  h.sandbox.params = {windowId: source.id, tabIds: ["parent"], includeDescendants: true};
  assert.equal((await vm.runInContext('dispatch({v: 1, method: "tab.close", params})', h.sandbox)).closed, 2);
  const restored = await vm.runInContext('dispatch({v: 1, method: "branch.undo"})', h.sandbox);
  assert.equal(restored.restored, 2);
  const nodes = [...h.tabs.values()].sort((a, b) => a.index - b.index).map(t => [t.metadata.id, t.metadata.parentId]);
  assert.deepEqual(nodes, [
    ["root", null],
    ["parent", "root"],
    ["child", "parent"],
    ["after", "root"],
  ]);
});

test("read-only export attaches web tabs under a hidden page to the nearest exported ancestor", async () => {
  const h = harness({
    live: ["source"],
    sourceTabs: [tab("parent"), tab("local", "parent", {url: "about:blank"}), tab("child", "local")],
  });
  h.storage["reviewAccess.v1"] = {grant: {digest, contextIds: ["source"]}};
  const [context] = (await h.request("review.tabs", {token})).result;
  assert.deepEqual(
    context.tabs.map(t => [t.id, t.parentId]),
    [
      ["parent", null],
      ["child", "parent"],
    ],
  );
});

test("contextTabTree reads open contexts from their window and parked contexts from saved tabs", async () => {
  const h = harness({live: ["source"]});
  const source = [...h.windows.values()].find(win => win.contextId === "source");
  const open = await vm.runInContext('contextTabTree({contextId: "source", windowId: 999})', h.sandbox);
  assert.equal(open.windowId, source.id);
  assert.equal(open.context.name, "Hosting and previews");
  assert.deepEqual(
    open.tabs.map(t => [t.id, t.parentId, typeof t.tabId]),
    [
      ["parent", null, "number"],
      ["child", "parent", "number"],
    ],
  );
  const parked = await vm.runInContext('contextTabTree({contextId: "destination"})', h.sandbox);
  assert.equal(parked.windowId, null);
  assert.equal(parked.tabs, parked.items.destination.tabs);
  const unnamed = await h.sandbox.browser.windows.create({url: "https://example.com/loose"});
  h.sandbox.unnamed = unnamed.id;
  const loose = await vm.runInContext("contextTabTree({windowId: unnamed}, false)", h.sandbox);
  assert.equal(loose.context, null);
  assert.equal(loose.windowId, unnamed.id);
  assert.equal(loose.tabs[0].url, "https://example.com/loose");
  assert.equal(h.writes(), 0);
  await assert.rejects(vm.runInContext('contextTabTree({contextId: "missing"})', h.sandbox), /Context not found/);
});

test("tab notes read and write through the open window or the parked context", async () => {
  const h = harness({live: ["source"]});
  const note = (contextId, tabId, text) => {
    h.sandbox.params = {contextId, tabId, ...(text === undefined ? {} : {note: text})};
    return vm.runInContext(
      `dispatch({v: 1, method: "tab.note.${text === undefined ? "get" : "set"}", params})`,
      h.sandbox,
    );
  };
  assert.equal((await note("source", "parent")).note, "Keep me");
  await note("source", "child", "Live note");
  assert.equal([...h.tabs.values()].find(t => t.metadata.id === "child").metadata.note, "Live note");
  assert.equal(h.storage["contexts.v1"].source.tabs[1].note, "");
  await note("destination", "docs", "Parked note");
  assert.equal(h.storage["contexts.v1"].destination.tabs[0].note, "Parked note");
  assert.equal((await note("destination", "docs")).note, "Parked note");
  await assert.rejects(note("destination", "missing"), /no longer exists/);
});

test("contextTabTree rejects a request with neither a context ID nor a window ID", async () => {
  const h = harness();
  await assert.rejects(vm.runInContext("contextTabTree({windowId: null})", h.sandbox), /context ID or a window ID/);
});
