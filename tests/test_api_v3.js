"use strict";

// Protocol 3 of the local API, driven through native messaging the way the context-tree host relays a client:
// pairing approved in Settings, scoped reads, batches that run when auto-approved or when approved in Firefox.

const assert = require("node:assert/strict");
const {test} = require("node:test");
const {createFirefox, loadBackground, settle, tab} = require("./helpers/firefox");
const {connectHost, schemaErrors} = require("./helpers/native");

const ALL = {allContexts: true, contextIds: [], notes: true, parked: true, write: true};

async function harness({contexts, live = ["reviews"]} = {}) {
  const firefox = createFirefox({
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
  async function paired(name, scopes = ALL) {
    const client = host.client(name, {write: scopes.write});
    assert.equal((await client.pair()).ok, true);
    const pending = (await settings("status")).clients.find(item => item.name === name && item.state === "pending");
    await settings("approve-pairing", {clientId: pending.id, scopes});
    return client;
  }
  return {firefox, h, host, settings, actionSettings, paired, storage: firefox.storage};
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
    {id: "reviews", name: "PR reviews", state: "open", tabCount: 3},
    {id: "trip", name: "Trip", state: "parked", tabCount: 1},
  ]);

  await h.actionSettings("set-policy", {operations: ["note"], policyId: null});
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
  assert.deepEqual(parked.result.tabs[0].context, {id: "trip", name: "Trip", state: "parked", tabCount: 1});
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

test("the same idempotency key returns the first batch and never runs it twice", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  await h.actionSettings("set-policy", {operations: ["note"], policyId: null});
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

test("a submit whose client gave up before it started, such as after the host timed out, creates no batch", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  const late = client.start("action.submit", {
    operations: [{type: "close", context: "reviews", tabIds: ["t3"]}],
    idempotencyKey: key(1),
  });
  late.cancel();
  await h.h.idle();
  await settle();
  assert.deepEqual(h.storage["apiActions.v1"] ?? {}, {});
  assert.deepEqual((await h.settings("status")).actions, []);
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
  const client = await h.paired("Agent");
  await h.actionSettings("set-policy", {operations: ["note", "reparent"], policyId: null});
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

  const policy = await h.actionSettings("policy");
  await h.actionSettings("set-policy", {operations: [], policyId: policy.id});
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

test("a failed step reports how far the batch got, and a restart marks a running batch interrupted", async () => {
  const h = await harness();
  const client = await h.paired("Agent");
  await h.actionSettings("set-policy", {operations: ["note", "reparent"], policyId: null});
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
  const client = await h.paired("Agent");
  await h.actionSettings("set-policy", {operations: ["move", "close", "note", "reparent"], policyId: null});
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
