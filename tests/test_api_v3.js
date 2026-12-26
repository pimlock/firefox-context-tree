"use strict";

// Protocol 3 of the local API, driven through native messaging the way the context-tree host relays a client:
// pairing approved in Settings, scoped reads, batches that run when auto-approved or when approved in Firefox.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, settle, tab} = require("./helpers/firefox");
const {connectHost, schemaErrors} = require("./helpers/native");

const ALL = {allContexts: true, contextIds: [], notes: true, parked: true, write: true};

async function harness({contexts, live = ["reviews"], sortsStoredKeys = false} = {}) {
  const firefox = createFirefox({
    sortsStoredKeys,
    live,
    contexts: contexts ?? {
      reviews: {
        id: "reviews",
        name: "PR reviews",
        tabs: [
          tab("t1", null, {title: "Fix login", url: "https://example.com/pull/12?tab=files#top", note: "work#12"}),
          tab("t2", "t1", {title: "Diff", url: "https://example.com/pull/12/files"}),
          tab("t3", null, {title: "Merged", url: "https://example.com/pull/9"}),
          tab("local", "t3", {title: "Local file", url: "file:///Users/me/secret.txt"}),
        ],
      },
      trip: {id: "trip", name: "Trip", tabs: [tab("p1", null, {title: "Flights", url: "https://example.org/fly"})]},
    },
  });
  const h = loadBackground(firefox);
  await h.idle();
  await settle();
  const host = await connectHost(firefox, h);
  const settings = async (apiSettings, params = {}) => {
    const reply = await h.message("options.html", {apiSettings, ...params});
    assert.equal(reply.ok, true, reply.error);
    return reply.result;
  };
  const actionSettings = async (action, params = {}) => {
    const reply = await h.message("options.html", {actionSettings: action, ...params});
    assert.equal(reply.ok, true, reply.error);
    return reply.result;
  };
  // Pairs a client and approves it in Settings with the given scopes.
  async function paired(name, scopes = ALL, autoApprove = []) {
    const client = host.client(name, {write: scopes.write});
    assert.equal((await client.pair()).ok, true);
    const pending = (await settings("status")).clients.find(item => item.name === name && item.state === "pending");
    await settings("approve-pairing", {clientId: pending.id, scopes, autoApprove});
    client.id = pending.id;
    return client;
  }
  // Changes which operation types a paired client runs without asking.
  const autoApprove = (client, types) =>
    settings("update-client", {clientId: client.id, scopes: ALL, autoApprove: types});
  return {firefox, h, host, settings, actionSettings, autoApprove, paired, storage: firefox.storage};
}

function valid(method, reply) {
  const {progress, ...response} = reply;
  assert.deepEqual(schemaErrors(method, response), [], JSON.stringify(response));
  return response;
}

test("a client pairs, reads, and has batches run when auto-approved or approved in Firefox", async () => {
  const h = await harness();
  assert.deepEqual(h.host.accept, {type: "accept", protocol: 3, extensionVersion: "0.0.0"});
  assert.deepEqual(h.host.reply, {ok: true});

  const agent = h.host.client("Claude Code", {write: true});
  const pairing = valid("client.pair", {...(await agent.pair())});
  assert.equal(pairing.result.code, agent.digest.slice(0, 16).match(/.{4}/g).join("-"));
  const waiting = valid("client.status", await agent.call("client.status"));
  assert.deepEqual(
    {state: waiting.result.state, code: waiting.result.code},
    {state: "pending", code: pairing.result.code},
  );
  assert.equal((await agent.call("context.list")).error.code, "unauthorized");

  const [request] = (await h.settings("status")).clients;
  assert.deepEqual(
    {name: request.name, code: request.code, write: request.write},
    {name: "Claude Code", code: pairing.result.code, write: true},
  );
  await h.settings("approve-pairing", {clientId: request.id, scopes: ALL});
  const status = valid("client.status", await agent.call("client.status"));
  assert.deepEqual(status.result, {
    state: "paired",
    name: "Claude Code",
    scopes: ALL,
    approval: {mode: "manual", auto: false},
  });

  const list = valid("context.list", await agent.call("context.list"));
  assert.deepEqual(list.result.contexts, [
    {id: "reviews", name: "PR reviews", state: "open", tabCount: 3, note: ""},
    {id: "trip", name: "Trip", state: "parked", tabCount: 1, note: ""},
  ]);

  await h.settings("update-client", {clientId: request.id, scopes: ALL, autoApprove: ["note"]});
  const noted = valid(
    "action.submit",
    await agent.call("action.submit", {
      operations: [{type: "note", context: "PR reviews", tabId: "t2", note: "looks good"}],
      idempotencyKey: "1".repeat(32),
    }),
  );
  assert.equal(noted.result.executed, true);
  assert.equal(noted.result.state, "succeeded");
  assert.deepEqual(noted.result.approval, {mode: "policy", auto: true, operations: ["note"]});
  assert.deepEqual(noted.result.operations, [
    {
      type: "note",
      context: {id: "reviews", name: "PR reviews"},
      tabs: [{id: "t2", title: "Diff", url: "https://example.com/pull/12/files"}],
    },
  ]);
  assert.equal((await h.h.request("tab.note.get", {contextId: "reviews", tabId: "t2"})).result.note, "looks good");

  const close = agent.start("action.submit", {
    operations: [{type: "close", context: "reviews", tabIds: ["t3"]}],
    idempotencyKey: "2".repeat(32),
    wait: "approval",
    waitMs: 60000,
    reason: "Close merged PRs",
  });
  const progress = await close.progress();
  assert.equal(progress.progress.state, "pending");
  assert.match(progress.progress.code, /^[0-9a-f]{4}-[0-9a-f]{4}$/);
  const [card] = (await h.settings("status")).actions;
  assert.deepEqual(
    {id: card.id, client: card.clientName, reason: card.reason, code: card.code},
    {id: progress.progress.actionId, client: "Claude Code", reason: "Close merged PRs", code: progress.progress.code},
  );

  const approved = await h.settings("approve-action", {actionId: card.id});
  assert.equal(approved.state, "succeeded");
  const {response} = await close.reply;
  valid("action.submit", response);
  assert.deepEqual(
    {state: response.result.state, executed: response.result.executed, completed: response.result.completed},
    {state: "succeeded", executed: true, completed: 1},
  );
  assert.deepEqual(response.result.operations[0].tabs, [
    {id: "t3", title: "Merged", url: "https://example.com/pull/9"},
  ]);
  assert.equal(response.result.contexts[0].id, "reviews");
  const after = valid("action.wait", await agent.call("action.wait", {actionId: card.id}));
  assert.equal(after.result.state, "succeeded");
  assert.deepEqual(
    (await h.h.request("tree.get", {windowId: [...h.firefox.windows.keys()][0]})).result.map(item => item.id),
    ["t1", "t2", "local"],
  );
  assert.deepEqual((await h.settings("status")).actions, []);
});

const key = n => String(n).padStart(32, "0");
const parkedNote = {type: "note", context: "Trip", tabId: "p1", note: "window seat"};

test("reads follow the client's scopes and never show queries, fragments, local files or notes without access", async () => {
  const h = await harness();
  const narrow = await h.paired("Alfred", {
    allContexts: false,
    contextIds: ["reviews"],
    notes: false,
    parked: false,
    write: false,
  });
  const list = valid("context.list", await narrow.call("context.list"));
  assert.deepEqual(
    list.result.contexts.map(context => context.id),
    ["reviews"],
  );
  const reviews = valid("context.get", await narrow.call("context.get", {context: "PR reviews"}));
  assert.deepEqual(
    reviews.result.tabs.map(({id, parentId, title, url}) => ({id, parentId, title, url})),
    [
      {id: "t1", parentId: null, title: "Fix login", url: "https://example.com/pull/12"},
      {id: "t2", parentId: "t1", title: "Diff", url: "https://example.com/pull/12/files"},
      {id: "t3", parentId: null, title: "Merged", url: "https://example.com/pull/9"},
    ],
  );
  assert.equal(
    reviews.result.tabs.some(item => "note" in item || "workIssues" in item),
    false,
  );
  assert.deepEqual(Object.keys(reviews.result.tabs[0]).sort(), [
    "active",
    "id",
    "lastUsedAt",
    "openedAt",
    "parentId",
    "pinned",
    "title",
    "url",
  ]);
  for (const [method, params, code] of [
    ["context.get", {context: "Trip"}, "not_found"],
    ["context.get", {context: "nope"}, "not_found"],
    ["tab.focus", {context: "reviews", tabId: "local"}, "not_found"],
    [
      "action.submit",
      {operations: [{type: "close", context: "reviews", all: true}], idempotencyKey: key(1)},
      "forbidden",
    ],
  ]) {
    const reply = valid(method, await narrow.call(method, params));
    assert.equal(reply.error.code, code, `${method} ${JSON.stringify(params)}`);
  }
  const search = valid("tab.search", await narrow.call("tab.search", {query: "work#12"}));
  assert.deepEqual(search.result.tabs, [], "notes are not searched without the notes scope");

  const parkedOnly = await h.paired("Parked reader", {
    allContexts: false,
    contextIds: ["trip"],
    notes: true,
    parked: false,
    write: true,
  });
  assert.equal((await parkedOnly.call("context.get", {context: "Trip"})).error.code, "forbidden");
  assert.equal(
    (await parkedOnly.call("action.submit", {operations: [parkedNote], idempotencyKey: key(2)})).error.code,
    "forbidden",
  );

  const full = await h.paired("Everything");
  const trip = valid("context.get", await full.call("context.get", {context: "trip"}));
  assert.equal(trip.result.state, "parked");
  const noted = valid("context.get", await full.call("context.get", {context: "reviews"}));
  assert.deepEqual(
    {note: noted.result.tabs[0].note, workIssues: noted.result.tabs[0].workIssues},
    {note: "work#12", workIssues: [12]},
  );
  const reader = await h.paired("Reader", {...ALL, notes: false, write: false});
  assert.equal(
    (await reader.call("action.submit", {operations: [parkedNote], idempotencyKey: key(3)})).error.code,
    "forbidden",
  );
});

test("tab.search matches every word in title, address or note, gives the trail, and honours the limit", async () => {
  const h = await harness();
  const client = await h.paired("Alfred", {...ALL, write: false});
  const found = valid("tab.search", await client.call("tab.search", {query: "PULL files"}));
  assert.deepEqual(
    found.result.tabs.map(({context, tab, trail}) => [context.id, tab.id, trail]),
    [["reviews", "t2", ["Fix login"]]],
    "t1 has files only in its hidden query",
  );
  const both = valid("tab.search", await client.call("tab.search", {query: "pull 12"}));
  assert.deepEqual(
    both.result.tabs.map(item => item.tab.id),
    ["t1", "t2"],
  );
  const noted = valid("tab.search", await client.call("tab.search", {query: "work#12"}));
  assert.deepEqual(
    noted.result.tabs.map(item => item.tab.id),
    ["t1"],
  );
  const parked = valid("tab.search", await client.call("tab.search", {query: "flights"}));
  assert.deepEqual(parked.result.tabs[0].context, {id: "trip", name: "Trip", state: "parked", tabCount: 1, note: ""});
  const limited = valid("tab.search", await client.call("tab.search", {query: "", limit: 2}));
  assert.equal(limited.result.tabs.length, 2);
  const secret = valid("tab.search", await client.call("tab.search", {query: "secret"}));
  assert.deepEqual(secret.result.tabs, []);
});

test("tab.focus and context.open bring a context to the front, opening a parked one first (#75)", async () => {
  const h = await harness();
  const client = await h.paired("Alfred", {...ALL, write: false});
  const focused = valid("tab.focus", await client.call("tab.focus", {context: "reviews", tabId: "t2"}));
  assert.deepEqual(focused.result, {context: {id: "reviews", name: "PR reviews"}, opened: false});
  const reviewsWindow = [...h.firefox.windows.values()].find(win => win.contextId === "reviews");
  assert.equal(reviewsWindow.focused, true);
  assert.equal(
    h.firefox.windowTabs(reviewsWindow.id).find(item => item.active).url,
    "https://example.com/pull/12/files",
  );
  const opened = valid("tab.focus", await client.call("tab.focus", {context: "Trip", tabId: "p1"}));
  assert.deepEqual(opened.result, {context: {id: "trip", name: "Trip"}, opened: true});
  const tripWindow = [...h.firefox.windows.values()].find(win => win.contextId === "trip");
  assert.equal(tripWindow.focused, true);
  const again = valid("context.open", await client.call("context.open", {context: "Trip"}));
  assert.deepEqual(again.result, {context: {id: "trip", name: "Trip"}, opened: false});
  const describe = valid("system.describe", (await h.host.request("system.describe")).response);
  assert.deepEqual(describe.result.methods, Object.keys(require("./helpers/native").schema.methods));
});

test("context.open opens a context with no saved tabs as a window with a blank tab (#162)", async () => {
  const h = await harness();
  const client = await h.paired("Alfred", {...ALL, write: false});
  h.firefox.storage["contexts.v1"].trip.tabs = [];
  const opened = valid("context.open", await client.call("context.open", {context: "Trip"}));
  assert.deepEqual(opened.result, {context: {id: "trip", name: "Trip"}, opened: true});
  const tripWindow = [...h.firefox.windows.values()].find(win => win.contextId === "trip");
  assert.equal(tripWindow.focused, true);
  assert.equal(h.firefox.windowTabs(tripWindow.id).length, 1);
});

test("the same idempotency key returns the first batch and never runs it twice", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["note"]);
  const operations = [{type: "note", context: "reviews", tabId: "t3", note: "first"}];
  const first = valid("action.submit", await client.call("action.submit", {operations, idempotencyKey: key(7)}));
  assert.equal(first.result.state, "succeeded");
  await h.h.request("tab.note.set", {contextId: "reviews", tabId: "t3", note: "edited by hand"});
  const retry = valid("action.submit", await client.call("action.submit", {operations, idempotencyKey: key(7)}));
  assert.equal(retry.result.actionId, first.result.actionId);
  assert.equal((await h.h.request("tab.note.get", {contextId: "reviews", tabId: "t3"})).result.note, "edited by hand");
  const reused = valid(
    "action.submit",
    await client.call("action.submit", {
      operations: [{...operations[0], note: "other"}],
      idempotencyKey: key(7),
    }),
  );
  assert.equal(reused.error.code, "invalid_params");
  const other = await h.paired("Other agent");
  const separate = await other.call("action.submit", {operations, idempotencyKey: key(7)});
  assert.notEqual(separate.result.actionId, first.result.actionId, "keys belong to one client");
});

test("each client has one pending batch, other clients are not blocked, and action.get finds the latest", async () => {
  const h = await harness();
  const first = await h.paired("First");
  const second = await h.paired("Second");
  const close = {operations: [{type: "close", context: "reviews", tabIds: ["t3"]}]};
  const pending = valid("action.submit", await first.call("action.submit", {...close, idempotencyKey: key(1)}));
  assert.deepEqual(
    {state: pending.result.state, executed: pending.result.executed, mode: pending.result.approval.mode},
    {state: "pending", executed: false, mode: "manual"},
  );
  assert.match(pending.result.approval.howTo, /Approve action/);
  const blocked = valid("action.submit", await first.call("action.submit", {...close, idempotencyKey: key(2)}));
  assert.deepEqual([blocked.error.code, blocked.error.retryable], ["conflict", true]);
  const parallel = valid("action.submit", await second.call("action.submit", {...close, idempotencyKey: key(3)}));
  assert.equal(parallel.result.state, "pending");
  assert.equal((await h.settings("status")).actions.map(card => card.clientName).join(), "First,Second");
  const latest = valid("action.get", await first.call("action.get"));
  assert.equal(latest.result.actionId, pending.result.actionId);
  assert.equal((await second.call("action.get", {actionId: pending.result.actionId})).error.code, "not_found");
  const waited = await first.call("action.wait", {actionId: pending.result.actionId, waitMs: 5});
  valid("action.wait", waited);
  assert.equal(waited.result.state, "pending");
  assert.equal(waited.progress[0].code, pending.result.code);
});

test("a client cancels its own pending batch, and a disconnect cancels only batches that asked for it", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  const other = await h.paired("Other");
  const close = tabIds => ({operations: [{type: "close", context: "reviews", tabIds}]});
  const first = await client.call("action.submit", {...close(["t3"]), idempotencyKey: key(1)});
  assert.equal((await other.call("action.cancel", {actionId: first.result.actionId})).error.code, "not_found");
  const cancelled = valid("action.cancel", await client.call("action.cancel", {actionId: first.result.actionId}));
  assert.deepEqual(cancelled.result, {actionId: first.result.actionId, state: "cancelled", executed: false});
  assert.equal((await client.call("action.cancel", {actionId: first.result.actionId})).error.code, "conflict");

  const kept = client.start("action.submit", {...close(["t3"]), idempotencyKey: key(2), wait: "approval"});
  const keptId = (await kept.progress()).progress.actionId;
  kept.cancel();
  await settle();
  assert.equal((await client.call("action.get", {actionId: keptId})).result.state, "pending");
  await client.call("action.cancel", {actionId: keptId});

  const ctrlC = client.start("action.submit", {
    ...close(["t3"]),
    idempotencyKey: key(3),
    wait: "approval",
    onDisconnect: "cancel",
  });
  const id = (await ctrlC.progress()).progress.actionId;
  const sent = h.host.port.sent.length;
  ctrlC.cancel();
  await h.h.idle();
  await settle();
  assert.equal((await client.call("action.get", {actionId: id})).result.state, "cancelled");
  assert.equal(
    h.host.port.sent.slice(sent).some(frame => frame.type === "response" && frame.ticket === ctrlC.ticket),
    false,
    "a cancelled ticket gets no response",
  );
  assert.equal(h.firefox.windowTabs([...h.firefox.windows.keys()][0]).length, 4);

  const lost = client.start("action.submit", {
    ...close(["t3"]),
    idempotencyKey: key(4),
    wait: "approval",
    onDisconnect: "cancel",
  });
  const lostId = (await lost.progress()).progress.actionId;
  h.host.port.onDisconnect.fire(h.host.port);
  await settle();
  await h.h.idle();
  assert.equal(h.storage["apiActions.v1"][lostId].state, "cancelled", "the host going away ends it too");
  assert.equal((await h.h.message("options.html", {bridge: "disconnect"})).ok, true);
});

test("a request whose client gave up before it started, such as after the host timed out, does nothing", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  const late = client.start("action.submit", {
    operations: [{type: "close", context: "reviews", tabIds: ["t3"]}],
    idempotencyKey: key(1),
  });
  const open = client.start("context.open", {context: "Trip"});
  late.cancel();
  open.cancel();
  await h.h.idle();
  await settle();
  assert.deepEqual(h.storage["apiActions.v1"] ?? {}, {});
  assert.deepEqual((await h.settings("status")).actions, []);
  assert.equal(
    [...h.firefox.windows.values()].some(win => win.contextId === "trip"),
    false,
  );
});

test("an unchanged batch runs when storage gives objects back with sorted keys, as Chrome's does", async () => {
  const h = await harness({sortsStoredKeys: true});
  const client = await h.paired("Agent");
  const submitted = await client.call("action.submit", {
    operations: [{type: "close", context: "reviews", tabIds: ["t3"]}],
    idempotencyKey: key(1),
  });
  const ran = await h.settings("approve-action", {actionId: submitted.result.actionId});
  assert.equal(ran.state, "succeeded", JSON.stringify(ran));
});

test("the snapshot covers only the tabs a batch touches, and a stale batch ends with the contexts that changed", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  const closeT3 = {operations: [{type: "close", context: "reviews", tabIds: ["t3"]}]};
  const first = await client.call("action.submit", {...closeT3, idempotencyKey: key(1)});
  await h.h.request("tab.note.set", {contextId: "reviews", tabId: "t1", note: "unrelated edit"});
  await h.h.request("tab.fold", {windowId: [...h.firefox.windows.keys()][0], tabId: "t1", folded: true});
  const ran = await h.settings("approve-action", {actionId: first.result.actionId});
  assert.equal(ran.state, "succeeded", JSON.stringify(ran));
  assert.deepEqual(
    (await h.h.request("tree.get", {windowId: [...h.firefox.windows.keys()][0]})).result.map(item => item.id),
    ["t1", "t2", "local"],
    "the closed tab's local child moves up, as in the sidebar",
  );

  const noteT2 = {operations: [{type: "note", context: "reviews", tabId: "t2", note: "from agent"}]};
  const waiting = client.start("action.submit", {...noteT2, idempotencyKey: key(2), wait: "approval"});
  const {actionId} = (await waiting.progress()).progress;
  await h.h.request("tab.note.set", {contextId: "reviews", tabId: "t2", note: "typed by the user"});
  const stale = await h.h.message("options.html", {apiSettings: "approve-action", actionId});
  assert.equal(stale.ok, false);
  assert.match(stale.error, /Tabs changed in "PR reviews"/);
  const {response} = await waiting.reply;
  valid("action.submit", response);
  assert.deepEqual(
    {state: response.result.state, executed: response.result.executed, code: response.result.error.code},
    {state: "rejected", executed: false, code: "stale_snapshot"},
  );
  assert.equal(response.result.error.retryable, true);
  assert.deepEqual(
    response.result.error.details.contexts.map(context => context.id),
    ["reviews"],
  );
  assert.match(response.result.error.details.contexts[0].revision, /^[0-9a-f]{16}$/);
  assert.equal(
    (await h.h.request("tab.note.get", {contextId: "reviews", tabId: "t2"})).result.note,
    "typed by the user",
  );
  assert.deepEqual((await h.settings("status")).actions, [], "the stale batch left the queue");
  const next = await client.call("action.submit", {...noteT2, idempotencyKey: key(3)});
  assert.equal(next.result.state, "pending", "a new batch can be submitted at once");
});

test("automatic approval covers only the chosen operation types, or every type during a five-minute window", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["note", "reparent"]);
  const status = valid("client.status", await client.call("client.status"));
  assert.deepEqual(status.result.approval, {mode: "policy", auto: true, operations: ["note", "reparent"]});
  const mixed = await client.call("action.submit", {
    operations: [
      {type: "reparent", context: "reviews", tabId: "t2", parentId: null},
      {type: "close", context: "reviews", tabIds: ["t3"]},
    ],
    idempotencyKey: key(1),
    wait: "none",
  });
  assert.equal(mixed.result.state, "pending", "close is not covered");
  await h.settings("reject-action", {actionId: mixed.result.actionId});
  assert.equal((await client.call("action.get")).result.state, "rejected");

  const reparent = await client.call("action.submit", {
    operations: [{type: "reparent", context: "reviews", tabId: "t2", parentId: null}],
    idempotencyKey: key(2),
    wait: "approval",
  });
  valid("action.submit", reparent);
  assert.deepEqual(
    {state: reparent.result.state, executed: reparent.result.executed, progress: reparent.progress},
    {state: "succeeded", executed: true, progress: []},
  );

  await h.autoApprove(client, []);
  await h.actionSettings("approve-window", {scope: "all-clients"});
  const windowed = valid(
    "action.submit",
    await client.call("action.submit", {
      operations: [{type: "close", context: "reviews", tabIds: ["t3"]}],
      idempotencyKey: key(3),
    }),
  );
  assert.equal(windowed.result.state, "succeeded");
  assert.equal(windowed.result.approval.mode, "window");
  assert.equal(typeof windowed.result.approval.expiresAt, "number");
  const log = await h.h.message("events.html", {actionSettings: "history"});
  assert.deepEqual(
    log.result.map(entry => [
      entry.client,
      entry.state,
      entry.approvalMode,
      entry.operations.map(op => op.type).join(),
    ]),
    [
      ["Agent", "succeeded", "window", "close"],
      ["Agent", "succeeded", "policy", "reparent"],
    ],
    "the event log names the client and how each batch was approved",
  );
});

test("revoking a client stops its running batch before the next operation", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["note"]);
  const [paired] = (await h.settings("status")).clients;
  h.firefox.fault.setTabValue = (_id, _key, value) => {
    if (value?.note === "first") delete h.storage["apiClients.v1"][paired.id];
    return false;
  };
  const stopped = await client.call("action.submit", {
    operations: [
      {type: "note", context: "reviews", tabId: "t3", note: "first"},
      {type: "note", context: "reviews", tabId: "t2", note: "second"},
    ],
    idempotencyKey: key(1),
  });
  h.firefox.fault.setTabValue = null;
  const [record] = Object.values(h.storage["apiActions.v1"]);
  assert.deepEqual(
    {state: record.state, completed: record.completed, code: record.errorCode},
    {state: "failed", completed: 1, code: "apiAccessLost"},
    JSON.stringify(stopped),
  );
  assert.equal((await h.h.request("tab.note.get", {contextId: "reviews", tabId: "t2"})).result.note, "");
});

test("adding a type to automatic approval keeps a running batch going, and turning it off stops it", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["note"]);
  const run = async (n, autoApprove) => {
    h.firefox.fault.setTabValue = (_id, _key, value) => {
      if (value?.note === "first") {
        h.h.message("options.html", {apiSettings: "update-client", clientId: client.id, scopes: ALL, autoApprove});
      }
      return false;
    };
    await client.call("action.submit", {
      operations: [
        {type: "note", context: "reviews", tabId: "t3", note: "first"},
        {type: "note", context: "reviews", tabId: "t2", note: `second ${n}`},
      ],
      idempotencyKey: key(n),
    });
    h.firefox.fault.setTabValue = null;
    await h.h.idle();
    await settle();
    const record = Object.values(h.storage["apiActions.v1"]).find(item => item.idempotencyKey === key(n));
    return {state: record.state, completed: record.completed};
  };
  assert.deepEqual(await run(1, ["note", "close"]), {state: "succeeded", completed: 2});
  assert.deepEqual(await run(2, []), {state: "failed", completed: 1});
});

test("revoking a client or its write access in Settings stops its running batch before the next operation", async () => {
  for (const change of [
    {apiSettings: "revoke-client"},
    {apiSettings: "update-client", scopes: {...ALL, write: false}, autoApprove: []},
  ]) {
    const h = await harness();
    const client = await h.paired("Agent", ALL, ["note"]);
    let saved;
    h.firefox.fault.setTabValue = (_id, _key, value) => {
      if (value?.note === "first") saved = h.h.message("options.html", {...change, clientId: client.id});
      return false;
    };
    await client.call("action.submit", {
      operations: [
        {type: "note", context: "reviews", tabId: "t3", note: "first"},
        {type: "note", context: "reviews", tabId: "t2", note: "second"},
      ],
      idempotencyKey: key(1),
    });
    h.firefox.fault.setTabValue = null;
    assert.equal((await saved).ok, true);
    const [record] = Object.values(h.storage["apiActions.v1"]);
    assert.deepEqual([record.state, record.completed, record.errorCode], ["failed", 1, "apiAccessLost"]);
  }
});

test("any access taken away stops a running batch that needs it, also one approved in Settings", async () => {
  const none = {...ALL, allContexts: false, contextIds: ["trip"]};
  for (const [change, approved] of [
    [{apiSettings: "update-client", scopes: {...ALL, notes: false}, autoApprove: ["note"]}, false],
    [{apiSettings: "update-client", scopes: none, autoApprove: ["note"]}, false],
    [{apiSettings: "update-client", scopes: {...ALL, notes: false}, autoApprove: []}, true],
    [{apiSettings: "revoke-client"}, true],
  ]) {
    const h = await harness();
    const client = await h.paired("Agent", ALL, approved ? [] : ["note"]);
    let saved;
    h.firefox.fault.setTabValue = (_id, _key, value) => {
      if (value?.note === "first") saved = h.h.message("options.html", {...change, clientId: client.id});
      return false;
    };
    const submitted = await client.call("action.submit", {
      operations: [
        {type: "note", context: "reviews", tabId: "t3", note: "first"},
        {type: "note", context: "reviews", tabId: "t2", note: "second"},
      ],
      idempotencyKey: key(1),
    });
    if (approved) {
      await h.h.message("options.html", {apiSettings: "approve-action", actionId: submitted.result.actionId});
    }
    h.firefox.fault.setTabValue = null;
    assert.equal((await saved).ok, true);
    const [record] = Object.values(h.storage["apiActions.v1"]);
    assert.deepEqual([record.state, record.completed, record.errorCode], ["failed", 1, "apiAccessLost"]);
  }
});

// Keeps the background's queue busy, as a long batch does, until release() is called. joined(count) resolves once that
// many requests or Settings changes sent meanwhile wait in the queue.
function holdQueue(h) {
  h.h.run(`if (!globalThis.__queued) {
    globalThis.__queued = 0;
    const inner = serialize;
    serialize = action => (__queued++, inner(action));
  }`);
  const base = h.h.run("__queued") + 1;
  h.h.run("void serialize(() => new Promise(resolve => { globalThis.__release = resolve; }))");
  return {
    joined: async count => {
      for (let turn = 0; h.h.run("__queued") - base < count; turn++) {
        assert.ok(turn < 1000, `only ${h.h.run("__queued") - base} of ${count} joined the queue`);
        await settle();
      }
    },
    release: () => h.h.run("__release()"),
  };
}

const closeT3 = {operations: [{type: "close", context: "reviews", tabIds: ["t3"]}]};

test("a read sent while a batch runs is refused once the client was revoked", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["note"]);
  let revoked;
  let read;
  h.firefox.fault.setTabValue = (_id, _key, value) => {
    if (value?.note === "first") {
      revoked = h.h.message("options.html", {apiSettings: "revoke-client", clientId: client.id});
      read = client.call("context.get", {context: "reviews"});
    }
    return false;
  };
  const submitted = await client.call("action.submit", {
    operations: [
      {type: "note", context: "reviews", tabId: "t3", note: "first"},
      {type: "note", context: "reviews", tabId: "t2", note: "second"},
    ],
    idempotencyKey: key(1),
  });
  assert.equal((await revoked).ok, true);
  assert.equal(valid("context.get", await read).error?.code, "unauthorized");
  assert.equal(valid("action.submit", submitted).error?.code, "unauthorized", "nor does the batch's receipt go out");
});

test("revoking a client refuses each of its requests that waits, sent before or after the change", async () => {
  for (const sentFirst of [true, false]) {
    const h = await harness();
    const client = await h.paired("Agent");
    const pending = await client.call("action.submit", {...closeT3, idempotencyKey: key(1)});
    const queue = holdQueue(h);
    const send = () =>
      [
        ["context.list"],
        ["context.get", {context: "reviews"}],
        ["context.open", {context: "Trip"}],
        ["tab.search", {query: "login"}],
        ["tab.focus", {context: "Trip", tabId: "p1"}],
        ["action.submit", {...closeT3, idempotencyKey: key(1)}],
        ["action.submit", {...closeT3, idempotencyKey: key(2)}],
        ["action.cancel", {actionId: pending.result.actionId}],
      ].map(async ([method, params]) => [method, valid(method, await client.call(method, params)).error?.code]);
    const revoke = () => h.settings("revoke-client", {clientId: client.id});
    const early = sentFirst ? send() : [];
    await queue.joined(early.length);
    const revoked = revoke();
    const replies = sentFirst ? early : send();
    await queue.joined(early.length + 1);
    for (const method of ["client.status", "action.get"]) {
      assert.equal((await client.call(method)).error?.code, "unauthorized", `${method} before the change is saved`);
    }
    queue.release();
    await revoked;
    for (const [method, code] of await Promise.all(replies)) {
      assert.equal(code, "unauthorized", `${method}, sent first: ${sentFirst}`);
    }
    assert.equal(
      [...h.firefox.windows.values()].some(win => win.contextId === "trip"),
      false,
      "no context was opened",
    );
    assert.deepEqual(
      Object.values(h.storage["apiActions.v1"]).map(record => record.state),
      ["rejected"],
    );
  }
});

test("narrowing a client's access limits its requests that wait, sent before or after the change", async () => {
  for (const sentFirst of [true, false]) {
    const h = await harness();
    const client = await h.paired("Agent");
    const queue = holdQueue(h);
    const send = () =>
      Promise.all([
        client.call("context.list"),
        client.call("context.get", {context: "reviews"}),
        client.call("context.get", {context: "Trip"}),
        client.call("tab.search", {query: "example"}),
        client.call("tab.focus", {context: "reviews", tabId: "t1"}),
        client.call("action.submit", {...closeT3, idempotencyKey: key(1)}),
      ]);
    const early = sentFirst ? send() : null;
    await queue.joined(early ? 6 : 0);
    const scopes = {allContexts: false, contextIds: ["trip"], notes: false, parked: true, write: false};
    const narrowed = h.settings("update-client", {clientId: client.id, scopes, autoApprove: []});
    await queue.joined(early ? 7 : 1);
    const replies = early ?? send();
    await queue.joined(7);
    assert.deepEqual((await client.call("client.status")).result.scopes, scopes);
    queue.release();
    await narrowed;
    const [list, reviews, trip, search, focus, submit] = await replies;
    assert.deepEqual(
      list.result.contexts.map(context => context.id),
      ["trip"],
    );
    assert.equal(reviews.error?.code, "not_found");
    assert.equal(Object.hasOwn(trip.result.tabs[0], "note"), false);
    assert.deepEqual(
      search.result.tabs.map(({tab: found}) => found.id),
      ["p1"],
    );
    assert.equal(focus.error?.code, "not_found");
    assert.equal(submit.error?.code, "forbidden");
  }
});

test("a waiting request gets wider access once it is saved, and none through a token that was replaced", async () => {
  const h = await harness();
  const trip = {...ALL, allContexts: false, contextIds: ["trip"]};
  const old = await h.paired("Agent", trip);
  const list = async client => (await client.call("context.list")).result?.contexts.map(context => context.id);

  let queue = holdQueue(h);
  const before = list(old);
  await queue.joined(1);
  const widened = h.settings("update-client", {clientId: old.id, scopes: ALL, autoApprove: []});
  const after = list(old);
  await queue.joined(3);
  queue.release();
  await widened;
  assert.deepEqual(await before, ["trip"]);
  assert.deepEqual(await after, ["reviews", "trip"]);

  const replacement = h.host.client("Agent", {write: true});
  await h.host.request("client.pair", {name: "Agent", digest: replacement.digest, write: true}, {auth: old.token});
  const {id} = (await h.settings("status")).clients.find(client => client.state === "pending");
  queue = holdQueue(h);
  const approved = h.settings("approve-pairing", {clientId: id, scopes: ALL, autoApprove: []});
  await queue.joined(1);
  const read = old.call("context.list");
  await queue.joined(2);
  queue.release();
  await approved;
  assert.equal((await read).error?.code, "unauthorized");
  assert.deepEqual(await list(replacement), ["reviews", "trip"]);
});

test("a later change in Settings does not undo an earlier one that still waits to be saved", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["note"]);
  const update = scopes => h.settings("update-client", {clientId: client.id, scopes, autoApprove: ["note"]});
  let queue = holdQueue(h);
  const reads = [client.call("context.get", {context: "reviews"}), client.call("context.get", {context: "Trip"})];
  await queue.joined(2);
  const saved = [update({...ALL, allContexts: false, contextIds: ["trip"]}), update({...ALL, notes: false})];
  await queue.joined(4);
  const status = (await client.call("client.status")).result;
  assert.deepEqual(status.scopes, {...ALL, allContexts: false, contextIds: ["trip"], notes: false});
  queue.release();
  const [reviews, trip] = await Promise.all(reads);
  await Promise.all(saved);
  assert.equal(reviews.error?.code, "not_found", "the first change still applies");
  assert.equal(Object.hasOwn(trip.result.tabs[0], "note"), false, "and so does the second");
  assert.deepEqual((await client.call("client.status")).result.scopes, {...ALL, notes: false}, "the last one is saved");

  queue = holdQueue(h);
  const read = client.call("context.list");
  await queue.joined(1);
  const revoked = h.settings("revoke-client", {clientId: client.id});
  const edited = h.h.message("options.html", {
    apiSettings: "update-client",
    clientId: client.id,
    scopes: ALL,
    autoApprove: ["note"],
  });
  await queue.joined(3);
  assert.equal((await client.call("client.status")).error?.code, "unauthorized");
  queue.release();
  await revoked;
  assert.equal((await edited).ok, false, "the client is gone by then");
  assert.equal((await read).error?.code, "unauthorized");
});

test("removing a client stops its running batch, also when its card is edited before that is saved", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["note"]);
  let saved;
  h.firefox.fault.setTabValue = (_id, _key, value) => {
    if (value?.note === "first") {
      const change = {clientId: client.id, scopes: ALL, autoApprove: ["note"]};
      saved = [
        h.h.message("options.html", {apiSettings: "revoke-client", clientId: client.id}),
        h.h.message("options.html", {apiSettings: "update-client", ...change}),
      ];
    }
    return false;
  };
  await client.call("action.submit", {
    operations: [
      {type: "note", context: "reviews", tabId: "t3", note: "first"},
      {type: "note", context: "reviews", tabId: "t2", note: "second"},
    ],
    idempotencyKey: key(1),
  });
  h.firefox.fault.setTabValue = null;
  await Promise.all(saved);
  const [record] = Object.values(h.storage["apiActions.v1"]);
  assert.deepEqual([record.state, record.completed, record.errorCode], ["failed", 1, "apiAccessLost"]);
});

test("a change that Settings refuses to save limits nothing while it waits", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["note"]);
  const refused = [
    {apiSettings: "update-client", scopes: {...ALL, allContexts: false, contextIds: []}, autoApprove: []},
    {apiSettings: "update-client", autoApprove: []},
    {apiSettings: "update-client", scopes: ALL, autoApprove: ["open"]},
  ];
  const queue = holdQueue(h);
  const read = client.call("context.list");
  await queue.joined(1);
  const saves = refused.map(change => h.h.message("options.html", {...change, clientId: client.id}));
  await queue.joined(1 + refused.length);
  const status = (await client.call("client.status")).result;
  assert.deepEqual([status.scopes, status.approval.operations], [ALL, ["note"]]);
  queue.release();
  assert.deepEqual(
    (await Promise.all(saves)).map(reply => reply.ok),
    refused.map(() => false),
  );
  assert.equal((await read).result.contexts.length, 2);

  let invalid;
  h.firefox.fault.setTabValue = (_id, _key, value) => {
    if (value?.note === "first") invalid = h.h.message("options.html", {...refused[0], clientId: client.id});
    return false;
  };
  const ran = await client.call("action.submit", {
    operations: [
      {type: "note", context: "reviews", tabId: "t3", note: "first"},
      {type: "note", context: "reviews", tabId: "t2", note: "second"},
    ],
    idempotencyKey: key(1),
  });
  h.firefox.fault.setTabValue = null;
  assert.equal((await invalid).ok, false);
  assert.deepEqual([ran.result.state, ran.result.completed], ["succeeded", 2], "nor does it stop a running batch");
});

test("a client waiting for approval is refused when revoked, and told of the rejection when narrowed", async () => {
  for (const method of ["action.wait", "action.submit"]) {
    for (const [change, check] of [
      [{apiSettings: "revoke-client"}, reply => assert.equal(reply.error?.code, "unauthorized")],
      [
        {apiSettings: "update-client", scopes: {...ALL, write: false}, autoApprove: []},
        reply => assert.deepEqual([reply.result.state, reply.result.error.code], ["rejected", "forbidden"]),
      ],
    ]) {
      const h = await harness();
      const client = await h.paired("Agent");
      const submit = {...closeT3, idempotencyKey: key(1)};
      const params =
        method === "action.wait"
          ? {actionId: (await client.call("action.submit", submit)).result.actionId}
          : {...submit, wait: "approval"};
      const waiting = client.start(method, params);
      await waiting.progress();
      assert.equal((await h.h.message("options.html", {...change, clientId: client.id})).ok, true);
      check(valid(method, (await waiting.reply).response));
    }
  }
});

test("a client whose chosen context was deleted can still be restricted", async () => {
  const h = await harness();
  const one = await h.paired("One", {...ALL, allContexts: false, contextIds: ["trip"]}, ["close"]);
  const two = await h.paired("Two", {...ALL, allContexts: false, contextIds: ["reviews", "trip"]}, ["close"]);
  delete h.storage["contexts.v1"].trip;
  const clients = Object.fromEntries((await h.settings("status")).clients.map(client => [client.id, client]));
  assert.deepEqual(structuredClone(clients[two.id].scopes.contextIds), ["reviews"]);
  for (const {id} of [one, two]) {
    await h.settings("update-client", {clientId: id, scopes: {...clients[id].scopes, write: false}, autoApprove: []});
    assert.equal(h.storage["apiClients.v1"][id].scopes.write, false);
    assert.deepEqual(structuredClone(h.storage["apiClients.v1"][id].autoApprove), []);
  }
  const scopes = {...ALL, allContexts: false, contextIds: ["reviews", "trip"], write: false};
  await h.settings("update-client", {clientId: two.id, scopes, autoApprove: []});
  assert.deepEqual(structuredClone(h.storage["apiClients.v1"][two.id].scopes.contextIds), ["reviews"]);
  const reply = await h.h.message("options.html", {
    apiSettings: "update-client",
    clientId: two.id,
    scopes: {...ALL, allContexts: false},
    autoApprove: [],
  });
  assert.match(reply.error, /Choose at least one context/, "a client with contexts keeps at least one");
});

test("each client has its own automatic approval, and a read-only client has none", async () => {
  const h = await harness();
  const trusted = await h.paired("Trusted", ALL, ["note"]);
  const careful = await h.paired("Careful");
  const note = text => ({operations: [{type: "note", context: "reviews", tabId: "t3", note: text}]});
  const ran = await trusted.call("action.submit", {...note("a"), idempotencyKey: key(1)});
  assert.equal(ran.result.state, "succeeded");
  const asks = await careful.call("action.submit", {...note("b"), idempotencyKey: key(2)});
  assert.equal(asks.result.state, "pending");
  assert.deepEqual((await careful.call("client.status")).result.approval, {mode: "manual", auto: false});
  await h.settings("update-client", {
    clientId: trusted.id,
    scopes: {...ALL, write: false},
    autoApprove: ["note", "close"],
  });
  const stored = h.storage["apiClients.v1"][trusted.id];
  assert.deepEqual(structuredClone(stored.autoApprove), []);
  for (const autoApprove of [["open"], "note"]) {
    const reply = await h.h.message("options.html", {
      apiSettings: "update-client",
      clientId: careful.id,
      scopes: ALL,
      autoApprove,
    });
    assert.equal(reply.ok, false, "unknown types are refused");
  }
});

test("approving everything lets every paired client read and change all contexts until it is turned off", async () => {
  const h = await harness();
  const narrow = {allContexts: false, contextIds: ["trip"], notes: false, parked: true, write: false};
  const client = await h.paired("Reader", narrow);
  const note = {operations: [{type: "note", context: "reviews", tabId: "t3", note: "from reader"}]};
  assert.equal((await client.call("action.submit", {...note, idempotencyKey: key(1)})).error.code, "forbidden");

  await h.actionSettings("set-policy", {enabled: true, policyId: null});
  const status = valid("client.status", await client.call("client.status"));
  assert.deepEqual(status.result.scopes, ALL);
  assert.deepEqual(status.result.approval, {
    mode: "policy",
    auto: true,
    operations: ["move", "close", "note", "reparent"],
  });
  assert.equal((await client.call("context.list")).result.contexts.length, 2);
  const ran = valid("action.submit", await client.call("action.submit", {...note, idempotencyKey: key(2)}));
  assert.equal(ran.result.state, "succeeded");
  const stranger = h.host.client("Stranger", {write: true});
  await stranger.pair();
  assert.equal((await stranger.call("context.list")).error.code, "unauthorized", "pairing still needs its code");

  await h.actionSettings("set-policy", {enabled: false, policyId: (await h.actionSettings("policy")).id});
  assert.deepEqual((await client.call("client.status")).result.scopes, narrow, "its own access comes back");
  assert.equal((await client.call("action.submit", {...note, idempotencyKey: key(3)})).error.code, "forbidden");
});

test("turning off approving everything during a batch also covers a request that waits behind it", async () => {
  for (const savedFirst of [false, true]) {
    const h = await harness();
    const busy = await h.paired("Busy", ALL, ["note"]);
    const careful = await h.paired("Careful");
    if (savedFirst) await h.actionSettings("set-policy", {enabled: true, policyId: null});
    const replies = [];
    h.firefox.fault.setTabValue = (_id, _key, value) => {
      if (value?.note !== "first") return false;
      const policy = enabled =>
        h.h.message("options.html", {actionSettings: "set-policy", enabled, policyId: null}).then(reply => reply.ok);
      if (!savedFirst) replies.push(policy(true));
      replies.push(
        careful.call("action.submit", {
          operations: [{type: "close", context: "reviews", tabIds: ["t2"]}],
          idempotencyKey: key(2),
        }),
      );
      replies.push(policy(false));
      return false;
    };
    await busy.call("action.submit", {
      operations: [{type: "note", context: "reviews", tabId: "t3", note: "first"}],
      idempotencyKey: key(1),
    });
    h.firefox.fault.setTabValue = null;
    const results = await Promise.all(replies);
    const submitted = results.find(reply => reply.result);
    assert.equal(submitted.result.state, "pending", `switch on before the batch: ${savedFirst}`);
    assert.deepEqual(
      results.filter(reply => reply !== submitted),
      savedFirst ? [true] : [true, true],
    );
    assert.equal((await h.actionSettings("policy")).enabled, false);
    const {id} = await h.actionSettings("policy");
    await h.actionSettings("set-policy", {enabled: true, policyId: id});
    assert.equal((await h.actionSettings("policy")).enabled, true, "it can be turned on again");
  }
});

test("the old approval policy moves to the clients that may write, without giving any of them more access", async () => {
  const types = ["move", "close", "note", "reparent"];
  for (const [policy, expected] of [
    [{id: "a".repeat(32), enabled: true, operations: ["close", "note"]}, ["close", "note"]],
    [{id: "a".repeat(32), enabled: true}, types],
    [{id: "a".repeat(32), enabled: false, operations: []}, []],
  ]) {
    const h = await harness();
    const writer = await h.paired("Writer");
    const reader = await h.paired("Reader", {...ALL, allContexts: false, contextIds: ["trip"], write: false});
    const before = (await reader.call("client.status")).result;
    h.storage["actionPolicy.v1"] = policy;
    await h.h.call("migrateActionPolicy");
    assert.equal(h.storage["actionPolicy.v1"], undefined);
    assert.deepEqual(structuredClone(h.storage["apiClients.v1"][writer.id].autoApprove), expected);
    assert.deepEqual((await reader.call("client.status")).result, before);
    assert.equal((await h.actionSettings("policy")).enabled, false);
  }
});

test("a parent in another tab group is refused, with the reason (#456)", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["reparent"]);
  const [, , merged] = await h.firefox.browser.tabs.query({});
  await h.firefox.browser.tabs.group({tabIds: [merged.id]});
  await settle();
  const refused = valid(
    "action.submit",
    await client.call("action.submit", {
      operations: [{type: "reparent", context: "reviews", tabId: "t1", parentId: "t3"}],
      idempotencyKey: key(1),
    }),
  );
  assert.deepEqual(
    {code: refused.error.code, message: refused.error.message, retryable: refused.error.retryable},
    {
      code: "invalid_params",
      message: "A tab and its parent must be in the same Firefox tab group.",
      retryable: false,
    },
  );
});

test("a failed step reports how far the batch got, and a restart marks a running batch interrupted", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["note", "reparent"]);
  const failed = valid(
    "action.submit",
    await client.call("action.submit", {
      operations: [
        {type: "note", context: "reviews", tabId: "t3", note: "done first"},
        {type: "reparent", context: "reviews", tabId: "t1", parentId: "t2"},
      ],
      idempotencyKey: key(1),
    }),
  );
  assert.equal(failed.ok, false, "a cycle is caught while planning");
  assert.equal(failed.error.code, "invalid_params");
  assert.equal((await h.h.request("tab.note.get", {contextId: "reviews", tabId: "t3"})).result.note, "");

  h.firefox.fault.setTabValue = (_id, _key, value) => value?.note === "second";
  const partial = valid(
    "action.submit",
    await client.call("action.submit", {
      operations: [
        {type: "note", context: "reviews", tabId: "t3", note: "first"},
        {type: "note", context: "reviews", tabId: "t2", note: "second"},
      ],
      idempotencyKey: key(2),
    }),
  );
  h.firefox.fault.setTabValue = null;
  assert.deepEqual(
    {
      state: partial.result.state,
      executed: partial.result.executed,
      completed: partial.result.completed,
      total: partial.result.total,
      done: partial.result.operations.map(operation => operation.tabs[0].id),
    },
    {state: "failed", executed: true, completed: 1, total: 2, done: ["t3"]},
  );
  assert.match(partial.result.error.message, /may have partially completed/);
  assert.equal((await h.h.request("tab.note.get", {contextId: "reviews", tabId: "t3"})).result.note, "first");

  h.storage["apiActions.v1"] = {
    [key(9)]: {
      id: key(9),
      clientId: "x",
      state: "running",
      createdAt: 1,
      completed: 1,
      steps: [],
      snapshots: [],
      approval: {mode: "manual", auto: false},
    },
  };
  await h.h.call("recoverApiActions");
  assert.equal(h.storage["apiActions.v1"][key(9)].state, "interrupted");
  const result = h.h.sandbox.apiActionResult(h.storage["apiActions.v1"][key(9)]);
  assert.equal(result.error.code, "internal");
});

test("envelope, method, params and auth errors are typed, with the failing paths in details", async () => {
  const h = await harness();
  const raw = async request => {
    const ticket = "f".repeat(32);
    h.host.port.onMessage.fire({type: "request", ticket, request});
    const frame = await h.host.port.next(item => item.type === "response" && item.ticket === ticket);
    h.host.port.sent.length = 0;
    return frame.response;
  };
  const cases = [
    [{v: 2, id: "a", method: "context.list", params: {}}, "a", "invalid_request"],
    [{v: 3, id: "", method: "context.list", params: {}}, null, "invalid_request"],
    [{v: 3, id: "b", method: "action.execute", params: {}}, "b", "unknown_method"],
    [{v: 3, id: "c", method: "tab.search", params: {query: "x", limit: 500}}, "c", "invalid_params"],
    [{v: 3, id: "d", method: "context.list", params: {}}, "d", "unauthorized"],
    [{v: 3, id: "e", method: "context.list", auth: "0".repeat(64), params: {}}, "e", "unauthorized"],
  ];
  for (const [request, id, code] of cases) {
    const response = await raw(request);
    assert.deepEqual(schemaErrors("context.list", response), []);
    assert.deepEqual([response.id, response.error.code, response.error.retryable], [id, code, false]);
  }
  const params = await raw({v: 3, id: "c", method: "tab.search", params: {query: "x", limit: 500}});
  assert.deepEqual(params.error.details.errors, [{path: "/limit", keyword: "maximum"}]);
  const agent = h.host.client("Pending");
  await agent.pair();
  assert.equal((await agent.call("tab.search", {query: ""})).error.code, "unauthorized");
  assert.equal((await agent.pair()).ok, true, "pairing again while waiting returns the same code");
  const [pending] = (await h.settings("status")).clients;
  await h.settings("approve-pairing", {clientId: pending.id, scopes: ALL});
  const again = valid("client.pair", await agent.pair());
  assert.equal(again.error.code, "conflict");
});

test("error and result replies stay small enough for the host, and a reply that is too big asks for less", async () => {
  const long = "x".repeat(2000);
  const tabs = Array.from({length: 600}, (_, n) => tab(`t${n}`, null, {title: long, url: `https://example.com/${n}`}));
  const h = await harness({contexts: {big: {id: "big", name: "Big", tabs}}, live: ["big"]});
  const client = await h.paired("Agent");
  const unknown = Object.fromEntries(Array.from({length: 5000}, (_, n) => [`k${n}${long.slice(0, 100)}`, 1]));
  const invalid = await client.call("tab.search", {query: "x", ...unknown});
  assert.equal(invalid.error.code, "invalid_params");
  assert.equal(invalid.error.details.errors.length, 20);
  assert.equal(invalid.error.details.more, 4980);
  assert.ok(Buffer.byteLength(JSON.stringify(invalid)) < 900000);
  const big = await client.call("context.get", {context: "Big"});
  assert.deepEqual({code: big.error.code, retryable: big.error.retryable}, {code: "invalid_params", retryable: false});
  assert.match(big.error.message, /Ask for less/);
});

test("Settings rejects pairings, edits scopes, and revoking a client ends its access and its pending batch", async () => {
  const h = await harness();
  const unwanted = h.host.client("Unwanted");
  await unwanted.pair();
  const [request] = (await h.settings("status")).clients;
  await h.settings("reject-pairing", {clientId: request.id});
  assert.equal((await unwanted.call("client.status")).error.code, "unauthorized");

  const client = await h.paired("Agent");
  const [paired] = (await h.settings("status")).clients;
  const invalid = await h.h.message("options.html", {
    apiSettings: "update-client",
    clientId: paired.id,
    scopes: {...ALL, allContexts: false, contextIds: []},
  });
  assert.equal(invalid.ok, false);
  await h.settings("update-client", {
    clientId: paired.id,
    scopes: {...ALL, allContexts: false, contextIds: ["trip"]},
  });
  assert.deepEqual(
    (await client.call("context.list")).result.contexts.map(context => context.id),
    ["trip"],
  );
  const pending = await client.call("action.submit", {operations: [parkedNote], idempotencyKey: key(1)});
  await h.settings("revoke-client", {clientId: paired.id});
  assert.equal((await client.call("context.list")).error.code, "unauthorized");
  assert.equal(h.storage["apiActions.v1"][pending.result.actionId].state, "rejected");
  for (const page of ["sidebar.html", "contexts.html", "events.html"]) {
    const reply = await h.h.message(page, {apiSettings: "approve-pairing", clientId: paired.id, scopes: ALL});
    assert.equal(reply.ok, false, page);
  }
});

test("a paired client asking for more access keeps its access until approved, then is updated in place", async () => {
  const h = await harness();
  const read = {allContexts: false, contextIds: ["reviews"], notes: false, parked: false, write: false};
  const old = await h.paired("Alfred", read);
  const [current] = (await h.settings("status")).clients;
  const ask = async client =>
    (await h.host.request("client.pair", {name: "Alfred", digest: client.digest, write: true}, {auth: old.token}))
      .response;
  const request = async () => (await h.settings("status")).clients.find(client => client.state === "pending");

  const rejected = h.host.client("Alfred", {write: true});
  assert.equal((await ask(rejected)).ok, true);
  assert.equal((await old.call("context.list")).ok, true);
  assert.equal((await request()).replaces, current.id);
  await h.settings("reject-pairing", {clientId: (await request()).id});
  assert.equal((await old.call("context.list")).ok, true);
  assert.equal((await rejected.call("client.status")).error.code, "unauthorized");

  const upgraded = h.host.client("Alfred", {write: true});
  await ask(upgraded);
  await h.settings("approve-pairing", {clientId: (await request()).id, scopes: {...read, write: true}});
  const clients = (await h.settings("status")).clients;
  assert.deepEqual(
    clients.map(client => [client.id, client.name, client.state]),
    [[current.id, "Alfred", "paired"]],
  );
  assert.equal((await old.call("client.status")).error.code, "unauthorized");
  assert.deepEqual((await upgraded.call("client.status")).result.scopes, {...read, write: true});

  const stranger = h.host.client("Stranger");
  const forged = await h.host.request(
    "client.pair",
    {name: "Stranger", digest: stranger.digest},
    {auth: "a".repeat(64)},
  );
  assert.equal(forged.response.error.code, "unauthorized");
});

test("a batch that ends without running keeps only what its receipt needs", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  const stored = id => h.storage["apiActions.v1"][id];
  for (const [n, end, state] of [
    [1, id => h.settings("reject-action", {actionId: id}), "rejected"],
    [2, id => client.call("action.cancel", {actionId: id}), "cancelled"],
  ]) {
    const {result} = await client.call("action.submit", {
      operations: [{type: "close", context: "reviews", tabIds: ["t3"]}],
      idempotencyKey: key(n),
    });
    assert.ok(stored(result.actionId).steps[0].before, "a pending batch keeps its plan for approval");
    await end(result.actionId);
    const record = stored(result.actionId);
    assert.deepEqual(Object.keys(record.steps[0]).sort(), ["operation", "tabs"]);
    assert.equal(record.touched, undefined);
    assert.equal((await client.call("action.get", {actionId: result.actionId})).result.state, state);
  }
});

test("narrowing a client's access rejects the pending batch it no longer covers, and approving re-checks access", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  const [paired] = (await h.settings("status")).clients;
  const closeT3 = {operations: [{type: "close", context: "reviews", tabIds: ["t3"]}]};

  const kept = await client.call("action.submit", {operations: [parkedNote], idempotencyKey: key(1)});
  await h.settings("update-client", {clientId: paired.id, scopes: {...ALL, allContexts: false, contextIds: ["trip"]}});
  assert.equal(h.storage["apiActions.v1"][kept.result.actionId].state, "pending", "trip is still in scope");
  await h.settings("update-client", {
    clientId: paired.id,
    scopes: {...ALL, allContexts: false, contextIds: ["trip"], notes: false},
  });
  const noNotes = h.storage["apiActions.v1"][kept.result.actionId];
  assert.deepEqual([noNotes.state, noNotes.failure.code], ["rejected", "forbidden"]);
  assert.match(noNotes.failure.message, /no longer has the access/);

  await h.settings("update-client", {clientId: paired.id, scopes: ALL});
  const closing = await client.call("action.submit", {...closeT3, idempotencyKey: key(2)});
  await h.settings("update-client", {clientId: paired.id, scopes: {...ALL, write: false}});
  assert.equal(h.storage["apiActions.v1"][closing.result.actionId].state, "rejected", "read-only now");
  assert.deepEqual((await h.settings("status")).actions, []);

  await h.settings("update-client", {clientId: paired.id, scopes: ALL});
  const later = await client.call("action.submit", {...closeT3, idempotencyKey: key(3)});
  const clients = structuredClone(h.storage["apiClients.v1"]);
  clients[paired.id].scopes = {...ALL, allContexts: false, contextIds: ["trip"]};
  h.storage["apiClients.v1"] = clients;
  const refused = await h.h.message("options.html", {apiSettings: "approve-action", actionId: later.result.actionId});
  assert.equal(refused.ok, false);
  assert.match(refused.error, /no longer has the access/);
  assert.equal(h.storage["apiActions.v1"][later.result.actionId].state, "rejected");
  const tree = (await h.h.request("tree.get", {windowId: [...h.firefox.windows.keys()][0]})).result;
  assert.ok(
    tree.some(item => item.id === "t3"),
    "the refused batch closed nothing",
  );
});

test("writes reach only the tabs a client can read: all, branches, notes and parents skip local pages", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["move", "close", "note", "reparent"]);
  const tree = async () =>
    (await h.h.request("tree.get", {windowId: [...h.firefox.windows.keys()][0]})).result.map(item => item.id);
  const submit = async (operation, n) =>
    client.call("action.submit", {operations: [operation], idempotencyKey: key(n)});

  for (const [n, operation] of [
    [1, {type: "close", context: "reviews", tabIds: ["local"]}],
    [2, {type: "note", context: "reviews", tabId: "local", note: "x"}],
    [3, {type: "reparent", context: "reviews", tabId: "t2", parentId: "local"}],
  ]) {
    const reply = await submit(operation, n);
    assert.equal(reply.error?.code, "not_found", JSON.stringify(operation));
  }
  const moved = await submit(
    {type: "move", source: "reviews", destination: "Trip", tabIds: ["t3"], includeDescendants: true},
    4,
  );
  assert.equal(moved.result.state, "succeeded", JSON.stringify(moved));
  assert.deepEqual(
    moved.result.operations[0].tabs.map(item => item.id),
    ["t3"],
  );
  const closed = await submit({type: "close", context: "reviews", all: true}, 5);
  assert.equal(closed.result.state, "succeeded", JSON.stringify(closed));
  assert.deepEqual(await tree(), ["local"], "the local file the client never saw stays open");
});

test("a protocol 2 read-only pairing keeps working as a read-only protocol 3 client", async () => {
  const h = await harness();
  const legacy = h.host.client("Legacy");
  h.storage["reviewAccess.v1"] = {
    grant: {
      digest: legacy.digest,
      contextIds: ["reviews"],
      allContexts: false,
      includeNotes: false,
      includeSaved: false,
    },
  };
  const status = valid("client.status", await legacy.call("client.status"));
  assert.deepEqual(status.result.scopes, {
    allContexts: false,
    contextIds: ["reviews"],
    notes: false,
    parked: false,
    write: false,
  });
  assert.deepEqual(
    (await legacy.call("context.list")).result.contexts.map(context => context.id),
    ["reviews"],
  );
  assert.equal(
    (await legacy.call("action.submit", {operations: [parkedNote], idempotencyKey: key(1)})).error.code,
    "forbidden",
  );
});

test("context notes respect the notes scope on reads and support open/parked writes with staleness checks", async () => {
  const h = await harness();
  await h.h.request("context.note.set", {contextId: "reviews", note: "Focus on auth PRs"});
  await h.h.request("context.note.set", {contextId: "trip", note: "Flights booked"});

  // Without notes scope, context notes are omitted from context.list, context.get, and tab.search, and writes are forbidden.
  const withoutNotes = await h.paired("NoNotes", {...ALL, notes: false});
  const listNoNotes = valid("context.list", await withoutNotes.call("context.list"));
  assert.equal(
    listNoNotes.result.contexts.every(c => !Object.hasOwn(c, "note")),
    true,
  );
  const getNoNotes = valid("context.get", await withoutNotes.call("context.get", {context: "reviews"}));
  assert.equal(Object.hasOwn(getNoNotes.result, "note"), false);
  const searchNoNotes = valid("tab.search", await withoutNotes.call("tab.search", {query: "flights"}));
  assert.equal(Object.hasOwn(searchNoNotes.result.tabs[0].context, "note"), false);
  const forbidden = await withoutNotes.call("action.submit", {
    operations: [{type: "note", context: "reviews", note: "blocked"}],
    idempotencyKey: key(1),
  });
  assert.equal(forbidden.error.code, "forbidden");

  // With notes scope, reads include context notes and auto-approved note operations update open and parked contexts.
  const agent = await h.paired("NotesAgent", ALL, ["note"]);
  const listWithNotes = valid("context.list", await agent.call("context.list"));
  assert.deepEqual(
    listWithNotes.result.contexts.map(c => [c.id, c.note]),
    [
      ["reviews", "Focus on auth PRs"],
      ["trip", "Flights booked"],
    ],
  );
  const getWithNotes = valid("context.get", await agent.call("context.get", {context: "reviews"}));
  assert.equal(getWithNotes.result.note, "Focus on auth PRs");
  const searchWithNotes = valid("tab.search", await agent.call("tab.search", {query: "flights"}));
  assert.equal(searchWithNotes.result.tabs[0].context.note, "Flights booked");

  const updated = valid(
    "action.submit",
    await agent.call("action.submit", {
      operations: [
        {type: "note", context: "PR reviews", note: "Auth PRs merged"},
        {type: "note", context: "Trip", note: ""},
      ],
      idempotencyKey: key(2),
    }),
  );
  assert.equal(updated.result.state, "succeeded");
  assert.deepEqual(updated.result.operations, [
    {type: "note", context: {id: "reviews", name: "PR reviews"}, tabs: []},
    {type: "note", context: {id: "trip", name: "Trip"}, tabs: []},
  ]);
  assert.equal((await h.h.request("context.note.get", {contextId: "reviews"})).result.note, "Auth PRs merged");
  assert.equal((await h.h.request("context.note.get", {contextId: "trip"})).result.note, "");
  assert.equal(Object.hasOwn(h.storage["contexts.v1"].trip, "note"), false);

  // Manual approval detects staleness if the context's note changes before approval.
  const manual = await h.paired("ManualAgent", ALL);
  const pending = valid(
    "action.submit",
    await manual.call("action.submit", {
      operations: [{type: "note", context: "reviews", note: "New note"}],
      idempotencyKey: key(3),
      wait: "none",
    }),
  );
  assert.equal(pending.result.state, "pending");
  await h.h.request("context.note.set", {contextId: "reviews", note: "Changed externally"});
  const approved = await h.h.message("options.html", {
    apiSettings: "approve-action",
    actionId: pending.result.actionId,
  });
  assert.equal(approved.ok, false);
  const stale = valid("action.get", await manual.call("action.get", {actionId: pending.result.actionId}));
  assert.equal(stale.result.state, "rejected");
  assert.equal(stale.result.error.code, "stale_snapshot");
  assert.equal(stale.result.error.details.contexts[0].id, "reviews");

  // Context-note validation errors: unknown context, note exceeding max length, and empty tabId.
  const missingContext = await agent.call("action.submit", {
    operations: [{type: "note", context: "NoSuchContext", note: "hi"}],
    idempotencyKey: key(4),
  });
  assert.equal(missingContext.error.code, "not_found");
  const tooLong = await agent.call("action.submit", {
    operations: [{type: "note", context: "reviews", note: "x".repeat(10001)}],
    idempotencyKey: key(5),
  });
  assert.equal(tooLong.error.code, "invalid_params");
  const emptyTabId = await agent.call("action.submit", {
    operations: [{type: "note", context: "reviews", tabId: "", note: "hi"}],
    idempotencyKey: key(6),
  });
  assert.equal(emptyTabId.error.code, "invalid_params");
});

// Direction marks and control characters in a tool's name would reorder or break the text around it in Settings (#373).
const SCRAMBLED = "\u202eA\u2066ge\u200fnt\u061c\u0007\n\tone\u2028\u2069 ";

test("a tool's name loses direction marks and control characters when it pairs, and other names stay as they are", async () => {
  const h = await harness();
  const names = async () => (await h.settings("status")).clients.map(client => client.name);
  // A released host passes the name on as the tool sent it.
  assert.equal((await h.host.client(SCRAMBLED).pair()).ok, true);
  assert.deepEqual(structuredClone(await names()), ["Agent  one"]);
  const [pending] = Object.values(h.storage["apiClients.v1"]);
  assert.equal(pending.name, "Agent  one", "the stored name too");
  const client = h.host.client("עוזר הדפדפן");
  await client.pair();
  assert.equal((await client.call("client.status")).result.name, "עוזר הדפדפן");
  for (const name of ["مساعد المتصفح ۲", "می‌خواهم", "浏览器助手", "Przeglądarka 👩‍💻", "Agent (2)"]) {
    await h.settings("reject-pairing", {clientId: (await h.settings("status")).clients.at(-1).id});
    await h.host.client(name).pair();
    assert.equal((await names()).at(-1), name);
  }
  const empty = await h.host.client("\u202e\u200f").pair();
  assert.deepEqual([empty.ok, empty.error.code], [false, "invalid_params"], "a name with nothing else is refused");
  assert.equal(empty.error.details.errors[0].path, "/name");
  for (const name of [" ", "\u200b", "\u200c\u200d", "\ufeff\u2060", "\u3164", "\u2800 \u00ad", "\u{e0041}\ufe0f"]) {
    const {ok, error} = await h.host.client(name).pair();
    assert.deepEqual([ok, error?.code], [false, "invalid_params"], `nothing to see in ${JSON.stringify(name)} (#380)`);
  }
});

test("names stored before are shown without them, and their pairing keeps working", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  const unnamed = await h.paired("Second");
  const operations = [{type: "note", context: "reviews", tabId: "t1", note: "read"}];
  const submitted = await client.call("action.submit", {operations, idempotencyKey: "1".repeat(32), wait: "none"});
  assert.equal(submitted.ok, true, submitted.error?.message);
  // As an earlier version stored them.
  h.storage["apiClients.v1"][client.id].name = SCRAMBLED;
  h.storage["apiClients.v1"][unnamed.id].name = "\u202e\u200b";
  h.storage["apiActions.v1"][submitted.result.actionId].clientName = SCRAMBLED;

  const status = await h.settings("status");
  assert.deepEqual(structuredClone(status.clients.map(({name}) => name)), ["Agent  one", unnamed.id.slice(0, 8)]);
  assert.equal(status.actions[0].clientName, "Agent  one");
  assert.equal((await client.call("client.status")).result.name, "Agent  one");
  assert.equal((await client.call("context.list")).ok, true, "the pairing still works");
  await h.settings("approve-action", {actionId: submitted.result.actionId});
  const history = await h.h.message("events.html", {actionSettings: "history"});
  assert.ok(JSON.stringify(history).includes('"client":"Agent  one"'), JSON.stringify(history));
  await h.settings("update-client", {clientId: client.id, scopes: ALL, autoApprove: ["note"]});
  assert.equal((await client.call("client.status")).result.approval.auto, true, "and can be changed");
});

// Shows Firefox's error page in the open tab at `path`, as when its page fails to load.
function failTab(h, path) {
  const item = [...h.firefox.tabs.values()].find(({url}) => url.includes(path));
  const change = changes => {
    Object.assign(item, changes);
    h.firefox.events.tabs.onUpdated.fire(item.id, changes, structuredClone(item));
  };
  change({title: item.url.replace("https://", "")});
  change({title: "Problem loading page"});
  change({favIconUrl: "chrome://global/skin/icons/info.svg"});
  return change;
}

test("a tab whose page failed to load has its earlier title and `failed`, until it loads (#366)", async () => {
  const h = await harness();
  const client = await h.paired("Reader");
  const tabs = async () => {
    const reply = valid("context.get", await client.call("context.get", {context: "PR reviews"}));
    return reply.result.tabs.map(({id, title, failed}) => ({id, title, failed}));
  };
  const before = await tabs();
  assert.deepEqual(before[0], {id: "t1", title: "Fix login", failed: undefined});
  const change = failTab(h, "pull/12?");
  assert.deepEqual(await tabs(), [{...before[0], failed: true}, ...before.slice(1)]);
  const {result: found} = valid("tab.search", await client.call("tab.search", {query: "fix login"}));
  assert.deepEqual(
    found.tabs.map(({tab: {id, title, failed}}) => ({id, title, failed})),
    [{id: "t1", title: "Fix login", failed: true}],
  );
  const child = valid("tab.search", await client.call("tab.search", {query: "diff"})).result.tabs[0];
  assert.deepEqual(child.trail, ["Fix login"], "the names of the tabs above it are the earlier ones too");
  change({title: "Fix login (merged)", favIconUrl: undefined});
  assert.deepEqual((await tabs())[0], {id: "t1", title: "Fix login (merged)", failed: undefined});
});

test("a failed page that never had a title has its address without the query, and a guessed crash is not failed (#366)", async () => {
  const h = await harness();
  const client = await h.paired("Reader");
  const windowId = [...h.firefox.windows.keys()][0];
  await h.firefox.browser.tabs.create({windowId, url: "https://example.com/new?token=SECRET"});
  failTab(h, "/new");
  const item = [...h.firefox.tabs.values()].find(({url}) => url.includes("pull/9"));
  for (const title of [item.url.replace("https://", ""), "Tab crash reporter"]) {
    Object.assign(item, {title, status: "complete"});
    h.firefox.events.tabs.onUpdated.fire(item.id, {title}, structuredClone(item));
  }
  const {tabs} = (await client.call("context.get", {context: "PR reviews"})).result;
  const pick = path => tabs.filter(({url}) => url.includes(path)).map(({title, failed}) => ({title, failed}))[0];
  assert.deepEqual(pick("/new"), {title: "https://example.com/new", failed: true});
  assert.deepEqual(pick("pull/9"), {title: "Tab crash reporter", failed: undefined});
});

test("a batch runs also when a page it names fails or loads while it waits, and its receipt has the title (#366)", async () => {
  for (const [first, then] of [
    ["loaded", "failed"],
    ["failed", "loaded"],
  ]) {
    const h = await harness();
    const client = await h.paired("Agent");
    const change = first === "failed" ? failTab(h, "pull/9") : null;
    const close = {type: "close", context: "PR reviews", tabIds: ["t3"]};
    const waiting = await client.call("action.submit", {operations: [close], idempotencyKey: key(7)});
    assert.equal(waiting.result.state, "pending");
    const [card] = (await h.settings("status")).actions;
    assert.match(JSON.stringify(card), /Merged/, `the approval names the page that ${first}`);
    assert.doesNotMatch(JSON.stringify(card), /Problem loading page/);
    if (then === "failed") failTab(h, "pull/9");
    else change({title: "Merged, and more", favIconUrl: undefined});
    const approved = await h.settings("approve-action", {actionId: waiting.result.actionId});
    assert.equal(approved.state, "succeeded", `${first}, then ${then}`);
    const {operations} = (await client.call("action.get", {actionId: waiting.result.actionId})).result;
    assert.doesNotMatch(JSON.stringify(operations), /Problem loading page/);
  }
});

test("clients read which tabs are pinned, open and parked (#364)", async () => {
  const pinned = tab("p", null, {title: "Mail", url: "https://example.com/mail", pinned: true});
  const plain = tab("q", null, {title: "Plans", url: "https://example.com/plans"});
  // Tabs imported by an older version have no `pinned`.
  const {pinned: _, ...imported} = {...plain, id: "r"};
  const contexts = {
    open: {id: "open", name: "Open", tabs: [pinned, plain]},
    parked: {
      id: "parked",
      name: "Parked",
      tabs: [{...pinned, id: "p2"}, imported],
    },
  };
  const h = await harness({contexts, live: ["open"]});
  const client = await h.paired("Reader");
  for (const context of ["Open", "Parked"]) {
    const {tabs} = valid("context.get", await client.call("context.get", {context})).result;
    assert.deepEqual(
      tabs.map(tab => tab.pinned),
      [true, false],
      context,
    );
  }
  const found = valid("tab.search", await client.call("tab.search", {query: "mail"})).result.tabs;
  assert.deepEqual(
    found.map(({tab}) => tab.pinned),
    [true, true],
  );
});

test("a tab that a batch parks and then notes is not stored or read as failed (#366)", async () => {
  const h = await harness();
  const client = await h.paired("Agent", ALL, ["move", "note"]);
  failTab(h, "pull/9");
  const reply = await client.call("action.submit", {
    operations: [
      {type: "move", source: "PR reviews", destination: "Trip", tabIds: ["t3"]},
      {type: "note", context: "Trip", tabId: "t3", note: "read it"},
    ],
    idempotencyKey: key(9),
  });
  assert.equal(reply.result.state, "succeeded", JSON.stringify(reply));
  assert.doesNotMatch(JSON.stringify(h.storage), /"failed":/);
  const {tabs} = (await client.call("context.get", {context: "Trip"})).result;
  const {title, note, failed} = tabs.find(({id}) => id === "t3");
  assert.deepEqual({title, note, failed}, {title: "Merged", note: "read it", failed: undefined});
});

test("a waiting batch does not store which pages failed (#366)", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  failTab(h, "pull/9");
  const operations = [{type: "close", context: "PR reviews", tabIds: ["t3"]}];
  assert.equal((await client.call("action.submit", {operations, idempotencyKey: key(9)})).result.state, "pending");
  assert.doesNotMatch(JSON.stringify(h.storage), /"failed":/);
});
