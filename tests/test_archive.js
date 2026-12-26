"use strict";

// Archived contexts (archive.js): out of every list, found and restored on the Archive page, and archived by clients.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, settle, tab} = require("./helpers/firefox");
const {connectHost} = require("./helpers/native");

const contexts = () => ({
  trip: {
    id: "trip",
    name: "Trip",
    note: "Spain",
    tabs: [
      tab("t1", null, {title: "Hotels", url: "https://example.com/hotels", note: "book soon"}),
      tab("t2", "t1", {title: "Madrid", url: "https://example.com/madrid"}),
    ],
  },
  work: {id: "work", name: "Work", tabs: [tab("w1", null, {title: "Board", url: "https://example.com/board"})]},
});

async function setup(live = ["work"]) {
  const firefox = createFirefox({contexts: contexts(), live});
  const h = loadBackground(firefox);
  await h.idle();
  const ok = async (method, params) => {
    const reply = await h.request(method, params);
    assert.equal(reply.ok, true, reply.error);
    return structuredClone(reply.result);
  };
  const windowOf = async id => (await ok("window.list")).find(({contextId}) => contextId === id)?.id;
  return {firefox, h, ok, windowOf, names: async () => (await ok("context.list")).map(({name}) => name)};
}

test("a parked context leaves every list and comes back whole", async () => {
  const {firefox, ok, names} = await setup();
  const before = structuredClone(firefox.storage["contexts.v1"].trip);
  await ok("context.archive", {contextId: "trip", note: "Spain in May"});
  assert.deepEqual(await names(), ["Work"]);
  const windowId = [...firefox.windows.keys()][0];
  const tabs = await ok("palette.tabs", {windowId, all: true});
  assert.equal(
    tabs.some(({contextId}) => contextId === "trip"),
    false,
  );

  const [archived] = await ok("archive.list");
  assert.equal(archived.note, "Spain in May");
  assert.ok(archived.archivedAt > 0);
  assert.deepEqual(
    archived.tabs.map(({title, parentId, note}) => [title, parentId, note]),
    [
      ["Hotels", null, "book soon"],
      ["Madrid", "t1", ""],
    ],
  );

  assert.deepEqual(await ok("archive.restore", {contextId: "trip"}), {id: "trip", name: "Trip"});
  assert.deepEqual(structuredClone(firefox.storage["contexts.v1"].trip), {...before, note: "Spain in May"});
  assert.deepEqual(await ok("archive.list"), []);
});

test("archiving an open context saves its tabs and closes its window; restoring can open it again", async () => {
  const {firefox, ok, windowOf} = await setup();
  const windowId = await windowOf("work");
  await ok("context.archive", {contextId: "work"});
  assert.equal(firefox.windows.has(windowId), false);
  assert.equal((await ok("archive.list"))[0].tabs[0].title, "Board");
  await ok("archive.restore", {contextId: "work", open: true});
  assert.ok(await windowOf("work"));
});

test("a restored context gets a free name, and its name can be used while it is archived", async () => {
  const {ok, names} = await setup();
  await ok("context.archive", {contextId: "trip"});
  await ok("context.rename", {contextId: "work", name: "trip"});
  assert.equal((await ok("archive.restore", {contextId: "trip"})).name, "Trip (2)");
  assert.deepEqual((await names()).sort(), ["Trip (2)", "trip"]);
});

test("a window that Firefox brought back does not take a restored context's place", async () => {
  const {firefox, windowOf, ok} = await setup();
  const windowId = await windowOf("work");
  await ok("context.archive", {contextId: "trip"});
  await firefox.browser.sessions.setWindowValue(windowId, "context", "trip");
  await ok("archive.restore", {contextId: "trip"});
  assert.equal((await ok("context.list")).find(({id}) => id === "trip").windowId, null);
});

test("an archived tab opens on its own, and deleting from the archive is final", async () => {
  const {firefox, h, windowOf, ok} = await setup();
  await ok("context.archive", {contextId: "trip"});
  const windowId = await windowOf("work");
  await ok("archive.tab.open", {contextId: "trip", tabId: "t2", windowId});
  assert.ok((await firefox.browser.tabs.query({windowId})).some(({url}) => url === "https://example.com/madrid"));
  assert.equal((await ok("archive.list"))[0].tabs.length, 2);
  await ok("archive.delete", {contextId: "trip"});
  assert.deepEqual(await ok("archive.list"), []);
  assert.equal((await h.request("archive.restore", {contextId: "trip"})).code, "archivedContextNotFound");
});

async function withClient(autoApprove, scopes = {}) {
  const s = await setup();
  await settle();
  const host = await connectHost(s.firefox, s.h);
  const settings = async (apiSettings, params = {}) => {
    const reply = await s.h.message("options.html", {apiSettings, ...params});
    assert.equal(reply.ok, true, reply.error);
    return reply.result;
  };
  const client = host.client("Agent", {write: true});
  await client.pair();
  const [{id: clientId}] = (await settings("status")).clients;
  await settings("approve-pairing", {
    clientId,
    scopes: {allContexts: true, contextIds: [], notes: true, parked: true, write: true, ...scopes},
    autoApprove,
  });
  let key = 0;
  const submit = operations =>
    client.call("action.submit", {operations, idempotencyKey: String(++key).padStart(32, "0")});
  return {...s, client, settings, submit};
}

test("a client that may close tabs without asking may archive, and then no longer sees the context", async () => {
  const {ok, client, submit} = await withClient(["close"]);
  const reply = await submit([
    {type: "archive", context: "Trip"},
    {type: "archive", context: "Work"},
  ]);
  assert.equal(reply.result.state, "succeeded", JSON.stringify(reply));
  assert.deepEqual(
    reply.result.operations.map(({type, context}) => [type, context.name]),
    [
      ["archive", "Trip"],
      ["archive", "Work"],
    ],
  );
  assert.equal((await ok("archive.list")).length, 2);
  assert.deepEqual((await client.call("context.list", {})).result.contexts, []);
  assert.equal((await client.call("context.get", {context: "Trip"})).error.code, "not_found");
});

test("archiving with a note also needs the note permission, and waits for the user without it", async () => {
  const {ok, settings, submit} = await withClient(["close"]);
  const reply = await submit([{type: "archive", context: "Trip", note: "Later"}]);
  assert.equal(reply.result.state, "pending");
  assert.deepEqual(await ok("archive.list"), []);
  await settings("approve-action", {actionId: reply.result.actionId});
  assert.equal((await ok("archive.list"))[0].note, "Later");

  const blind = await withClient(["close"], {notes: false});
  assert.equal((await blind.submit([{type: "archive", context: "Trip", note: "x"}])).error.code, "forbidden");
});

test("a client cannot archive a context whose older window lacks saved tabs, only the user can (#423)", async () => {
  // The window is older than what is saved: another one saved the context since, with one more tab.
  const age = ({firefox, h}) => {
    const {work} = firefox.storage["contexts.v1"];
    work.savedAt = "2030-01-01T00:00:00.000Z";
    work.window = {name: "another window", savedAt: work.savedAt};
    work.tabs.push(tab("w2", null, {title: "Later", url: "https://example.com/later"}));
    [...firefox.windows.values()].find(win => win.contextId === "work").values.contextWindow = ["this window"];
    h.run("savedWindows.clear()");
  };
  const asked = await withClient(["close"]);
  age(asked);
  const before = structuredClone(asked.firefox.storage["contexts.v1"]);
  const refused = await asked.submit([
    {type: "archive", context: "Trip"},
    {type: "archive", context: "Work"},
  ]);
  assert.equal(refused.error.code, "conflict");
  assert.match(refused.error.message, /would be removed from the context: 1\./);
  assert.deepEqual(asked.firefox.storage["contexts.v1"], before, "nothing in the batch ran");

  // The same when the window became an older one after the user was asked.
  const waits = await withClient([]);
  const {result} = await waits.submit([{type: "archive", context: "Work", note: "Done"}]);
  assert.equal(result.state, "pending");
  age(waits);
  const reply = await waits.settings("approve-action", {actionId: result.actionId});
  assert.notEqual(reply.result?.state, "succeeded");
  assert.deepEqual(await waits.ok("archive.list"), []);
  assert.deepEqual(
    waits.firefox.storage["contexts.v1"].work.tabs.map(({id}) => id),
    ["w1", "w2"],
  );
});

test("a client's archive closes every window of the context, and the request says so (#466)", async () => {
  const h = await withClient([]);
  const {firefox} = h;
  const other = tab("w2", null, {title: "Other", url: "https://example.com/other", active: true});
  const {windowId} = firefox.openWindow([{url: other.url, title: other.title, active: true, metadata: other}], {
    contextId: "work",
  });
  const {result} = await h.submit([
    {type: "archive", context: "Trip"},
    {type: "archive", context: "Work"},
  ]);
  const [action] = (await h.settings("status")).actions;
  assert.deepEqual(
    action.steps.map(({windows}) => windows),
    [undefined, 2],
  );
  const reply = await h.settings("approve-action", {actionId: result.actionId});
  assert.equal(reply.state, "succeeded", JSON.stringify(reply));
  assert.equal(firefox.windows.has(windowId), false);
  const work = (await h.ok("archive.list")).find(({id}) => id === "work");
  assert.deepEqual(work.tabs.map(({id}) => id).sort(), ["w1", "w2"]);
});

test("a batch cannot go on with a context it archived", async () => {
  const {submit, names} = await withClient(["move", "close"]);
  const reply = await submit([
    {type: "archive", context: "Trip"},
    {type: "move", source: "Work", destination: "Trip", all: true},
  ]);
  assert.match(reply.error.message, /after archiving/);
  assert.deepEqual((await names()).sort(), ["Trip", "Work"]);
});
