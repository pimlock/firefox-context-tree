"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {webcrypto} = require("node:crypto");
const {join} = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const token = "a".repeat(64);
const digest = require("node:crypto").createHash("sha256").update(token).digest("hex");

function tab(id, parentId = null, extra = {}) {
  return {id, parentId, url: `https://example.com/${id}`, title: id, note: "", folded: false,
    label: null, openedAt: null, lastUsedAt: null, pinned: false, cookieStoreId: "firefox-default", ...extra};
}

function harness({live = [], sourceTabs, destinationTabs} = {}) {
  const storage = {"contexts.v1": {
    source: {id: "source", name: "Hosting and previews", tabs: sourceTabs ?? [tab("parent", null, {note: "Keep me"}), tab("child", "parent")]},
    destination: {id: "destination", name: "Documentation", tabs: destinationTabs ?? [tab("docs")]},
  }};
  const windows = new Map();
  const tabs = new Map();
  let sequence = 0;
  let writes = 0;
  let failMutation = false;
  let remainingWrites = Infinity;
  let failBinding = false;
  const clone = value => structuredClone(value);
  const windowTabs = id => [...tabs.values()].filter(tab => tab.windowId === id).sort((a, b) => a.index - b.index);
  function insert(id, options) {
    const current = windowTabs(id);
    const index = options.index === undefined || options.index < 0 ? current.length : options.index;
    for (const tab of current) if (tab.index >= index) tab.index++;
    const item = {windowId: id, url: "about:blank", title: "Blank", pinned: false,
      active: false, cookieStoreId: "firefox-default", ...options, id: ++sequence, index};
    tabs.set(item.id, item);
    return clone(item);
  }
  const browser = {
    storage: {local: {
      get: async key => ({[key]: clone(storage[key])}),
      set: async values => { Object.assign(storage, clone(values)); },
      remove: async key => { delete storage[key]; },
    }},
    sessions: {
      getWindowValue: async id => windows.get(id)?.contextId,
      setWindowValue: async (id, key, value) => {
        if (failBinding) throw new Error("Simulated context binding failure");
        windows.get(id).contextId = value;
      },
      getTabValue: async id => clone(tabs.get(id)?.metadata),
      setTabValue: async (id, key, value) => {
        if (failMutation || --remainingWrites < 0) throw new Error("Simulated session write failure");
        writes++;
        tabs.get(id).metadata = clone(value);
      },
    },
    windows: {
      getAll: async () => [...windows.values()].map(clone),
      get: async id => { if (!windows.has(id)) throw new Error("No window"); return clone(windows.get(id)); },
      create: async options => {
        const win = {id: ++sequence, incognito: false, focused: options.focused ?? false};
        windows.set(win.id, win);
        insert(win.id, {url: options.url ?? "about:blank", active: true});
        return clone(win);
      },
      remove: async id => { for (const tab of windowTabs(id)) tabs.delete(tab.id); windows.delete(id); },
      update: async () => {},
    },
    tabs: {
      query: async ({windowId}) => windowTabs(windowId).map(clone),
      create: async options => insert(options.windowId, options),
      remove: async ids => {
        for (const id of Array.isArray(ids) ? ids : [ids]) {
          const win = tabs.get(id)?.windowId;
          tabs.delete(id);
          if (win && !windowTabs(win).length) windows.delete(win);
          else windowTabs(win).forEach((tab, index) => { tab.index = index; });
        }
      },
      update: async (id, options) => {
        const t = tabs.get(id);
        if (options.active) for (const other of windowTabs(t.windowId)) other.active = false;
        Object.assign(t, options);
        return clone(t);
      },
      move: async (id, {windowId, index}) => {
        const t = tabs.get(id);
        tabs.delete(id);
        const native = insert(windowId, {...t, windowId, index});
        tabs.delete(native.id);
        tabs.set(id, {...native, id});
        return clone(tabs.get(id));
      },
    },
    runtime: {getURL: path => `moz-extension://test/${path}`},
  };
  for (const name of live) {
    const win = {id: ++sequence, incognito: false, contextId: name};
    windows.set(win.id, win);
    for (const item of storage["contexts.v1"][name].tabs) {
      const native = insert(win.id, item);
      tabs.get(native.id).metadata = clone(item);
    }
  }
  const sandbox = vm.createContext({browser, crypto: webcrypto, TextEncoder, URL, structuredClone, console});
  const root = join(__dirname, "..", "extension");
  const background = readFileSync(join(root, "background.js"), "utf8").split("browser.tabs.onCreated.addListener")[0];
  for (const source of [background, ...["move.js", "review-access.js", "action-access.js"].map(file => readFileSync(join(root, file), "utf8"))]) {
    vm.runInContext(source, sandbox);
  }
  async function request(method, params = {}) {
    sandbox.input = {v: 2, method, ...params};
    return JSON.parse(JSON.stringify(await vm.runInContext("reviewRequest(input)", sandbox)));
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
  return {storage, windows, tabs, sandbox, request, settings, prepare,
    writes: () => writes, fail: () => { failMutation = true; },
    failAfter: count => { remainingWrites = count; },
    failBinding: () => { failBinding = true; },
    execute: id => request("action.execute", {id, token}),
    expire: () => { storage["actionAccess.v1"].expiresAt = Date.now() - 1; }};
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
  assert.deepEqual(h.storage["contexts.v1"].destination.tabs.map(t => [t.id, t.parentId, t.note]),
    [["docs", null, ""], ["parent", null, "Keep me"], ["child", "parent", ""]]);
  assert.equal((await h.execute(id)).result.state, "succeeded");
  assert.equal(h.storage["contexts.v1"].destination.tabs.length, 3);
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
    assert.equal([...h.windows.values()].some(w => w.contextId === "source"), false);
    assert.equal([...h.windows.values()].some(w => w.contextId === "destination"), live.includes("destination"));
    if (live.includes("destination")) for (const id of originalNativeIds) assert.ok(h.tabs.has(id));
  });
}

test("moving live tabs into an empty parked destination preserves tabs and removes temporary placeholders", async () => {
  const h = harness({live: ["source"], destinationTabs: []});
  const id = await h.prepare(moveAll);
  await h.settings("approve", {id});
  const result = await h.execute(id);
  assert.equal(result.result.state, "succeeded", JSON.stringify(result));
  assert.deepEqual(h.storage["contexts.v1"].source.tabs, []);
  assert.deepEqual(h.storage["contexts.v1"].destination.tabs.map(t => t.id), ["parent", "child"]);
  assert.equal([...h.windows.values()].some(w => w.contextId === "destination"), false);
});

test("overlong notes are rejected before approval for live and parked contexts", async () => {
  for (const live of [[], ["source"]]) {
    const h = harness({live});
    const reply = await h.request("action.prepare", {digest, operations: [
      {type: "note", context: "source", tabId: "parent", note: "n".repeat(10001)},
    ]});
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
  h.sandbox.browser.runtime.onMessage = {addListener: callback => { listener = callback; }};
  const background = readFileSync(join(__dirname, "..", "extension", "background.js"), "utf8");
  const handler = background.slice(background.indexOf("browser.runtime.onMessage.addListener"), background.indexOf("void serialize(recoverActions)"));
  vm.runInContext(handler, h.sandbox);
  const id = await h.prepare(moveAll);
  for (const sender of [
    {id: "test-extension", url: "https://example.com/options.html"},
    {id: "other-extension", url: "moz-extension://test/options.html"},
    {id: "test-extension", url: "moz-extension://test/sidebar.html"},
  ]) {
    assert.equal((await listener({actionSettings: "approve", id}, sender)).ok, false);
  }
  assert.equal((await listener({actionSettings: "approve", id}, {id: "test-extension", url: "moz-extension://test/options.html"})).ok, true);
});

test("approval settings opened from the palette keep the trusted sender restriction", async () => {
  const h = harness();
  let listener;
  h.sandbox.browser.runtime.id = "test-extension";
  h.sandbox.browser.runtime.onMessage = {addListener: callback => { listener = callback; }};
  const background = readFileSync(join(__dirname, "..", "extension", "background.js"), "utf8");
  vm.runInContext(background.slice(background.indexOf("browser.runtime.onMessage.addListener"), background.indexOf("void serialize(recoverActions)")), h.sandbox);
  const id = await h.prepare(moveAll);
  const sender = {id: "test-extension", url: "moz-extension://test/options.html#action-heading"};
  assert.equal((await listener({actionSettings: "approve", id}, sender)).ok, true);
  assert.equal((await listener({reviewSettings: "status"}, sender)).ok, true);
  for (const url of ["moz-extension://test/sidebar.html#action-heading", "moz-extension://test/options.html?untrusted=1#action-heading"]) {
    assert.equal((await listener({actionSettings: "status"}, {...sender, url})).ok, false);
  }
});

test("all-context review access includes future named contexts but excludes unnamed and private windows", async () => {
  const h = harness({live: ["source", "destination"]});
  h.storage["reviewAccess.v1"] = {grant: {digest, contextIds: ["source"], includeTags: false}};
  assert.deepEqual((await h.request("review.tabs", {token})).result.map(c => c.id), ["source"]);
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
  assert.deepEqual((await h.request("review.tabs", {token})).result.map(c => c.id), ["source", "destination", "future"]);
  h.sandbox.reviewMessage = {reviewSettings: "update", contextIds: ["source"], allContexts: false};
  assert.equal((await vm.runInContext("reviewResult(() => reviewSettings(reviewMessage))", h.sandbox)).ok, true);
  assert.deepEqual((await h.request("review.tabs", {token})).result.map(c => c.id), ["source"]);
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
  assert.deepEqual(results.map(r => r.result.state), ["succeeded", "succeeded"]);
  assert.equal(h.storage["contexts.v1"].destination.tabs.length, 3);
});

test("review and legacy credentials cannot grant write access", async () => {
  const h = harness();
  assert.equal((await h.request("tab.close", {token})).ok, false);
  const id = await h.prepare(moveAll);
  assert.equal((await h.request("action.execute", {id, token, approved: true})).ok, false);
  assert.equal((await h.execute(id)).ok, false);
});
